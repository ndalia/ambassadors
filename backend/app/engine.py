"""Durable workflow engine.

Workflows are declared in vertical configs as ordered steps. Every step, tool call,
approval and intervention is persisted, so a case can pause (waiting on the customer,
an approval, a human or an external system), survive restarts and resume exactly where it left off.
"""

import re
import threading
import time
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from . import audit, clock, memory
from .config import get_settings
from .db import session_scope
from .models import (
    Agent,
    Approval,
    Case,
    Conversation,
    Customer,
    Entity,
    ExternalRecord,
    HumanIntervention,
    Message,
    Organization,
    ProceduralSuggestion,
    TaskStep,
    ToolExecution,
)
from .templating import condition_holds, render, render_value
from .tools import ToolContext, ToolError, execute
from .verticals import StepDef, Vertical, WorkflowDef, get_vertical

ACTIVE = {"running", "waiting_customer", "waiting_approval", "waiting_human", "waiting_external", "blocked"}

HUMAN_REVIEW = WorkflowDef.model_validate(
    {
        "name": "Staff review",
        "objective": "{event.issue}",
        "minutes_saved": 6,
        "outcome_label": "Reviewed by staff",
        "steps": [
            {
                "key": "escalate",
                "name": "Route to staff",
                "type": "human_escalation",
                "policy": "{event.policy}",
                "assigned_role": "{event.assigned_role}",
                "issue": "{event.issue}",
                "customer_message": "{event.customer_reply}",
                "resolution_options": [
                    {"key": "reply", "label": "Send my note to the customer"},
                    {"key": "no_action", "label": "No customer reply needed"},
                ],
            },
            {
                "key": "relay",
                "name": "Relay staff response",
                "type": "customer_message",
                "when": {"path": "ctx.escalate.option", "equals": "reply"},
                "message": "Update from {org.name}: {ctx.escalate.resolution}",
            },
            {"key": "complete", "name": "Mark case completed", "type": "complete"},
        ],
    }
)


class PolicyError(Exception):
    """A consequential action was attempted without the required authorization."""


def workflow_def(vertical: Vertical, workflow_type: str) -> WorkflowDef:
    if workflow_type == "human_review":
        return HUMAN_REVIEW
    return vertical.workflows[workflow_type]


def _extra(step: StepDef, name: str, default: Any = None) -> Any:
    return (step.model_extra or {}).get(name, default)


# --------------------------------------------------------------------------- context


def customer_view(customer: Customer) -> dict[str, Any]:
    profile = customer.profile or {}
    return {
        "id": customer.id,
        "name": customer.name,
        "first_name": profile.get("first_name") or customer.name.split()[0],
        **profile,
    }


def namespace(db: Session, case: Case) -> dict[str, Any]:
    org = db.get(Organization, case.organization_id)
    customer = db.get(Customer, case.customer_id)
    entity = db.get(Entity, case.entity_id) if case.entity_id else None
    ctx = case.context or {}
    return {
        "org": {"id": org.id, "name": org.name, **(org.branding or {})},
        "agent_name": (org.branding or {}).get("agent_name", "your coordinator"),
        "org_name": org.name,
        "customer": customer_view(customer),
        "entity": {"id": entity.id, **(entity.structured_attributes or {})} if entity else {},
        "event": ctx.get("event", {}),
        "ctx": ctx.get("ctx", {}),
    }


def _set_ctx(case: Case, key: str, value: dict[str, Any]) -> None:
    context = dict(case.context or {})
    data = dict(context.get("ctx", {}))
    data[key] = value
    context["ctx"] = data
    case.context = context


def _set_outcome(case: Case, **flags: Any) -> None:
    outcome = dict(case.outcome or {})
    outcome.update(flags)
    case.outcome = outcome


def conversation_for(db: Session, customer_id: str) -> Conversation:
    agent = db.scalar(select(Agent).where(Agent.customer_id == customer_id))
    return db.scalar(select(Conversation).where(Conversation.agent_id == agent.id))


def post_message(db: Session, case_or_customer: Case | Customer, sender: str, content: str, **meta: Any) -> Message:
    customer_id = case_or_customer.customer_id if isinstance(case_or_customer, Case) else case_or_customer.id
    conv = conversation_for(db, customer_id)
    if isinstance(case_or_customer, Case):
        meta.setdefault("case_id", case_or_customer.id)
    from datetime import timedelta
    from sqlalchemy import func, select as _select

    ts = clock.now(db)
    last = db.scalar(_select(func.max(Message.timestamp)).where(Message.conversation_id == conv.id))
    if last and ts <= last:
        ts = last + timedelta(seconds=1)
    msg = Message(
        organization_id=conv.organization_id,
        conversation_id=conv.id,
        sender_type=sender,
        content=content,
        timestamp=ts,
        meta={"kind": "text", **meta},
    )
    db.add(msg)
    db.flush()
    if sender == "agent":
        audit.record(db, conv.organization_id, "agent", "message.sent", f"message:{msg.id}", case_id=meta.get("case_id"), kind=meta.get("kind"), preview=content[:90])
    return msg


def steps_for(db: Session, case_id: str) -> list[TaskStep]:
    return list(db.scalars(select(TaskStep).where(TaskStep.case_id == case_id).order_by(TaskStep.position)))


# --------------------------------------------------------------------------- lifecycle


def start_case(
    db: Session,
    *,
    vertical: Vertical,
    org: Organization,
    customer: Customer,
    entity: Entity | None,
    workflow_type: str,
    event_type: str,
    payload: dict[str, Any],
    actor: str,
) -> Case:
    wf = workflow_def(vertical, workflow_type)
    agent = db.scalar(select(Agent).where(Agent.customer_id == customer.id))
    case = Case(
        organization_id=org.id,
        customer_id=customer.id,
        entity_id=entity.id if entity else None,
        workflow_type=workflow_type,
        objective="",
        status="running",
        assigned_agent_id=agent.id if agent else None,
        context={"event": payload, "event_type": event_type, "ctx": {}},
        outcome={"minutes_saved": wf.minutes_saved},
        created_at=clock.now(db),
    )
    db.add(case)
    db.flush()
    case.objective = render(wf.objective, namespace(db, case))
    previous = None
    for i, step in enumerate(wf.steps):
        row = TaskStep(
            case_id=case.id,
            key=step.key,
            name=step.name,
            position=i,
            step_type=step.type,
            status="pending",
            input={},
            output={},
            dependencies=[previous] if previous else [],
        )
        db.add(row)
        previous = step.key
    audit.record(db, org.id, actor, "case.started", f"case:{case.id}", case_id=case.id, workflow=workflow_type, event=event_type)
    db.flush()
    if get_settings().sync_workflows:
        run_until_paused(db, case)
    return case


def run_until_paused(db: Session, case: Case, limit: int = 100) -> None:
    for _ in range(limit):
        if case.status != "running":
            return
        advance_one(db, case)


def advance_one(db: Session, case: Case) -> None:
    """Execute the next pending step of a running case."""
    vertical = get_vertical(db.get(Organization, case.organization_id).vertical_id)
    wf = workflow_def(vertical, case.workflow_type)
    defs = {s.key: s for s in wf.steps}
    pending = next((s for s in steps_for(db, case.id) if s.status == "pending"), None)
    if pending is None:
        _complete(db, case, wf)
        return
    step = defs[pending.key]
    ns = namespace(db, case)
    if not condition_holds(step.when, ns):
        pending.status = "skipped"
        return
    pending.started_at = pending.started_at or clock.now(db)
    pending.status = "running"
    try:
        HANDLERS[step.type](db, case, pending, step, ns, vertical, wf)
    except PolicyError as exc:
        pending.status = "blocked"
        pending.error = str(exc)
        case.status = "blocked"
        audit.record(db, case.organization_id, "policy", "action.blocked", f"step:{pending.key}", case_id=case.id, reason=str(exc))


def _finish(db: Session, row: TaskStep, output: dict[str, Any] | None = None) -> None:
    row.status = "completed"
    row.completed_at = clock.now(db)
    if output is not None:
        row.output = output


def _wait(case: Case, row: TaskStep, status: str) -> None:
    row.status = "waiting"
    case.status = status


# --------------------------------------------------------------------------- step handlers


def _tool_step(db, case, row, step, ns, vertical, wf):
    tool = vertical.tool(_extra(step, "tool"))
    approval_key = _extra(step, "requires_approval")
    if tool.policy == "requires_approval":
        decision = ns["ctx"].get(approval_key or "", {})
        if not approval_key or decision.get("status") != "approved":
            raise PolicyError(f"{tool.name} requires explicit approval before it can run")
    args = render_value(_extra(step, "args", {}) or {}, ns)
    row.input = {"tool": tool.name, "arguments": args, "system": tool.system, "approved_by": approval_key}
    org = db.get(Organization, case.organization_id)
    customer = db.get(Customer, case.customer_id)
    entity = db.get(Entity, case.entity_id) if case.entity_id else None
    max_attempts = int(tool.retry.get("max_attempts", 3))
    last_error = ""
    for attempt in range(1, max_attempts + 1):
        ctx = ToolContext(db=db, vertical=vertical, org=org, customer=customer, entity=entity, case=case, attempt=attempt)
        try:
            result = execute(ctx, tool, args)
        except ToolError as exc:
            last_error = str(exc)
            row.retry_count = attempt
            db.add(ToolExecution(case_id=case.id, step_id=row.id, tool_name=tool.name, arguments=args, result={"error": last_error, "attempt": attempt}, execution_status="failed", mode=tool.mode, timestamp=clock.now(db)))
            audit.record(db, org.id, "agent", "tool.failed", f"tool:{tool.name}", case_id=case.id, attempt=attempt, error=last_error)
            continue
        db.add(ToolExecution(case_id=case.id, step_id=row.id, tool_name=tool.name, arguments=args, result=result, execution_status="succeeded", mode=tool.mode, timestamp=clock.now(db)))
        _set_ctx(case, row.key, result)
        if "appointment" in result:
            _set_outcome(case, appointment=True)
        audit.record(db, org.id, "agent", "tool.executed", f"tool:{tool.name}", case_id=case.id, attempts=attempt, scope=tool.scope, summary=result.get("summary", ""))
        _finish(db, row, {"summary": result.get("summary", ""), "attempts": attempt, "result": result})
        return
    row.status = "failed"
    row.error = last_error
    _escalate(db, case, row, policy="tool_failure", assigned_role="Operations", issue=f"{tool.name} failed after {max_attempts} attempts: {last_error}", options=[{"key": "retry", "label": "Retry the step"}, {"key": "skip", "label": "Skip and continue"}], guidance="The agent could not complete a system action.")


def _customer_message_step(db, case, row, step, ns, vertical, wf):
    text = render(_extra(step, "message", ""), ns)
    kind = "proactive" if _extra(step, "proactive") else "text"
    meta: dict[str, Any] = {"kind": kind, "step": row.key, "reasoning": {"intent": f"workflow:{row.key}", "summary": f"{wf.name} · step \"{row.name}\"" + (" (proactive outreach, consent and quiet hours checked)" if kind == "proactive" else "") + (" Waiting for the customer's reply." if _extra(step, "await_reply") else "")}}
    if _extra(step, "suggestions"):
        meta["suggestions"] = [render(s, ns) for s in _extra(step, "suggestions")]
    msg = post_message(db, case, "agent", text, **meta)
    row.output = {"message_id": msg.id, "message": text}
    if _extra(step, "await_reply"):
        _wait(case, row, "waiting_customer")
    else:
        _finish(db, row)


def _approval_step(db, case, row, step, ns, vertical, wf):
    options = render_value(_extra(step, "options", []), ns) or []
    options = [dict(o, id=o.get("id") or f"opt{i + 1}") for i, o in enumerate(options)]
    action = render(_extra(step, "action", step.name), ns)
    approval = Approval(
        organization_id=case.organization_id,
        case_id=case.id,
        step_id=row.id,
        action=action,
        requested_from=_extra(step, "requested_from", "customer"),
        options=options,
        status="pending",
        timestamp=clock.now(db),
    )
    db.add(approval)
    db.flush()
    text = render(_extra(step, "message", action), ns)
    kind = "proactive" if _extra(step, "proactive") else "text"
    suggestions = []
    if len(options) > 1 and all(o.get("when_short") for o in options):
        suggestions = [f"{options[0]['when_short'][0].upper()}{options[0]['when_short'][1:]} works for us", f"{options[1]['when_short'][0].upper()}{options[1]['when_short'][1:]} is better", "Not right now"]
    if len(options) <= 1:
        suggestions = ["Yes, go ahead", "Not right now"]
    reasoning = {"intent": f"approval:{row.key}", "summary": f"\"{action}\" is a consequential action, so it needs {_extra(step, 'requested_from', 'customer')} approval first. Offered {len(options)} option(s); nothing has been submitted yet."}
    post_message(db, case, "agent", text, kind=kind, step=row.key, approval={"id": approval.id, "action": action, "options": options, "status": "pending"}, suggestions=suggestions, reasoning=reasoning)
    row.input = {"action": action, "options": options}
    row.output = {"approval_id": approval.id}
    audit.record(db, case.organization_id, "agent", "approval.requested", f"approval:{approval.id}", case_id=case.id, requested_action=action)
    _wait(case, row, "waiting_approval")


def _escalate(db, case, row, *, policy, assigned_role, issue, options, guidance="", customer_message="", while_waiting=None):
    ns = namespace(db, case)
    customer = db.get(Customer, case.customer_id)
    memories = memory.retrieve(db, case.organization_id, case.customer_id, issue + " " + case.objective, k=4)
    intervention = HumanIntervention(
        organization_id=case.organization_id,
        case_id=case.id,
        step_id=row.id,
        assigned_role=assigned_role,
        policy=policy,
        issue=issue,
        context={
            "customer": customer.name,
            "entity": ns["entity"].get("name"),
            "objective": case.objective,
            "guidance": guidance,
            "relevant_memories": [m.content for m, _ in memories],
            "while_waiting": while_waiting or {},
        },
        resolution_options=options,
        status="open",
        created_at=clock.now(db),
    )
    db.add(intervention)
    db.flush()
    if customer_message:
        post_message(db, case, "agent", customer_message, kind="handoff", step=row.key, handoff={"intervention_id": intervention.id, "role": assigned_role, "status": "open"}, suggestions=(while_waiting or {}).get("suggestions", []), reasoning={"intent": f"escalation:{policy}", "summary": f"Policy \"{policy.replace('_', ' ')}\" requires {assigned_role} review. The agent did not assess or advise; it routed the case to a human and will resume when they decide."})
    row.output = {"intervention_id": intervention.id}
    _set_outcome(case, escalated=True)
    audit.record(db, case.organization_id, "agent", "case.escalated", f"intervention:{intervention.id}", case_id=case.id, policy=policy)
    _wait(case, row, "waiting_human")
    return intervention


def _human_step(db, case, row, step, ns, vertical, wf):
    options = render_value(_extra(step, "resolution_options", []), ns)
    while_waiting = render_value(_extra(step, "while_waiting"), ns)
    _escalate(
        db,
        case,
        row,
        policy=render(_extra(step, "policy", "human_review"), ns) or "human_review",
        assigned_role=render(_extra(step, "assigned_role", "Staff"), ns) or "Staff",
        issue=render(_extra(step, "issue", case.objective), ns),
        options=options,
        guidance=_extra(step, "guidance", ""),
        customer_message=render(_extra(step, "customer_message", ""), ns),
        while_waiting=while_waiting,
    )


def _wait_external_step(db, case, row, step, ns, vertical, wf):
    description = render(_extra(step, "description", "Waiting for an external response"), ns)
    record = ExternalRecord(
        organization_id=case.organization_id,
        customer_id=case.customer_id,
        case_id=case.id,
        system=_extra(step, "system", "External system (simulated)"),
        kind="pending_response",
        status="awaiting",
        data={"description": description, "default_response": render(_extra(step, "default_response", ""), ns), "step": row.key},
        created_at=clock.now(db),
        updated_at=clock.now(db),
    )
    db.add(record)
    db.flush()
    row.input = {"description": description, "system": record.system}
    row.output = {"external_record_id": record.id}
    _wait(case, row, "waiting_external")


def _memory_step(db, case, row, step, ns, vertical, wf):
    written = []
    for spec in _extra(step, "memories", []) or []:
        if not condition_holds(spec.get("when"), ns):
            continue
        content = render(spec["content"], ns)
        mem = memory.add(db, org_id=case.organization_id, customer_id=case.customer_id, entity_id=case.entity_id, memory_type=spec.get("type", "interactions"), content=content, source=f"Agent · {wf.name}", confidence=1.0)
        written.append({"id": mem.id, "content": content})
    updates = {}
    if case.entity_id:
        entity = db.get(Entity, case.entity_id)
        attrs = dict(entity.structured_attributes or {})
        for key, template in (_extra(step, "entity_updates", {}) or {}).items():
            value = render(template, ns).strip()
            if value:
                attrs[key] = value
                updates[key] = value
        entity.structured_attributes = attrs
    audit.record(db, case.organization_id, "agent", "memory.updated", f"case:{case.id}", case_id=case.id, memories=len(written), fields=list(updates))
    _finish(db, row, {"memories": written, "entity_updates": updates, "summary": f"Stored {len(written)} memor{'y' if len(written) == 1 else 'ies'}, updated {len(updates)} field{'' if len(updates) == 1 else 's'}"})


def _schedule_step(db, case, row, step, ns, vertical, wf):
    _finish(db, row, {"summary": "Scheduled"})


def _complete_step(db, case, row, step, ns, vertical, wf):
    label = wf.outcome_label
    for rule in _extra(step, "outcomes", []) or []:
        if condition_holds(rule.get("when"), ns):
            label = render(rule["label"], ns)
            break
    _finish(db, row, {"summary": label})
    _complete(db, case, wf, label)


def _complete(db: Session, case: Case, wf: WorkflowDef, label: str | None = None) -> None:
    case.status = "completed"
    case.completed_at = clock.now(db)
    _set_outcome(case, label=label or wf.outcome_label, success=True)
    audit.record(db, case.organization_id, "agent", "case.completed", f"case:{case.id}", case_id=case.id)


HANDLERS = {
    "tool": _tool_step,
    "customer_message": _customer_message_step,
    "approval": _approval_step,
    "human_escalation": _human_step,
    "wait_external": _wait_external_step,
    "memory_update": _memory_step,
    "schedule_event": _schedule_step,
    "complete": _complete_step,
}


# --------------------------------------------------------------------------- resume points


def _resume(db: Session, case: Case) -> None:
    case.status = "running"
    if get_settings().sync_workflows:
        run_until_paused(db, case)


def _waiting_step(db: Session, case: Case) -> TaskStep | None:
    return next((s for s in steps_for(db, case.id) if s.status == "waiting"), None)


def classify(text: str, spec: dict[str, Any]) -> str:
    lowered = text.lower()

    def has(word: str) -> bool:
        return re.search(rf"(?<![a-z]){re.escape(word.lower())}(?![a-z])", lowered) is not None

    for label in spec.get("labels", []):
        if any(has(k) for k in label.get("keywords", [])) and not any(has(u) for u in label.get("unless", [])):
            return label["key"]
    return spec.get("default", "unknown")


def receive_customer_reply(db: Session, case: Case, text: str) -> bool:
    """Feed a customer message to a case waiting on the customer. Returns True if consumed."""
    row = _waiting_step(db, case)
    if case.status != "waiting_customer" or row is None:
        return False
    vertical = get_vertical(db.get(Organization, case.organization_id).vertical_id)
    step = {s.key: s for s in workflow_def(vertical, case.workflow_type).steps}[row.key]
    label = classify(text, _extra(step, "classify", {}) or {})
    _set_ctx(case, row.key, {"reply": text, "label": label})
    remember = _extra(step, "remember")
    if remember:
        ns = namespace(db, case)
        ns["reply"] = text
        memory.add(db, org_id=case.organization_id, customer_id=case.customer_id, entity_id=case.entity_id, memory_type=remember.get("type", "interactions"), content=render(remember["content"], ns), source="Customer message", confidence=0.95)
    _set_outcome(case, responded=True)
    _finish(db, row, {**(row.output or {}), "reply": text, "label": label, "summary": f"Customer replied · classified as {label}"})
    _resume(db, case)
    return True


def decide_approval(db: Session, approval: Approval, *, approve: bool, option_id: str | None, actor: str, customer_text: str | None = None) -> Case:
    if approval.status != "pending":
        raise ValueError("approval already decided")
    case = db.get(Case, approval.case_id)
    row = db.get(TaskStep, approval.step_id)
    selected = None
    if approve:
        options = approval.options or []
        if options:
            selected = next((o for o in options if o.get("id") == option_id), None)
            if selected is None and len(options) == 1:
                selected = options[0]
            if selected is None:
                raise ValueError("choose one of the offered options")
    approval.status = "approved" if approve else "rejected"
    approval.selected_option = selected
    approval.decided_by = actor
    approval.decided_at = clock.now(db)
    for msg in db.scalars(select(Message).where(Message.conversation_id == conversation_for(db, case.customer_id).id)):
        if (msg.meta or {}).get("approval", {}).get("id") == approval.id:
            meta = dict(msg.meta)
            meta["approval"] = {**meta["approval"], "status": approval.status, "selected": selected}
            msg.meta = meta
    audit.record(db, case.organization_id, actor, f"approval.{approval.status}", f"approval:{approval.id}", case_id=case.id, option=(selected or {}).get("id"), selected=(selected or {}).get("label"), action_requested=approval.action, via="chat message" if customer_text else "button", said=customer_text)
    _set_ctx(case, row.key, {"status": approval.status, "selected": selected})
    _set_outcome(case, responded=True, approvals=(case.outcome or {}).get("approvals", 0) + 1)
    if approve:
        _finish(db, row, {**(row.output or {}), "decision": "approved", "selected": selected, "summary": f"Approved by {actor}" + (f" in chat (\"{customer_text}\")" if customer_text else "") + (f": {selected.get('label')}" if selected else "")})
        _resume(db, case)
        return case
    row.status = "rejected"
    row.completed_at = clock.now(db)
    vertical = get_vertical(db.get(Organization, case.organization_id).vertical_id)
    step = {s.key: s for s in workflow_def(vertical, case.workflow_type).steps}[row.key]
    on_reject = _extra(step, "on_reject", {}) or {}
    summary = f"Declined by {actor}" + (f" in chat (\"{customer_text}\")" if customer_text else "")
    message = on_reject.get("message")
    if on_reject.get("tool"):
        ns = namespace(db, case)
        tool = vertical.tool(on_reject["tool"])
        args = render_value(on_reject.get("args", {}) or {}, ns)
        org = db.get(Organization, case.organization_id)
        tctx = ToolContext(db=db, vertical=vertical, org=org, customer=db.get(Customer, case.customer_id), entity=db.get(Entity, case.entity_id) if case.entity_id else None, case=case, attempt=1)
        try:
            result, status = execute(tctx, tool, args), "succeeded"
            summary += f"; {result.get('summary', tool.name)}"
        except ToolError as exc:
            result, status = {"error": str(exc)}, "failed"
            message = on_reject.get("failure_message", message)
        db.add(ToolExecution(case_id=case.id, step_id=row.id, tool_name=tool.name, arguments=args, result=result, execution_status=status, mode=tool.mode, timestamp=clock.now(db)))
        audit.record(db, org.id, "agent", f"tool.{'executed' if status == 'succeeded' else 'failed'}", f"tool:{tool.name}", case_id=case.id, summary=result.get("summary") or result.get("error"))
    row.output = {**(row.output or {}), "decision": "rejected", "summary": summary}
    if message:
        post_message(db, case, "agent", render(message, namespace(db, case)), step=row.key)
    for s in steps_for(db, case.id):
        if s.status == "pending":
            s.status = "cancelled"
    case.status = "cancelled"
    case.completed_at = clock.now(db)
    _set_outcome(case, label="Declined by customer", success=False, declined=True)
    return case


def resolve_intervention(db: Session, intervention: HumanIntervention, *, option_key: str, note: str, learning: str, operator_id: str, operator_name: str) -> Case:
    if intervention.status != "open":
        raise ValueError("intervention already resolved")
    option = next((o for o in intervention.resolution_options if o.get("key") == option_key), None)
    if option is None:
        raise ValueError("unknown resolution option")
    case = db.get(Case, intervention.case_id)
    row = db.get(TaskStep, intervention.step_id)
    intervention.status = "resolved"
    intervention.operator_id = operator_id
    intervention.resolution = note or option["label"]
    intervention.reusable_learning = learning
    intervention.resolved_at = clock.now(db)
    audit.record(db, case.organization_id, operator_name, "intervention.resolved", f"intervention:{intervention.id}", case_id=case.id, option=option_key)
    if learning.strip():
        db.add(ProceduralSuggestion(organization_id=case.organization_id, intervention_id=intervention.id, case_id=case.id, title=f"Learned from {intervention.policy.replace('_', ' ')} review", content=learning.strip(), status="pending_review", created_at=clock.now(db)))
    for msg in db.scalars(select(Message).where(Message.conversation_id == conversation_for(db, case.customer_id).id)):
        if (msg.meta or {}).get("handoff", {}).get("intervention_id") == intervention.id:
            meta = dict(msg.meta)
            meta["handoff"] = {**meta["handoff"], "status": "resolved", "by": operator_name}
            meta["suggestions"] = []
            msg.meta = meta
    if intervention.policy == "tool_failure":
        if option_key == "retry":
            row.status = "pending"
            row.error = ""
        else:
            row.status = "skipped"
        _resume(db, case)
        return case
    note = (note or "").strip()
    note_sentence = f" {operator_name}'s note: \"{note}\"" if note else ""
    _set_ctx(case, row.key, {"option": option_key, "option_data": option, "resolution": intervention.resolution, "operator": operator_name, "note": note, "note_sentence": note_sentence})
    _finish(db, row, {**(row.output or {}), "resolution": intervention.resolution, "option": option_key, "summary": f"Resolved by {operator_name}: {option['label']}" + (f' — note: "{note}"' if note else "")})
    _resume(db, case)
    return case


def simulate_external_response(db: Session, case: Case, response: str | None, actor: str) -> Case:
    row = _waiting_step(db, case)
    if case.status != "waiting_external" or row is None:
        raise ValueError("case is not waiting on an external system")
    record = db.get(ExternalRecord, (row.output or {}).get("external_record_id"))
    text = (response or "").strip() or record.data.get("default_response", "Confirmed.")
    record.status = "responded"
    record.data = {**record.data, "response": text}
    record.updated_at = clock.now(db)
    _set_ctx(case, row.key, {"response": text})
    for appt in db.scalars(select(ExternalRecord).where(ExternalRecord.case_id == case.id, ExternalRecord.kind == "appointment", ExternalRecord.status == "requested")):
        appt.status = "confirmed"
        appt.updated_at = clock.now(db)
    audit.record(db, case.organization_id, f"{record.system} (simulated, triggered by {actor})", "external.responded", f"external:{record.id}", case_id=case.id, simulated=True)
    _finish(db, row, {**(row.output or {}), "response": text, "summary": f"{record.system} responded"})
    _resume(db, case)
    return case


def unblock(db: Session, case: Case) -> None:
    for s in steps_for(db, case.id):
        if s.status == "blocked":
            s.status = "pending"
            s.error = ""
    _resume(db, case)


# --------------------------------------------------------------------------- background runner


class Runner:
    """Advances running cases one step per tick so the UI can show progress live."""

    def __init__(self) -> None:
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self.lock = threading.Lock()

    def start(self) -> None:
        if get_settings().sync_workflows or self._thread:
            return
        self._thread = threading.Thread(target=self._loop, name="workflow-runner", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()

    def tick(self) -> int:
        with self.lock, session_scope() as db:
            cases = list(db.scalars(select(Case).where(Case.status == "running")))
            for case in cases:
                advance_one(db, case)
                # Skip cheap no-op steps immediately so pacing reflects real work.
                while case.status == "running":
                    nxt = next((s for s in steps_for(db, case.id) if s.status == "pending"), None)
                    if nxt is None or not _will_skip(db, case, nxt):
                        break
                    advance_one(db, case)
            return len(cases)

    def _loop(self) -> None:
        interval = get_settings().step_interval_seconds
        while not self._stop.is_set():
            try:
                self.tick()
            except Exception:  # pragma: no cover - keep the runner alive
                import logging

                logging.getLogger(__name__).exception("workflow runner tick failed")
            time.sleep(interval)


def _will_skip(db: Session, case: Case, row: TaskStep) -> bool:
    vertical = get_vertical(db.get(Organization, case.organization_id).vertical_id)
    step = {s.key: s for s in workflow_def(vertical, case.workflow_type).steps}[row.key]
    return not condition_holds(step.when, namespace(db, case))


runner = Runner()
