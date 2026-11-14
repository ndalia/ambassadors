"""Customer-facing agent turn handling.

Order of precedence for an inbound customer message:
1. a workflow waiting on this customer consumes the reply,
2. safety policies (clinical / medication / regulated topics) escalate to humans,
3. a pending approval is answered in natural language,
4. configured intents (including memory recall),
5. optional LLM phrasing, else a deterministic fallback.
Every agent reply carries a short, user-safe reasoning summary (not chain of thought).
"""

import re
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from . import audit, clock, engine, llm, memory
from .models import Approval, Case, Customer, Entity, HumanIntervention, Message, Organization
from .templating import render
from .verticals import Vertical, get_vertical

YES = {"yes", "yep", "yeah", "sure", "ok", "okay", "please", "go ahead", "book", "approve", "sounds good", "do it", "works"}
NO = {"no", "nope", "don't", "do not", "cancel", "stop", "not now", "decline"}
ORDINALS = {"first": 0, "1st": 0, "second": 1, "2nd": 1, "third": 2, "3rd": 2}


def _has(text: str, phrase: str) -> bool:
    return re.search(rf"(?<![a-z']){re.escape(phrase)}(?![a-z])", text) is not None


def active_case(db: Session, customer_id: str) -> Case | None:
    return db.scalar(
        select(Case)
        .where(Case.customer_id == customer_id, Case.status.in_(engine.ACTIVE))
        .order_by(Case.created_at.desc())
    )


def _primary_entity(db: Session, customer: Customer) -> Entity | None:
    return db.scalar(select(Entity).where(Entity.customer_id == customer.id).order_by(Entity.id))


def _ns(db: Session, org: Organization, customer: Customer, entity: Entity | None) -> dict[str, Any]:
    return {
        "org": {"id": org.id, "name": org.name, **(org.branding or {})},
        "agent_name": (org.branding or {}).get("agent_name", "your coordinator"),
        "org_name": org.name,
        "customer": engine.customer_view(customer),
        "entity": {"id": entity.id, **(entity.structured_attributes or {})} if entity else {},
    }


def _reply(db, customer, text, reasoning, **meta) -> Message:
    return engine.post_message(db, customer, "agent", text, reasoning=reasoning, **meta)


def _extract_memories(db, vertical: Vertical, org, customer, entity, text) -> list[str]:
    lowered = text.lower().strip()
    stored = []
    if lowered.endswith("?") or re.match(r"(what|when|where|who|why|how|which|does|do|is|are|can|could|will|would|should|remind me)\b", lowered):
        return stored
    for rule in (vertical.model_extra or {}).get("memory_extraction", []):
        if any(_has(lowered, k) for k in rule.get("keywords", [])):
            mem = memory.add(db, org_id=org.id, customer_id=customer.id, entity_id=entity.id if entity else None, memory_type=rule["type"], content=f"{customer.name.split()[0]} said: \"{text.strip()}\"", source="Customer message", confidence=0.8)
            stored.append(mem.id)
            break
    return stored


WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]


def _option_score(lowered: str, opt: dict, base) -> int:
    score = 0
    provider = str(opt.get("provider", "")).lower().split(",")[0]
    for part in (provider.split()[-1:] if provider else []) + [str(opt.get("location", "")).lower()]:
        if part and len(part) > 3 and part in lowered:
            score += 3
    starts = opt.get("starts_at")
    if not starts:
        return score
    from datetime import datetime

    when = datetime.fromisoformat(starts)
    days = (when.date() - base.date()).days if base else None
    weekday = WEEKDAYS[when.weekday()]
    if (days == 0 and _has(lowered, "today")) or (days == 1 and _has(lowered, "tomorrow")) or _has(lowered, weekday) or _has(lowered, weekday[:3]):
        score += 2
    for m in re.finditer(r"(?<![\d:])(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?(?![\d:])", lowered):
        hour, minute, ampm = int(m.group(1)), int(m.group(2) or 0), (m.group(3) or "")[:1]
        if hour > 12 or (m.group(2) is None and not ampm and not re.search(rf"(at|@|around)\s*{m.group(0)}", lowered) and len(lowered.split()) > 3 and not re.search(r"\b(works|work|please|is fine|sounds)\b", lowered)):
            continue
        h24 = hour % 12 + (12 if ampm == "p" else 0)
        if ampm:
            hour_ok = when.hour == h24
        else:
            hour_ok = when.hour % 12 == hour % 12
        if hour_ok and (m.group(2) is None or when.minute == minute):
            score += 4
    return score


def _match_option(text: str, options: list[dict], base=None) -> dict | None:
    lowered = text.lower()
    for word, idx in ORDINALS.items():
        if _has(lowered, word) and idx < len(options):
            return options[idx]
    scored = sorted(((_option_score(lowered, o, base), i) for i, o in enumerate(options)), reverse=True)
    if scored and scored[0][0] >= 3 and (len(scored) == 1 or scored[0][0] > scored[1][0]):
        return options[scored[0][1]]
    return None


def handle_customer_message(db: Session, customer: Customer, text: str, actor: str) -> dict[str, Any]:
    org = db.get(Organization, customer.organization_id)
    vertical = get_vertical(org.vertical_id)
    entity = _primary_entity(db, customer)
    text = text.strip()
    inbound = engine.post_message(db, customer, "customer", text)
    audit.record(db, org.id, actor, "message.received", f"message:{inbound.id}")
    lowered = text.lower()
    ns = _ns(db, org, customer, entity)
    stored = _extract_memories(db, vertical, org, customer, entity, text)
    case = active_case(db, customer.id)

    # 1. Workflow waiting on the customer.
    if case and case.status == "waiting_customer":
        engine.receive_customer_reply(db, case, text)
        return {"handled_by": "workflow", "case_id": case.id}

    # 2. Safety policies.
    for rule in vertical.escalation:
        if rule.action == "agent_allowed" or not any(_has(lowered, k.lower()) for k in rule.keywords):
            continue
        reasoning = {"intent": "safety_policy", "policy": rule.policy, "summary": f"Message matched the '{rule.label}' policy, which requires {rule.assigned_role.lower()} review. Did not answer it directly; routed to a human.", "memories_stored": stored}
        reply_text = render(rule.customer_reply, ns)
        if case and case.status == "waiting_human":
            intervention = db.scalar(select(HumanIntervention).where(HumanIntervention.case_id == case.id, HumanIntervention.status == "open"))
            if intervention:
                ctx = dict(intervention.context or {})
                ctx["customer_followups"] = [*ctx.get("customer_followups", []), text]
                intervention.context = ctx
            chips = ((intervention.context or {}).get("while_waiting") or {}).get("suggestions", []) if intervention else []
            _reply(db, customer, reply_text, reasoning, case_id=case.id, suggestions=chips)
            return {"handled_by": "policy", "policy": rule.policy, "case_id": case.id}
        payload = {"issue": f"{customer.name} wrote: \"{text}\" — {rule.label.lower()} policy requires review.", "policy": rule.policy, "assigned_role": rule.assigned_role, "customer_reply": reply_text}
        new_case = engine.start_case(db, vertical=vertical, org=org, customer=customer, entity=entity, workflow_type="human_review", event_type=f"policy:{rule.policy}", payload=payload, actor="agent")
        if engine.get_settings().sync_workflows is False:
            engine.run_until_paused(db, new_case)
        last = db.scalar(select(Message).where(Message.conversation_id == inbound.conversation_id, Message.sender_type == "agent").order_by(Message.timestamp.desc()))
        if last is not None:
            last.meta = {**(last.meta or {}), "reasoning": reasoning}
        return {"handled_by": "policy", "policy": rule.policy, "case_id": new_case.id}

    # 3. Pending approval answered in chat.
    if case and case.status == "waiting_approval":
        approval = db.scalar(select(Approval).where(Approval.case_id == case.id, Approval.status == "pending"))
        if approval:
            options = approval.options or []
            choice = _match_option(text, options, clock.now(db))
            said_no = any(_has(lowered, w) for w in NO)
            said_yes = any(_has(lowered, w) for w in YES)
            if choice or (said_yes and not said_no and len(options) <= 1):
                engine.decide_approval(db, approval, approve=True, option_id=(choice or (options[0] if options else {})).get("id"), actor=customer.name, customer_text=text)
                return {"handled_by": "approval", "case_id": case.id}
            if said_no and not said_yes:
                engine.decide_approval(db, approval, approve=False, option_id=None, actor=customer.name, customer_text=text)
                return {"handled_by": "approval", "case_id": case.id}
            _reply(db, customer, "Happy to — which time works best? You can tap an option above or just tell me (for example \"tomorrow at 8\").", {"intent": "clarify_approval", "summary": "A booking needs explicit approval; asked the customer to pick an option. Nothing was booked.", "memories_stored": stored}, case_id=case.id)
            return {"handled_by": "clarify", "case_id": case.id}

    # Waiting on staff: acknowledge using the workflow's configured message.
    if case and case.status == "waiting_human":
        intervention = db.scalar(select(HumanIntervention).where(HumanIntervention.case_id == case.id, HumanIntervention.status == "open"))
        waiting = (intervention.context or {}).get("while_waiting", {}) if intervention else {}
        if intervention:
            ctx = dict(intervention.context or {})
            ctx["customer_followups"] = [*ctx.get("customer_followups", []), text]
            intervention.context = ctx
        ack = waiting.get("acknowledge") or f"Thanks — {intervention.assigned_role if intervention else 'the team'} is reviewing this now and I'll update you as soon as they respond."
        _reply(db, customer, ack, {"intent": "awaiting_staff", "summary": f"Case is waiting on {intervention.assigned_role if intervention else 'staff'}; relayed the customer's follow-up to the open review.", "memories_stored": stored}, case_id=case.id)
        return {"handled_by": "awaiting_staff", "case_id": case.id}

    # 4. Intents.
    for intent in vertical.intents:
        if not any(_has(lowered, k.lower()) for k in intent.keywords):
            continue
        reasoning: dict[str, Any] = {"intent": intent.key, "memories_stored": stored}
        if intent.memory_query:
            answer, used = _recall(db, org, customer, entity, text)
            ns["memory"] = answer
            reasoning["memories_used"] = used
            reasoning["summary"] = f"Recall question; retrieved {len(used)} relevant memories for {customer.name.split()[0]} only."
        else:
            reasoning["summary"] = f"Matched the '{intent.key}' intent."
        direct = intent.memory_query and (not reasoning.get("memories_used") or reasoning["memories_used"][0].get("direct"))
        _reply(db, customer, ns["memory"] if direct else render(intent.reply, ns), reasoning)
        if intent.start_workflow:
            ev = next((e for e in vertical.events if e.workflow == intent.start_workflow), None)
            if ev:
                from .events import fire_event

                fire_event(db, org=org, customer=customer, event_type=ev.type, actor="agent", override_quiet_hours=True)
        return {"handled_by": "intent", "intent": intent.key}

    # 5. Fallback (optional LLM phrasing).
    reasoning = {"intent": "general", "memories_stored": stored, "llm": llm.provider()}
    generated = None
    if llm.provider() != "deterministic":
        system = render(vertical.agent.get("system_instructions", ""), {**ns, "org_name": org.name, "customer_first_name": ns["customer"]["first_name"]})
        recent = list(db.scalars(select(Message).where(Message.conversation_id == inbound.conversation_id).order_by(Message.timestamp.desc()).limit(8)))
        history = [{"role": "user" if m.sender_type == "customer" else "assistant", "content": m.content} for m in reversed(recent)]
        generated = llm.generate(system, history)
    if generated:
        reasoning["summary"] = "No configured intent matched; reply phrased by the configured LLM under the vertical's safety instructions. No actions taken."
        _reply(db, customer, generated, reasoning)
    else:
        name = ns["entity"].get("name") or "you"
        if stored:
            text_out = f"Got it — I've made a note of that so I'll remember next time. Anything I can help coordinate for {name}?"
        else:
            text_out = f"Thanks, {ns['customer']['first_name']}. I can help with appointments, records, reminders and questions for the {org.name} team. Want me to pass this along to them?"
        reasoning["summary"] = "No configured intent matched; offered the coordinator's scope. No actions taken."
        _reply(db, customer, text_out, reasoning)
    return {"handled_by": "fallback"}


def _recall(db, org, customer, entity, text) -> tuple[str, list[dict]]:
    lowered = text.lower()
    attrs = entity.structured_attributes if entity else {}
    used: list[dict] = []
    parts: list[str] = []
    asks_when = any(_has(lowered, w) for w in ["appointment", "recheck", "booked", "visit", "when is", "when's"])
    booked = str(attrs.get("next_appointment") or "")
    if entity and asks_when and booked and not booked.lower().startswith("none"):
        return f"{attrs.get('name', 'Your')}'s next appointment: {booked}.", [{"source": "Entity record", "content": f"next_appointment: {booked}", "direct": True}]
    for key, val in (attrs or {}).items():
        label = key.replace("_", " ")
        if key not in {"name", "next_appointment"} and isinstance(val, str) and val and _has(lowered, label):
            return f"{attrs.get('name', 'Your')}'s {label}: {val}.", [{"source": "Entity record", "content": f"{key}: {val}", "direct": True}]
    if entity and "next" in lowered and "appointment" in lowered:
        parts.append(f"next appointment — {attrs.get('next_appointment', 'none scheduled')}.")
        used.append({"source": "Entity record", "content": f"next_appointment: {attrs.get('next_appointment')}"})
    hits = memory.retrieve(db, org.id, customer.id, text, k=2, min_score=0.12)
    if not hits:
        words = {w.rstrip("s") for w in re.findall(r"[a-z]{4,}", lowered)} - {"what", "when", "does", "have", "about", "there", "your", "enjoy", "like"}
        for mem in memory.for_customer(db, org.id, customer.id):
            tags = {w.rstrip("s") for w in re.findall(r"[a-z]{4,}", f"{mem.source} {mem.memory_type.replace('_', ' ')}".lower())}
            if words & tags:
                hits.append((mem, 0.0))
    for mem, score in hits:
        if len(parts) >= 2:
            break
        parts.append(mem.content)
        used.append({"id": mem.id, "type": mem.memory_type, "content": mem.content, "source": mem.source, "score": score})
    if not parts:
        return "I don't have anything on file about that yet — I can ask the team.", used
    return " ".join(parts), used


def handle_reset_conversation(db: Session, customer: Customer) -> None:  # pragma: no cover - reserved
    _ = clock.now(db)
