"""Tool registry. Tool *definitions* (schema, scope, policy, retry, data) live in vertical
configs; this module only provides generic mock handlers that mutate consistent demo state.
A live implementation can be registered under the same handler name without touching the engine.
"""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from . import clock, memory
from .models import Case, Customer, Entity, Event, ExternalRecord, Organization, new_id
from .verticals import ToolDef, Vertical


class ToolError(Exception):
    """A (possibly transient) failure reported by a tool."""


@dataclass
class ToolContext:
    db: Session
    vertical: Vertical
    org: Organization
    customer: Customer
    entity: Entity | None
    case: Case
    attempt: int


Handler = Callable[[ToolContext, dict[str, Any], ToolDef], dict[str, Any]]
HANDLERS: dict[str, Handler] = {}


def handler(name: str) -> Callable[[Handler], Handler]:
    def deco(fn: Handler) -> Handler:
        HANDLERS[name] = fn
        return fn

    return deco


def _entity_name(ctx: ToolContext) -> str:
    return (ctx.entity.structured_attributes.get("name") if ctx.entity else None) or ctx.customer.name


@handler("mock.profile")
def _profile(ctx: ToolContext, args: dict, tool: ToolDef) -> dict:
    entities = ctx.db.scalars(select(Entity).where(Entity.customer_id == ctx.customer.id)).all()
    return {
        "customer": {"id": ctx.customer.id, "name": ctx.customer.name, "consent": ctx.customer.consent_status},
        "entities": [{"id": e.id, "type": e.entity_type, **e.structured_attributes} for e in entities],
        "summary": f"{ctx.customer.name} · {len(entities)} {ctx.vertical.primary_entity}(s) on file",
    }


@handler("mock.entity_history")
def _entity_history(ctx: ToolContext, args: dict, tool: ToolDef) -> dict:
    mems = memory.for_customer(ctx.db, ctx.org.id, ctx.customer.id)
    entity_id = args.get("entity_id")
    facts = [
        {"memory_id": m.id, "type": m.memory_type, "content": m.content, "source": m.source}
        for m in mems
        if entity_id is None or m.entity_id in (entity_id, None)
    ]
    return {"facts": facts[:8], "summary": f"Reviewed {len(facts)} stored facts for {_entity_name(ctx)}"}


@handler("mock.availability")
def _availability(ctx: ToolContext, args: dict, tool: ToolDef) -> dict:
    if tool.model_extra.get("simulate_failure") == "first_attempt" and ctx.attempt == 1:
        raise ToolError(tool.model_extra.get("failure_message", "Simulated upstream timeout"))
    service = args.get("service") or ""
    slots = tool.data.get("slots", {}).get(service, [])
    base = clock.now(ctx.db)
    options, excluded = [], []
    for i, slot in enumerate(slots):
        when, label = clock.format_slot(base, int(slot.get("day_offset", 0)), slot.get("time", "09:00"))
        option = {
            "id": f"{service}-{i + 1}",
            "label": label,
            "when_text": clock.slot_phrases(when, int(slot.get("day_offset", 0)))[0],
            "when_short": clock.slot_phrases(when, int(slot.get("day_offset", 0)))[1],
            "starts_at": when.isoformat(),
            **{k: v for k, v in slot.items() if k not in {"day_offset", "time"}},
        }
        (excluded if slot.get("excluded_reason") else options).append(option)
    return {
        "options": options,
        "excluded": excluded,
        "summary": f"{len(options)} matching openings from {tool.system}"
        + (f"; {len(excluded)} excluded" if excluded else ""),
    }


@handler("mock.rank")
def _rank(ctx: ToolContext, args: dict, tool: ToolDef) -> dict:
    options = list(args.get("options") or [])
    options.sort(key=lambda o: (o.get("distance_miles", 0), o.get("starts_at", "")))
    for i, o in enumerate(options):
        o["recommended"] = i == 0
    recommended = options[0] if options else None
    return {
        "options": options,
        "recommended": recommended,
        "summary": f"Ranked {len(options)} options; recommended {recommended['provider']} ({recommended['label']})"
        if recommended
        else "No options to rank",
    }


@handler("mock.book")
def _book(ctx: ToolContext, args: dict, tool: ToolDef) -> dict:
    option = args.get("option")
    if not option:
        raise ToolError("No approved option to book")
    service_label = args.get("service_label") or "appointment"
    record = ExternalRecord(
        organization_id=ctx.org.id,
        customer_id=ctx.customer.id,
        case_id=ctx.case.id,
        system=option.get("location") or tool.system,
        kind="appointment",
        status="booked",
        data={
            "confirmation": new_id("CNF").upper().replace("CNF_", "CNF-")[:12],
            "service": service_label,
            "entity": _entity_name(ctx),
            **option,
        },
        created_at=clock.now(ctx.db),
        updated_at=clock.now(ctx.db),
    )
    ctx.db.add(record)
    if ctx.entity is not None:
        attrs = dict(ctx.entity.structured_attributes)
        starts = option.get("starts_at")
        when_txt = datetime.fromisoformat(starts).strftime("on %a, %b %-d at %-I:%M %p") if starts else option["label"]
        attrs["next_appointment"] = f"{service_label.capitalize()} {when_txt}" + (f" with {option['provider']}" if option.get("provider") else "")
        ctx.entity.structured_attributes = attrs
    memory.add(
        ctx.db,
        org_id=ctx.org.id,
        customer_id=ctx.customer.id,
        entity_id=ctx.entity.id if ctx.entity else None,
        memory_type="appointments",
        content=f"{service_label.capitalize()} booked for {option['label']} with {option.get('provider', 'the provider')} at {option.get('location', '')} (confirmation {record.data['confirmation']}).",
        source=f"Agent action · {tool.system}",
        confidence=1.0,
    )
    ctx.db.flush()
    appointment = {"id": record.id, "confirmation": record.data["confirmation"], **option}
    return {"appointment": appointment, "summary": f"Booked {option['label']} with {option.get('provider')} ({record.data['confirmation']})"}


@handler("mock.records")
def _records(ctx: ToolContext, args: dict, tool: ToolDef) -> dict:
    base = clock.now(ctx.db)
    docs = [
        {"title": d["title"], "date": (base - timedelta(days=int(d.get("days_ago", 0)))).strftime("%b %-d, %Y")}
        for d in tool.data.get("documents", [])
    ]
    ctx.db.add(
        ExternalRecord(
            organization_id=ctx.org.id,
            customer_id=ctx.customer.id,
            case_id=ctx.case.id,
            system=tool.system,
            kind="records_retrieval",
            status="retrieved",
            data={"documents": docs, "authorized": True},
            created_at=base,
            updated_at=base,
        )
    )
    return {"documents": docs, "summary": f"Retrieved {len(docs)} authorized documents"}


@handler("mock.static")
def _static(ctx: ToolContext, args: dict, tool: ToolDef) -> dict:
    result = dict(tool.data.get("result", {}))
    result.setdefault("summary", "Done")
    return result


@handler("mock.submit")
def _submit(ctx: ToolContext, args: dict, tool: ToolDef) -> dict:
    docs = args.get("documents") or []
    recipient = args.get("recipient") or "recipient"
    base = clock.now(ctx.db)
    record = ExternalRecord(
        organization_id=ctx.org.id,
        customer_id=ctx.customer.id,
        case_id=ctx.case.id,
        system=tool.system,
        kind="document_submission",
        status="sent",
        data={"recipient": recipient, "documents": docs},
        created_at=base,
        updated_at=base,
    )
    ctx.db.add(record)
    ctx.db.flush()
    return {"submission": {"id": record.id, "recipient": recipient, "count": len(docs)}, "summary": f"Sent {len(docs)} documents to {recipient}"}


@handler("mock.notify")
def _notify(ctx: ToolContext, args: dict, tool: ToolDef) -> dict:
    base = clock.now(ctx.db)
    record = ExternalRecord(
        organization_id=ctx.org.id,
        customer_id=ctx.customer.id,
        case_id=ctx.case.id,
        system=tool.system,
        kind="notification",
        status="delivered",
        data={"recipient": args.get("recipient"), "message": args.get("message")},
        created_at=base,
        updated_at=base,
    )
    ctx.db.add(record)
    ctx.db.flush()
    return {"notification": {"id": record.id, "recipient": args.get("recipient")}, "summary": f"Notified {args.get('recipient')}"}


@handler("mock.reminder")
def _reminder(ctx: ToolContext, args: dict, tool: ToolDef) -> dict:
    base = clock.now(ctx.db)
    days = float(args.get("days_from_now") or 0)
    when = base + timedelta(days=days, hours=8 if days == 0 else 0)
    ev = Event(
        organization_id=ctx.org.id,
        customer_id=ctx.customer.id,
        event_type=args.get("event_type") or "reminder",
        payload={"note": args.get("note"), "source_case": ctx.case.id},
        scheduled_at=when,
        status="scheduled",
        created_at=base,
    )
    ctx.db.add(ev)
    ctx.db.flush()
    return {"event": {"id": ev.id, "scheduled_at": when.isoformat(), "note": args.get("note")}, "summary": f"Scheduled: {args.get('note')}"}


@handler("mock.work_queue")
def _work_queue(ctx: ToolContext, args: dict, tool: ToolDef) -> dict:
    base = clock.now(ctx.db)
    record = ExternalRecord(
        organization_id=ctx.org.id,
        customer_id=ctx.customer.id,
        case_id=ctx.case.id,
        system=tool.system,
        kind="work_queue_item",
        status=args.get("status") or "resolved",
        data={"item": args.get("item"), "note": args.get("note")},
        created_at=base,
        updated_at=base,
    )
    ctx.db.add(record)
    ctx.db.flush()
    return {"work_item": {"id": record.id, "status": record.status}, "summary": f"Work queue item '{args.get('item')}' marked {record.status}"}


@handler("mock.status")
def _status(ctx: ToolContext, args: dict, tool: ToolDef) -> dict:
    records = ctx.db.scalars(select(ExternalRecord).where(ExternalRecord.case_id == ctx.case.id)).all()
    return {"records": [{"kind": r.kind, "status": r.status} for r in records], "summary": f"{len(records)} external records for this case"}


def execute(ctx: ToolContext, tool: ToolDef, args: dict[str, Any]) -> dict[str, Any]:
    if tool.handler not in HANDLERS:
        raise ToolError(f"No implementation registered for {tool.handler}")
    return HANDLERS[tool.handler](ctx, args, tool)
