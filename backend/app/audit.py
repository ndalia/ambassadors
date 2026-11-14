from sqlalchemy.orm import Session

from .models import AuditEvent


def record(db: Session, org_id: str, actor: str, action: str, resource: str, case_id: str | None = None, **details) -> AuditEvent:
    from . import clock

    event = AuditEvent(organization_id=org_id, case_id=case_id, actor=actor[:255], action=action, resource=resource, details=details, timestamp=clock.now(db))
    db.add(event)
    return event
