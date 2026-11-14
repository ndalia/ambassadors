"""Proactive event intake with consent, quiet hours, de-duplication and rate limits."""

from datetime import timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from . import audit, clock, engine
from .models import Case, Customer, Entity, Event, Message, Organization
from .verticals import get_vertical


class EventResult(dict):
    pass


def fire_event(
    db: Session,
    *,
    org: Organization,
    customer: Customer,
    event_type: str,
    payload: dict[str, Any] | None = None,
    actor: str,
    override_quiet_hours: bool = False,
) -> EventResult:
    vertical = get_vertical(org.vertical_id)
    definition = vertical.event(event_type)
    data = {**(definition.model_extra or {}).get("default_payload", {}), **(payload or {})}
    now = clock.now(db)
    entity_id = data.get("entity_id")
    entity = db.get(Entity, entity_id) if entity_id else db.scalar(select(Entity).where(Entity.customer_id == customer.id).order_by(Entity.id))
    if entity is not None and entity.customer_id != customer.id:
        raise PermissionError("entity does not belong to this customer")
    event = Event(organization_id=org.id, customer_id=customer.id, event_type=event_type, payload=data, scheduled_at=now, status="received", created_at=now)
    db.add(event)
    db.flush()

    def done(status: str, reason: str = "", case: Case | None = None) -> EventResult:
        event.status = status
        event.status_reason = reason
        event.case_id = case.id if case else None
        audit.record(db, org.id, actor, f"event.{status}", f"event:{event.id}", case_id=event.case_id, event_type=event_type, reason=reason)
        return EventResult(event_id=event.id, status=status, reason=reason, case_id=event.case_id)

    config = org.configuration or {}
    if definition.proactive and customer.consent_status != "opted_in":
        return done("suppressed", f"{customer.name} has opted out of proactive messages")

    quiet = config.get("quiet_hours")
    if definition.proactive and quiet and not override_quiet_hours:
        start, end = int(quiet["start"]), int(quiet["end"])
        hour = now.hour
        in_quiet = hour >= start or hour < end if start > end else start <= hour < end
        if in_quiet:
            resume = now.replace(hour=end, minute=0, second=0, microsecond=0)
            if resume <= now:
                resume += timedelta(days=1)
            event.scheduled_at = resume
            return done("deferred", f"Quiet hours ({start}:00–{end}:00); deferred to {resume.strftime('%-I:%M %p')}")

    if definition.workflow:
        duplicate = db.scalar(
            select(Case).where(
                Case.customer_id == customer.id,
                Case.workflow_type == definition.workflow,
                Case.entity_id == (entity.id if entity else None),
                Case.status.in_(engine.ACTIVE),
            )
        )
        if duplicate:
            return done("deduplicated", f"An active {definition.label.lower()} case already exists", duplicate)
        if (definition.model_extra or {}).get("once_per_entity"):
            finished = db.scalar(
                select(Case).where(
                    Case.customer_id == customer.id,
                    Case.workflow_type == definition.workflow,
                    Case.entity_id == (entity.id if entity else None),
                    Case.status == "completed",
                )
            )
            if finished:
                who = (entity.structured_attributes or {}).get("name") if entity else customer.name
                return done("deduplicated", f"{definition.label} was already handled for {who}; reset the demo to replay it", finished)

    limit = int(config.get("max_proactive_per_day", 0) or 0)
    if definition.proactive and limit:
        conv = engine.conversation_for(db, customer.id)
        start_of_day = now.replace(hour=0, minute=0, second=0, microsecond=0)
        sent = db.scalar(
            select(func.count()).select_from(Message).where(
                Message.conversation_id == conv.id,
                Message.timestamp >= start_of_day,
                Message.sender_type == "agent",
            )
        ) or 0
        proactive_today = sum(
            1
            for m in db.scalars(select(Message).where(Message.conversation_id == conv.id, Message.timestamp >= start_of_day))
            if (m.meta or {}).get("kind") == "proactive"
        )
        if proactive_today >= limit:
            return done("suppressed", f"Daily proactive limit reached ({limit}); {sent} agent messages today")

    if not definition.workflow:
        return done("recorded")
    case = engine.start_case(
        db,
        vertical=vertical,
        org=org,
        customer=customer,
        entity=entity,
        workflow_type=definition.workflow,
        event_type=event_type,
        payload=data,
        actor=f"agent (event: {event_type})",
    )
    return done("processed", "", case)
