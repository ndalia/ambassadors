"""Customer memory: structured facts with source attribution plus semantic retrieval.

Embeddings use a deterministic hashed bag-of-words vector so retrieval works offline.
On PostgreSQL the same vectors can be moved to a pgvector column (see docs/ARCHITECTURE.md).
"""

import hashlib
import math
import re

from sqlalchemy import select
from sqlalchemy.orm import Session

from . import clock
from .models import Memory

DIM = 256
_WORD = re.compile(r"[a-z0-9]+")
_STOP = {
    "the", "a", "an", "and", "or", "of", "to", "in", "on", "for", "is", "was", "it", "at", "be", "with",
    "his", "her", "he", "she", "my", "me", "i", "you", "your", "what", "when", "did", "does", "do", "has",
    "have", "this", "that", "are", "by", "from", "after", "before", "about", "can", "will",
}
_SYNONYMS = {
    "meds": "medication", "medications": "medication", "medicine": "medication", "pill": "medication",
    "carprofen": "medication", "appointments": "appointment", "visit": "appointment", "booked": "appointment",
    "vet": "veterinarian", "surgery": "procedure", "dental": "procedure", "shots": "vaccine",
    "vaccination": "vaccine", "booster": "vaccine", "boosters": "vaccine", "heart": "cardiology",
    "murmur": "cardiology", "warranty": "warranty", "hvac": "hvac", "furnace": "hvac", "ac": "hvac",
}


def _tokens(text: str) -> list[str]:
    words = [w for w in _WORD.findall(text.lower()) if w not in _STOP]
    return [_SYNONYMS.get(w, w) for w in words]


def embed(text: str) -> list[float]:
    vec = [0.0] * DIM
    for tok in _tokens(text):
        h = int(hashlib.md5(tok.encode()).hexdigest(), 16)
        vec[h % DIM] += 1.0 if (h >> 9) % 2 == 0 else -1.0
    norm = math.sqrt(sum(v * v for v in vec)) or 1.0
    return [round(v / norm, 5) for v in vec]


def similarity(a: list[float], b: list[float]) -> float:
    if not a or not b:
        return 0.0
    return sum(x * y for x, y in zip(a, b))


def add(
    db: Session,
    *,
    org_id: str,
    customer_id: str,
    memory_type: str,
    content: str,
    source: str,
    entity_id: str | None = None,
    confidence: float = 0.9,
) -> Memory:
    ts = clock.now(db)
    mem = Memory(
        organization_id=org_id,
        customer_id=customer_id,
        entity_id=entity_id,
        memory_type=memory_type,
        content=content,
        source=source,
        confidence=confidence,
        embedding=embed(content),
        created_at=ts,
        updated_at=ts,
    )
    db.add(mem)
    db.flush()
    return mem


def update(db: Session, mem: Memory, *, content: str | None = None, memory_type: str | None = None, source: str | None = None) -> Memory:
    if content is not None:
        mem.content = content
        mem.embedding = embed(content)
    if memory_type is not None:
        mem.memory_type = memory_type
    if source is not None:
        mem.source = source
    mem.confidence = 1.0
    mem.updated_at = clock.now(db)
    return mem


def for_customer(db: Session, org_id: str, customer_id: str) -> list[Memory]:
    stmt = (
        select(Memory)
        .where(Memory.organization_id == org_id, Memory.customer_id == customer_id)
        .order_by(Memory.created_at.desc())
    )
    return list(db.scalars(stmt))


def retrieve(db: Session, org_id: str, customer_id: str, query: str, k: int = 4, min_score: float = 0.05) -> list[tuple[Memory, float]]:
    q = embed(query)
    scored = [(m, similarity(q, m.embedding or embed(m.content))) for m in for_customer(db, org_id, customer_id)]
    scored.sort(key=lambda pair: pair[1], reverse=True)
    return [(m, round(s, 3)) for m, s in scored[:k] if s >= min_score]


def window_of(text: str) -> str | None:
    t = text.lower()
    if re.search(r"after\s*\d|afternoon|late[- ]day", t):
        return "afternoon"
    if "evening" in t:
        return "evening"
    if re.search(r"morning|first appointment|early", t) and not re.search(r"mornings? (no longer|don't|do not|doesn't)", t):
        return "morning"
    return None


def preferences(db: Session, org_id: str, customer_id: str) -> list[Memory]:
    mems = [m for m in for_customer(db, org_id, customer_id) if m.memory_type == "owner_preferences"]
    mems.sort(key=lambda m: m.updated_at or m.created_at, reverse=True)
    return mems


def preferred_window(db: Session, org_id: str, customer_id: str) -> tuple[str | None, Memory | None]:
    for mem in preferences(db, org_id, customer_id):
        window = window_of(mem.content)
        if window:
            return window, mem
    return None, None


def sync_profile(db: Session, org_id: str, customer_id: str) -> None:
    """Keep structured preference fields in line with corrected or forgotten preference memories."""
    from .models import Customer, Entity

    customer = db.get(Customer, customer_id)
    prefs = preferences(db, org_id, customer_id)
    window, _ = preferred_window(db, org_id, customer_id)
    contact = dict(customer.contact_preferences or {})
    contact["preferred_times"] = window or "any"
    customer.contact_preferences = contact
    for entity in db.scalars(select(Entity).where(Entity.customer_id == customer_id)):
        own = [m for m in prefs if m.entity_id == entity.id]
        attrs = dict(entity.structured_attributes or {})
        if "known_preferences" in attrs:
            attrs["known_preferences"] = own[0].content if own else "None on file"
            entity.structured_attributes = attrs
