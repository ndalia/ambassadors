"""Simulated demo clock.

Demo time starts at 10:00 local on the day of the last reset and advances in real time,
so quiet hours and relative dates are deterministic for every demo.
"""

from datetime import datetime, timedelta

from sqlalchemy.orm import Session

from .models import DemoState, utcnow


def default_start() -> datetime:
    return datetime.now().replace(hour=10, minute=0, second=0, microsecond=0)


def get_state(db: Session) -> DemoState:
    state = db.get(DemoState, 1)
    if state is None:
        state = DemoState(id=1, simulated_time=default_start(), real_anchor=utcnow())
        db.add(state)
        db.flush()
    return state


def now(db: Session) -> datetime:
    state = get_state(db)
    return state.simulated_time + (utcnow() - state.real_anchor)


def set_time(db: Session, value: datetime) -> None:
    state = get_state(db)
    state.simulated_time = value
    state.real_anchor = utcnow()


def slot_phrases(when: datetime, day_offset: int) -> tuple[str, str]:
    """Sentence forms of a slot: ('tomorrow at 8:00 AM', 'tomorrow at 8')."""
    day = {0: "today", 1: "tomorrow"}.get(day_offset) or when.strftime("%a, %b %-d")
    short_time = when.strftime("%-I") if when.minute == 0 else when.strftime("%-I:%M")
    return f"{day} at {when.strftime('%-I:%M %p')}", f"{day} at {short_time}"


def format_slot(base: datetime, day_offset: int, time: str) -> tuple[datetime, str]:
    hour, minute = (int(x) for x in time.split(":"))
    when = (base + timedelta(days=day_offset)).replace(hour=hour, minute=minute, second=0, microsecond=0)
    if day_offset == 0:
        day = "Today"
    elif day_offset == 1:
        day = "Tomorrow"
    else:
        day = when.strftime("%a, %b %-d")
    return when, f"{day} · {when.strftime('%-I:%M %p')}"
