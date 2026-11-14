"""HTTP API. All routes are under /api and require a demo bearer token except the demo
session bootstrap, which lists the seeded demo personas (this is a sales demo)."""

from datetime import timedelta
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from . import agent, audit, clock, engine, llm, memory, metrics, seed
from .auth import current_user, ensure_customer, ensure_org, ensure_staff
from .db import get_db
from .events import fire_event
from .models import (
    Agent,
    Approval,
    AuditEvent,
    Case,
    Customer,
    DemoState,
    DemoUser,
    Entity,
    Event,
    ExternalRecord,
    HumanIntervention,
    Memory,
    Message,
    Organization,
    ProceduralSuggestion,
    ToolExecution,
)
from .verticals import get_vertical, load_verticals

router = APIRouter(prefix="/api")


def iso(dt) -> str | None:
    return dt.isoformat() if dt else None


# --------------------------------------------------------------------------- serializers


def s_message(m: Message) -> dict:
    return {"id": m.id, "sender": m.sender_type, "content": m.content, "timestamp": iso(m.timestamp), "meta": m.meta or {}}


def s_memory(m: Memory) -> dict:
    return {"id": m.id, "type": m.memory_type, "content": m.content, "source": m.source, "confidence": m.confidence, "entity_id": m.entity_id, "created_at": iso(m.created_at), "updated_at": iso(m.updated_at)}


def s_entity(e: Entity) -> dict:
    return {"id": e.id, "type": e.entity_type, "attributes": e.structured_attributes or {}}


def s_intervention(i: HumanIntervention, db: Session) -> dict:
    case = db.get(Case, i.case_id)
    return {
        "id": i.id,
        "case_id": i.case_id,
        "customer_id": case.customer_id if case else None,
        "workflow": case.workflow_type if case else None,
        "objective": case.objective if case else "",
        "policy": i.policy,
        "assigned_role": i.assigned_role,
        "issue": i.issue,
        "context": i.context or {},
        "options": i.resolution_options or [],
        "status": i.status,
        "resolution": i.resolution,
        "learning": i.reusable_learning,
        "created_at": iso(i.created_at),
        "resolved_at": iso(i.resolved_at),
    }


def s_case(c: Case, db: Session, detail: bool = False) -> dict:
    org = db.get(Organization, c.organization_id)
    vertical = get_vertical(org.vertical_id)
    wf = engine.workflow_def(vertical, c.workflow_type) if (c.workflow_type in vertical.workflows or c.workflow_type == "human_review") else None
    data: dict[str, Any] = {
        "id": c.id,
        "customer_id": c.customer_id,
        "entity_id": c.entity_id,
        "workflow_type": c.workflow_type,
        "workflow_name": wf.name if wf else c.workflow_type,
        "event_type": (c.context or {}).get("event_type"),
        "objective": c.objective,
        "status": c.status,
        "outcome": c.outcome or {},
        "created_at": iso(c.created_at),
        "completed_at": iso(c.completed_at),
    }
    steps = engine.steps_for(db, c.id)
    done = sum(1 for s in steps if s.status in {"completed", "skipped"})
    current = next((i + 1 for i, s in enumerate(steps) if s.status not in {"completed", "skipped"}), len(steps))
    data["progress"] = {"done": done, "total": len(steps), "current": current}
    if detail:
        tools = list(db.scalars(select(ToolExecution).where(ToolExecution.case_id == c.id).order_by(ToolExecution.timestamp)))
        data["steps"] = [
            {
                "id": s.id,
                "key": s.key,
                "name": s.name,
                "type": s.step_type,
                "status": s.status,
                "input": s.input or {},
                "output": s.output or {},
                "retry_count": s.retry_count,
                "error": s.error,
                "started_at": iso(s.started_at),
                "completed_at": iso(s.completed_at),
                "tool_executions": [{"id": t.id, "tool": t.tool_name, "status": t.execution_status, "mode": t.mode, "arguments": t.arguments, "result": t.result, "timestamp": iso(t.timestamp)} for t in tools if t.step_id == s.id],
            }
            for s in steps
        ]
        data["approvals"] = [{"id": a.id, "action": a.action, "status": a.status, "options": a.options, "selected": a.selected_option, "decided_by": a.decided_by, "requested_from": a.requested_from} for a in db.scalars(select(Approval).where(Approval.case_id == c.id))]
        data["interventions"] = [s_intervention(i, db) for i in db.scalars(select(HumanIntervention).where(HumanIntervention.case_id == c.id))]
        data["external_records"] = [{"id": r.id, "system": r.system, "kind": r.kind, "status": r.status, "data": r.data, "created_at": iso(r.created_at)} for r in db.scalars(select(ExternalRecord).where(ExternalRecord.case_id == c.id).order_by(ExternalRecord.created_at))]
        data["audit"] = [{"actor": a.actor, "action": a.action, "resource": a.resource, "timestamp": iso(a.timestamp), "details": a.details} for a in db.scalars(select(AuditEvent).where(AuditEvent.case_id == c.id).order_by(AuditEvent.timestamp))]
    return data


def _customer(db: Session, user: DemoUser, customer_id: str) -> Customer:
    customer = db.get(Customer, customer_id)
    ensure_customer(user, customer.organization_id if customer else None, customer_id)
    return customer


def _case(db: Session, user: DemoUser, case_id: str) -> Case:
    case = db.get(Case, case_id)
    if case is None:
        raise HTTPException(404, "not found")
    ensure_customer(user, case.organization_id, case.customer_id)
    return case


# --------------------------------------------------------------------------- demo bootstrap


@router.get("/health")
def health() -> dict:
    return {"ok": True}


@router.get("/demo/session")
def demo_session(db: Session = Depends(get_db)) -> dict:
    state = clock.get_state(db)
    verticals = load_verticals()
    orgs = list(db.scalars(select(Organization)))
    users = list(db.scalars(select(DemoUser)))
    return {
        "mode": llm.provider(),
        "simulated_time": iso(clock.now(db)),
        "seed_version": state.seed_version,
        "reset_count": state.reset_count,
        "verticals": [
            {
                "id": v.id,
                "name": v.name,
                "description": v.description,
                "primary_entity": v.primary_entity,
                "organizations": [
                    {
                        "id": o.id,
                        "name": o.name,
                        "branding": o.branding,
                        "configuration": o.configuration,
                        "users": [{"id": u.id, "name": u.name, "role": u.role, "title": u.title, "customer_id": u.customer_id, "token": u.token} for u in users if u.organization_id == o.id],
                    }
                    for o in orgs
                    if o.vertical_id == v.id
                ],
            }
            for v in verticals.values()
        ],
    }


@router.post("/demo/reset")
def demo_reset(user: DemoUser = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    ensure_staff(user)
    db.close()
    with engine.runner.lock:
        from .db import session_scope

        with session_scope() as db:
            count = (db.get(DemoState, 1).reset_count or 0) + 1
        seed.reset_demo()
        with session_scope() as db:
            db.get(DemoState, 1).reset_count = count
    return {"ok": True, "reset_count": count}


class TimeIn(BaseModel):
    advance_hours: float | None = None
    set_hour: int | None = Field(default=None, ge=0, le=23)


@router.post("/demo/time")
def demo_time(body: TimeIn, user: DemoUser = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    ensure_staff(user)
    current = clock.now(db)
    if body.set_hour is not None:
        current = current.replace(hour=body.set_hour, minute=0, second=0, microsecond=0)
    if body.advance_hours:
        current += timedelta(hours=body.advance_hours)
    clock.set_time(db, current)
    db.commit()
    return {"simulated_time": iso(current)}


# --------------------------------------------------------------------------- configuration


@router.get("/verticals/{vertical_id}")
def vertical_config(vertical_id: str, user: DemoUser = Depends(current_user)) -> dict:
    v = load_verticals().get(vertical_id)
    if v is None:
        raise HTTPException(404, "not found")
    return {
        "id": v.id,
        "name": v.name,
        "description": v.description,
        "primary_entity": v.primary_entity,
        "agent": {k: v.agent.get(k) for k in ("role", "communication_style", "proactive", "system_instructions")},
        "entity_schemas": {k: s.model_dump() for k, s in v.entity_schemas.items()},
        "memory_categories": [c.model_dump() for c in v.memory_categories],
        "events": [{"type": e.type, "label": e.label, "description": e.description, "workflow": e.workflow, "proactive": e.proactive} for e in v.events],
        "workflows": {k: {"name": w.name, "objective": w.objective, "minutes_saved": w.minutes_saved, "steps": [{"key": s.key, "name": s.name, "type": s.type, "when": s.when, "tool": (s.model_extra or {}).get("tool")} for s in w.steps]} for k, w in v.workflows.items()},
        "tools": [{"name": t.name, "description": t.description, "system": t.system, "scope": t.scope, "policy": t.policy, "mode": t.mode, "input_schema": t.input_schema} for t in v.tools],
        "escalation": [{"policy": r.policy, "label": r.label, "action": r.action, "assigned_role": r.assigned_role, "keywords": r.keywords} for r in v.escalation],
        "metrics": v.metrics,
        "scenarios": [s.model_dump() for s in v.scenarios],
        "default_suggestions": v.default_suggestions,
    }


# --------------------------------------------------------------------------- customers & conversation


@router.get("/orgs/{org_id}/customers")
def list_customers(org_id: str, user: DemoUser = Depends(current_user), db: Session = Depends(get_db)) -> list[dict]:
    ensure_org(user, org_id)
    stmt = select(Customer).where(Customer.organization_id == org_id).order_by(Customer.id)
    if user.role == "customer":
        stmt = stmt.where(Customer.id == user.customer_id)
    result = []
    for c in db.scalars(stmt):
        conv = engine.conversation_for(db, c.id)
        last = db.scalar(select(Message).where(Message.conversation_id == conv.id).order_by(Message.timestamp.desc()))
        case = agent.active_case(db, c.id)
        result.append({
            "id": c.id,
            "name": c.name,
            "consent_status": c.consent_status,
            "contact_preferences": c.contact_preferences,
            "entities": [s_entity(e) for e in db.scalars(select(Entity).where(Entity.customer_id == c.id))],
            "last_message": s_message(last) if last else None,
            "active_case": {"id": case.id, "status": case.status, "workflow_type": case.workflow_type, "objective": case.objective} if case else None,
        })
    return result


@router.get("/customers/{customer_id}/snapshot")
def customer_snapshot(customer_id: str, user: DemoUser = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    customer = _customer(db, user, customer_id)
    conv = engine.conversation_for(db, customer.id)
    ag = db.scalar(select(Agent).where(Agent.customer_id == customer.id))
    messages = list(db.scalars(select(Message).where(Message.conversation_id == conv.id).order_by(Message.timestamp, Message.id)))
    cases = list(db.scalars(select(Case).where(Case.customer_id == customer.id).order_by(Case.created_at.desc())))
    active = next((c for c in cases if c.status in engine.ACTIVE), None)
    focus = active or (cases[0] if cases else None)
    staff = user.role != "customer"
    return {
        "customer": {"id": customer.id, "name": customer.name, "consent_status": customer.consent_status, "contact_preferences": customer.contact_preferences, "profile": customer.profile},
        "agent": {"id": ag.id, "status": ag.status, **(ag.configuration or {})},
        "conversation": {"id": conv.id, "channel": conv.channel},
        "entities": [s_entity(e) for e in db.scalars(select(Entity).where(Entity.customer_id == customer.id))],
        "messages": [s_message(m) if staff else {**s_message(m), "meta": {k: v for k, v in (m.meta or {}).items() if k != "reasoning"}} for m in messages],
        "memories": [s_memory(m) for m in memory.for_customer(db, customer.organization_id, customer.id)],
        "cases": [s_case(c, db) for c in cases],
        "focus_case": s_case(focus, db, detail=True) if focus else None,
        "scheduled_events": [{"id": e.id, "event_type": e.event_type, "scheduled_at": iso(e.scheduled_at), "status": e.status, "payload": e.payload} for e in db.scalars(select(Event).where(Event.customer_id == customer.id, Event.status.in_(["scheduled", "deferred"])).order_by(Event.scheduled_at))],
        "simulated_time": iso(clock.now(db)),
    }


class MessageIn(BaseModel):
    content: str = Field(min_length=1, max_length=2000)


@router.post("/customers/{customer_id}/messages")
def send_message(customer_id: str, body: MessageIn, user: DemoUser = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    customer = _customer(db, user, customer_id)
    if user.role != "customer":
        raise HTTPException(403, "only the customer can send customer messages")
    with engine.runner.lock:
        result = agent.handle_customer_message(db, customer, body.content, actor=user.name)
        db.commit()
    return result


@router.get("/customers/{customer_id}/cases")
def customer_cases(customer_id: str, user: DemoUser = Depends(current_user), db: Session = Depends(get_db)) -> list[dict]:
    customer = _customer(db, user, customer_id)
    return [s_case(c, db) for c in db.scalars(select(Case).where(Case.customer_id == customer.id).order_by(Case.created_at.desc()))]


@router.get("/cases/{case_id}")
def get_case(case_id: str, user: DemoUser = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    return s_case(_case(db, user, case_id), db, detail=True)


# --------------------------------------------------------------------------- memory


class MemoryPatch(BaseModel):
    content: str | None = Field(default=None, max_length=2000)
    type: str | None = None


class MemoryIn(BaseModel):
    content: str = Field(min_length=1, max_length=2000)
    type: str
    entity_id: str | None = None


@router.get("/customers/{customer_id}/memories")
def list_memories(customer_id: str, q: str | None = None, user: DemoUser = Depends(current_user), db: Session = Depends(get_db)) -> list[dict]:
    customer = _customer(db, user, customer_id)
    if q:
        return [{**s_memory(m), "score": score} for m, score in memory.retrieve(db, customer.organization_id, customer.id, q, k=6, min_score=0.0)]
    return [s_memory(m) for m in memory.for_customer(db, customer.organization_id, customer.id)]


@router.post("/customers/{customer_id}/memories")
def add_memory(customer_id: str, body: MemoryIn, user: DemoUser = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    customer = _customer(db, user, customer_id)
    mem = memory.add(db, org_id=customer.organization_id, customer_id=customer.id, entity_id=body.entity_id, memory_type=body.type, content=body.content, source=f"Added by {user.name}", confidence=1.0)
    audit.record(db, customer.organization_id, user.name, "memory.created", f"memory:{mem.id}", content=mem.content)
    db.flush()
    if mem.memory_type == "owner_preferences":
        memory.sync_profile(db, customer.organization_id, customer.id)
    db.commit()
    return s_memory(mem)


@router.patch("/memories/{memory_id}")
def patch_memory(memory_id: str, body: MemoryPatch, user: DemoUser = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    mem = db.get(Memory, memory_id)
    ensure_customer(user, mem.organization_id if mem else None, mem.customer_id if mem else None)
    memory.update(db, mem, content=body.content, memory_type=body.type, source=f"Corrected by {user.name}")
    audit.record(db, mem.organization_id, user.name, "memory.corrected", f"memory:{mem.id}", content=mem.content)
    db.flush()
    memory.sync_profile(db, mem.organization_id, mem.customer_id)
    db.commit()
    return s_memory(mem)


@router.delete("/memories/{memory_id}")
def delete_memory(memory_id: str, user: DemoUser = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    mem = db.get(Memory, memory_id)
    ensure_customer(user, mem.organization_id if mem else None, mem.customer_id if mem else None)
    audit.record(db, mem.organization_id, user.name, "memory.deleted", f"memory:{mem.id}", content=mem.content)
    org_id, customer_id = mem.organization_id, mem.customer_id
    db.delete(mem)
    db.flush()
    memory.sync_profile(db, org_id, customer_id)
    db.commit()
    return {"ok": True}


# --------------------------------------------------------------------------- events & workflow controls


class EventIn(BaseModel):
    customer_id: str
    event_type: str
    payload: dict[str, Any] = Field(default_factory=dict)
    override_quiet_hours: bool = False


@router.post("/orgs/{org_id}/events")
def post_event(org_id: str, body: EventIn, user: DemoUser = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    ensure_org(user, org_id)
    ensure_staff(user)
    org = db.get(Organization, org_id)
    customer = _customer(db, user, body.customer_id)
    try:
        get_vertical(org.vertical_id).event(body.event_type)
    except KeyError:
        raise HTTPException(422, "unknown event type for this vertical")
    with engine.runner.lock:
        result = fire_event(db, org=org, customer=customer, event_type=body.event_type, payload=body.payload, actor=f"Demo console ({user.name})", override_quiet_hours=body.override_quiet_hours)
        db.commit()
    return dict(result)


@router.get("/orgs/{org_id}/events")
def list_events(org_id: str, user: DemoUser = Depends(current_user), db: Session = Depends(get_db)) -> list[dict]:
    ensure_org(user, org_id)
    ensure_staff(user)
    return [{"id": e.id, "customer_id": e.customer_id, "event_type": e.event_type, "status": e.status, "reason": e.status_reason, "case_id": e.case_id, "scheduled_at": iso(e.scheduled_at), "created_at": iso(e.created_at)} for e in db.scalars(select(Event).where(Event.organization_id == org_id).order_by(Event.created_at.desc()).limit(50))]


class DecisionIn(BaseModel):
    approve: bool
    option_id: str | None = None


@router.post("/approvals/{approval_id}/decide")
def decide(approval_id: str, body: DecisionIn, user: DemoUser = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    approval = db.get(Approval, approval_id)
    case = db.get(Case, approval.case_id) if approval else None
    ensure_customer(user, approval.organization_id if approval else None, case.customer_id if case else None)
    if approval.requested_from == "customer" and user.role != "customer":
        raise HTTPException(403, "this approval must come from the customer")
    with engine.runner.lock:
        try:
            engine.decide_approval(db, approval, approve=body.approve, option_id=body.option_id, actor=user.name)
        except ValueError as exc:
            raise HTTPException(409, str(exc))
        db.commit()
    return {"ok": True, "status": approval.status}


@router.get("/orgs/{org_id}/interventions")
def list_interventions(org_id: str, status: str | None = None, user: DemoUser = Depends(current_user), db: Session = Depends(get_db)) -> list[dict]:
    ensure_org(user, org_id)
    ensure_staff(user)
    stmt = select(HumanIntervention).where(HumanIntervention.organization_id == org_id).order_by(HumanIntervention.created_at.desc())
    if status:
        stmt = stmt.where(HumanIntervention.status == status)
    out = []
    for i in db.scalars(stmt):
        data = s_intervention(i, db)
        customer = db.get(Customer, data["customer_id"]) if data["customer_id"] else None
        data["customer_name"] = customer.name if customer else ""
        out.append(data)
    return out


class ResolveIn(BaseModel):
    option: str
    note: str = Field(default="", max_length=2000)
    learning: str = Field(default="", max_length=2000)


@router.post("/interventions/{intervention_id}/resolve")
def resolve(intervention_id: str, body: ResolveIn, user: DemoUser = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    intervention = db.get(HumanIntervention, intervention_id)
    ensure_org(user, intervention.organization_id if intervention else None)
    ensure_staff(user)
    with engine.runner.lock:
        try:
            case = engine.resolve_intervention(db, intervention, option_key=body.option, note=body.note, learning=body.learning, operator_id=user.id, operator_name=user.name)
        except ValueError as exc:
            raise HTTPException(409, str(exc))
        db.commit()
    return {"ok": True, "case_id": case.id}


class ExternalIn(BaseModel):
    response: str = ""


@router.post("/cases/{case_id}/external-response")
def external_response(case_id: str, body: ExternalIn, user: DemoUser = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    case = _case(db, user, case_id)
    ensure_staff(user)
    with engine.runner.lock:
        try:
            engine.simulate_external_response(db, case, body.response, actor=f"Simulated external system (triggered by {user.name})")
        except ValueError as exc:
            raise HTTPException(409, str(exc))
        db.commit()
    return {"ok": True}


@router.get("/orgs/{org_id}/suggestions")
def list_suggestions(org_id: str, user: DemoUser = Depends(current_user), db: Session = Depends(get_db)) -> list[dict]:
    ensure_org(user, org_id)
    ensure_staff(user)
    return [{"id": s.id, "title": s.title, "content": s.content, "status": s.status, "case_id": s.case_id, "reviewed_by": s.reviewed_by, "created_at": iso(s.created_at)} for s in db.scalars(select(ProceduralSuggestion).where(ProceduralSuggestion.organization_id == org_id).order_by(ProceduralSuggestion.created_at.desc()))]


class ReviewIn(BaseModel):
    status: str = Field(pattern="^(approved|dismissed)$")


@router.post("/suggestions/{suggestion_id}/review")
def review_suggestion(suggestion_id: str, body: ReviewIn, user: DemoUser = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    s = db.get(ProceduralSuggestion, suggestion_id)
    ensure_org(user, s.organization_id if s else None)
    if user.role != "admin":
        raise HTTPException(403, "admins review learnings")
    s.status = body.status
    s.reviewed_by = user.name
    audit.record(db, s.organization_id, user.name, f"learning.{body.status}", f"suggestion:{s.id}", case_id=s.case_id)
    db.commit()
    return {"ok": True}


@router.get("/orgs/{org_id}/metrics")
def org_metrics(org_id: str, user: DemoUser = Depends(current_user), db: Session = Depends(get_db)) -> dict:
    ensure_org(user, org_id)
    ensure_staff(user)
    return metrics.compute(db, db.get(Organization, org_id))


@router.get("/orgs/{org_id}/activity")
def org_activity(org_id: str, user: DemoUser = Depends(current_user), db: Session = Depends(get_db)) -> list[dict]:
    ensure_org(user, org_id)
    ensure_staff(user)
    return [{"actor": a.actor, "action": a.action, "resource": a.resource, "case_id": a.case_id, "timestamp": iso(a.timestamp), "details": a.details} for a in db.scalars(select(AuditEvent).where(AuditEvent.organization_id == org_id).order_by(AuditEvent.timestamp.desc()).limit(60))]


@router.get("/orgs/{org_id}/cases")
def org_cases(org_id: str, user: DemoUser = Depends(current_user), db: Session = Depends(get_db)) -> list[dict]:
    ensure_org(user, org_id)
    ensure_staff(user)
    return [s_case(c, db) for c in db.scalars(select(Case).where(Case.organization_id == org_id, Case.seeded == 0).order_by(Case.created_at.desc()))]
