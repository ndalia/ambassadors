"""Demo authentication: each seeded user has a bearer token. Roles: admin, operator, customer.
Every resource lookup is scoped to the caller's organization (and customer, for customers);
out-of-scope resources return 404 so their existence is not disclosed."""

from fastapi import Depends, Header, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from .db import get_db
from .models import DemoUser


def current_user(authorization: str | None = Header(default=None), db: Session = Depends(get_db)) -> DemoUser:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(401, "missing demo token")
    token = authorization.split(" ", 1)[1].strip()
    user = db.scalar(select(DemoUser).where(DemoUser.token == token))
    if user is None:
        raise HTTPException(401, "invalid demo token")
    return user


def ensure_org(user: DemoUser, org_id: str | None) -> None:
    if org_id is None or user.organization_id != org_id:
        raise HTTPException(404, "not found")


def ensure_customer(user: DemoUser, org_id: str | None, customer_id: str | None) -> None:
    ensure_org(user, org_id)
    if user.role == "customer" and user.customer_id != customer_id:
        raise HTTPException(404, "not found")


def ensure_staff(user: DemoUser) -> None:
    if user.role not in {"admin", "operator"}:
        raise HTTPException(403, "staff only")
