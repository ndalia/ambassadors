# Additive case ownership and handoff

Integrator-approved 2026-11-03. Implementation and verification status is recorded
in the execution ledger. Frozen `HumanCase` and resolution contracts remain
unchanged.

New `/api/v1/cases/:id/work` routes expose staff-only ownership, severity, due
time and a bounded immutable audit trail. The case-work revision is independent
of case resolution. The server derives the acting staff member and business
from the session. Neither a request body nor a handoff target supplies authority.

Claim, handoff, internal note and triage mutations require an expected revision
and an idempotency key. A successful mutation records its revision, actor, audit
entry and immutable receipt in one transaction. Exact key replay returns the
saved receipt; mismatched arguments and stale concurrent writes conflict.
Closed cases reject work mutations. Existing resolution authority and its
separate customer/Manager decisions are preserved.

An owner can hand work to an active allowed staff actor. A Manager may override
ownership or unassign work. Internal notes are bounded and visible only to staff;
they are never copied into customer messages. Audit reads use stable cursor
pages, exact counts and a maximum page size of 50; the initial panel reads at
most 20 entries.

The pilot staff directory contains only the existing fictional operator and
Manager identities. It is not production team provisioning or proof of
cross-business isolation. Real invitations, offboarding, dynamic staff identity
and tenant administration remain separate roadmap work.
