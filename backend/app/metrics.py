"""Enterprise outcome metrics, derived from persisted cases, messages, tool executions and
interventions. Seeded historical cases and live demo cases are combined; all dollar
figures are estimates from the vertical's configured assumptions."""

from collections import Counter
from datetime import timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from . import clock
from .models import Case, Conversation, HumanIntervention, Message, Organization, ProceduralSuggestion, ToolExecution
from .verticals import get_vertical


def compute(db: Session, org: Organization) -> dict[str, Any]:
    vertical = get_vertical(org.vertical_id)
    m = vertical.metrics
    now = clock.now(db)
    window_start = now - timedelta(days=30)
    cases = list(db.scalars(select(Case).where(Case.organization_id == org.id, Case.created_at >= window_start)))
    live = [c for c in cases if not c.seeded]
    total = len(cases)
    out = [c.outcome or {} for c in cases]
    completed = sum(1 for c in cases if c.status == "completed")
    escalated = sum(1 for o in out if o.get("escalated"))
    responded = sum(1 for o in out if o.get("responded"))
    appointments = sum(1 for o in out if o.get("appointment"))
    minutes = sum(float(o.get("minutes_saved", 0)) for c, o in zip(cases, out) if c.status == "completed")
    seeded_messages = sum(int(o.get("messages", 0)) for c, o in zip(cases, out) if c.seeded)
    conv_ids = [cid for (cid,) in db.execute(select(Conversation.id).where(Conversation.organization_id == org.id))]
    live_messages = list(db.scalars(select(Message).where(Message.conversation_id.in_(conv_ids), Message.timestamp >= window_start)))
    live_messages = [msg for msg in live_messages if not (msg.meta or {}).get("seeded")]
    messages = seeded_messages + len(live_messages)
    hours = minutes / 60
    labor = hours * float(m.get("labor_rate_per_hour", 35))
    assumptions = {"booking_attribution": 0.3, "platform_fee_per_month": 500, **{k: v for k, v in m.items() if k != "labels"}}
    revenue = appointments * float(m.get("appointment_value", 0)) * float(assumptions["booking_attribution"])
    usage_cost = total * float(m.get("agent_cost_per_case", 0.4)) + messages * float(m.get("agent_cost_per_message", 0.004))
    agent_cost = usage_cost + float(assumptions["platform_fee_per_month"])
    interventions = list(db.scalars(select(HumanIntervention).where(HumanIntervention.organization_id == org.id)))
    tool_runs = list(db.scalars(select(ToolExecution).where(ToolExecution.case_id.in_([c.id for c in live])))) if live else []
    response_minutes = [float(o["response_minutes"]) for o in out if o.get("response_minutes")]

    days = []
    for i in range(13, -1, -1):
        day = (now - timedelta(days=i)).date()
        day_cases = [c for c in cases if c.created_at.date() == day]
        days.append({"date": day.isoformat(), "cases": len(day_cases), "completed": sum(1 for c in day_cases if c.status == "completed"), "escalated": sum(1 for c in day_cases if (c.outcome or {}).get("escalated"))})

    by_workflow = Counter(c.workflow_type for c in cases)
    workflows = [
        {"key": k, "name": vertical.workflows[k].name if k in vertical.workflows else k.replace("_", " ").title(), "cases": n, "completed": sum(1 for c in cases if c.workflow_type == k and c.status == "completed")}
        for k, n in by_workflow.most_common()
    ]

    def rate(n: int) -> float:
        return round(n / total, 3) if total else 0.0

    return {
        "window_days": 30,
        "simulated": True,
        "assumptions": assumptions,
        "labels": m.get("labels", {}),
        "active_agents": (org.configuration or {}).get("active_agents", 0),
        "cases": {"total": total, "live": len(live), "completed": completed, "active": sum(1 for c in live if c.status not in {"completed", "cancelled"})},
        "rates": {"completion": rate(completed), "escalation": rate(escalated), "response": rate(responded)},
        "appointments": appointments,
        "messages": messages,
        "hours_saved": round(hours, 1),
        "avg_response_minutes": round(sum(response_minutes) / len(response_minutes), 1) if response_minutes else 0,
        "interventions": {"open": sum(1 for i in interventions if i.status == "open"), "resolved": sum(1 for i in interventions if i.status == "resolved")},
        "learnings_pending": db.query(ProceduralSuggestion).filter(ProceduralSuggestion.organization_id == org.id, ProceduralSuggestion.status == "pending_review").count(),
        "tool_calls": {"total": len(tool_runs), "retried": sum(1 for t in tool_runs if t.execution_status == "failed")},
        "roi": {
            "labor_savings": round(labor),
            "revenue_influenced": round(revenue),
            "agent_cost": round(agent_cost, 2),
            "usage_cost": round(usage_cost, 2),
            "net_value": round(labor + revenue - agent_cost),
        },
        "daily": days,
        "workflows": workflows,
    }
