"""Deterministic demo seed / reset.

Every reset drops all demo data and recreates it from the vertical fixtures, so a
salesperson always starts from the same state. Historical cases for the dashboard are
generated with a fixed random seed per organization.
"""

import hashlib
import random
from datetime import timedelta

from sqlalchemy.orm import Session

from . import clock, memory
from .db import get_engine, session_scope
from .models import (
    Agent,
    Base,
    Case,
    Conversation,
    Customer,
    DemoState,
    DemoUser,
    Entity,
    Message,
    Organization,
    utcnow,
)
from .verticals import load_verticals

SEED_VERSION = "2026.11-1"


def _token(user_id: str) -> str:
    return "demo_" + hashlib.sha256(f"ambassadors:{user_id}".encode()).hexdigest()[:24]


def init_db() -> None:
    Base.metadata.create_all(get_engine())


def reset_demo() -> None:
    eng = get_engine()
    Base.metadata.drop_all(eng)
    Base.metadata.create_all(eng)
    with session_scope() as db:
        start = clock.default_start()
        db.add(DemoState(id=1, simulated_time=start, real_anchor=utcnow(), seed_version=SEED_VERSION, reset_count=0))
        db.flush()
        for vertical in load_verticals().values():
            _seed_vertical(db, vertical, start)


def ensure_seeded() -> None:
    init_db()
    with session_scope() as db:
        if db.get(DemoState, 1) is None or db.query(Organization).count() == 0:
            needs = True
        else:
            needs = False
    if needs:
        reset_demo()


def _seed_vertical(db: Session, vertical, start) -> None:
    fixtures = vertical.fixtures
    for org_fx in fixtures["organizations"]:
        org = Organization(id=org_fx["id"], name=org_fx["name"], vertical_id=vertical.id, branding=org_fx.get("branding", {}), configuration=org_fx.get("configuration", {}))
        db.add(org)
        db.flush()
        for u in org_fx.get("users", []):
            db.add(DemoUser(id=u["id"], organization_id=org.id, name=u["name"], role=u["role"], title=u.get("title", ""), token=_token(u["id"])))
        for c in org_fx.get("customers", []):
            customer = Customer(
                id=c["id"],
                organization_id=org.id,
                name=c["name"],
                contact_preferences=c.get("contact_preferences", {}),
                consent_status=c.get("consent_status", "opted_in"),
                profile={"first_name": c.get("first_name", c["name"].split()[0]), **c.get("profile", {})},
            )
            db.add(customer)
            db.flush()
            db.add(DemoUser(id=f"usr_{c['id']}", organization_id=org.id, name=c["name"], role="customer", title="Customer", customer_id=c["id"], token=_token(f"usr_{c['id']}")))
            for e in c.get("entities", []):
                db.add(Entity(id=e["id"], organization_id=org.id, customer_id=customer.id, entity_type=e.get("type", vertical.primary_entity), structured_attributes=e.get("attributes", {})))
            agent = Agent(id=f"agt_{c['id']}", organization_id=org.id, customer_id=customer.id, configuration={"role": vertical.agent.get("role"), "style": vertical.agent.get("communication_style"), "name": org.branding.get("agent_name")}, status="active")
            db.add(agent)
            conv = Conversation(id=f"conv_{c['id']}", organization_id=org.id, agent_id=agent.id, channel=c.get("contact_preferences", {}).get("channel", "sms"), created_at=start - timedelta(days=180))
            db.add(conv)
            db.flush()
            for m in c.get("memories", []):
                mem = memory.add(db, org_id=org.id, customer_id=customer.id, entity_id=m.get("entity"), memory_type=m["type"], content=m["content"].replace("{date}", (start - timedelta(days=float(m.get("days_ago", 0)))).strftime("%b %-d")), source=m.get("source", "Seed data"), confidence=float(m.get("confidence", 0.9)))
                when = start - timedelta(days=float(m.get("days_ago", 0)))
                mem.created_at = mem.updated_at = when
            for i, h in enumerate(c.get("history", [])):
                db.add(Message(organization_id=org.id, conversation_id=conv.id, sender_type=h["sender"], content=h["content"], timestamp=start - timedelta(days=float(h.get("days_ago", 0))) + timedelta(minutes=i * 3), meta={"kind": "text", "seeded": True}))
        _seed_history(db, vertical, org, org_fx.get("history"), start)
        db.flush()


def _seed_history(db: Session, vertical, org: Organization, spec, start) -> None:
    if not spec:
        return
    rng = random.Random(f"{org.id}:{SEED_VERSION}")
    workflows = list(spec["mix"].keys())
    weights = list(spec["mix"].values())
    for i in range(int(spec["cases"])):
        wf_key = rng.choices(workflows, weights)[0]
        wf = vertical.workflows[wf_key]
        created = start - timedelta(days=rng.uniform(1, spec["days"]), hours=rng.uniform(0, 8))
        completed = rng.random() < spec["completion_rate"]
        responded = rng.random() < spec["response_rate"]
        escalated = rng.random() < spec["escalation_rate"]
        appointment = completed and rng.random() < spec["appointment_rate"]
        db.add(
            Case(
                id=f"hist_{org.id}_{i:03d}",
                organization_id=org.id,
                customer_id=None,
                entity_id=None,
                workflow_type=wf_key,
                objective=wf.name,
                status="completed" if completed else rng.choice(["cancelled", "completed"]) if responded else "cancelled",
                context={"seeded": True},
                outcome={
                    "minutes_saved": wf.minutes_saved,
                    "responded": responded,
                    "escalated": escalated,
                    "appointment": appointment,
                    "success": completed,
                    "messages": rng.randint(3, 9),
                    "response_minutes": round(rng.uniform(0.3, 4.0), 1),
                },
                seeded=1,
                created_at=created,
                completed_at=created + timedelta(hours=rng.uniform(0.2, 30)),
            )
        )
    org.configuration = {**(org.configuration or {}), "active_agents": spec.get("active_agents", 0)}
