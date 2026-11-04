# Separate playbook approval from activation

Integrator-approved 2026-11-04. Implement the first organization-wide slice of
the Phase 4 design in `44_VERSIONED_PLAYBOOK_ROLLOUT_DESIGN.md`. Preserve the
frozen `Playbook` DTO; expose revision/evaluation/rollout through the additive
`src/contracts/playbook-rollout.ts` contract.

Staff reads:

- `GET /api/v1/playbooks/:id/version/page?limit=20&cursor=...`
- `GET /api/v1/playbooks/:id/rollback-targets/page?limit=20&cursor=...`

Both use exact counts, twenty default/fifty maximum rows, scoped unique cursors
and whitelisted projections. Manager mutation:
`POST /api/v1/playbooks/:id/rollout` with the typed action, actor assertion,
expected rollout version, exact policy digest and idempotency key. Rollback
also names one previously active, lower-revision target of the same org/code;
the server rechecks its passed evaluation/digest and activates it atomically.

New approvals persist the existing six-vector policy evidence and stage the
revision with `enabled=false`. Activation is explicit. Activating while another
revision is active conflicts; pause or explicit rollback is required. Pause
blocks subsequent automatic reuse with no implicit fallback. Existing receipts
and transactions already holding the policy lock are preserved. Previously
approved/enabled policies may retain their existing authority only through a
validated, labelled migration record; invalid legacy policies fail closed.

Approved policy contents are immutable. Durable evaluations/audit are
append-only. The canonical checkout selector requires active rollout, exact
revision/digest, passed evaluation and every existing tenant, consent, price,
budget, quantity and locked-inventory rule. Online fulfillment, recovery offers
and manual completion retain their separate existing rules. Local SQL install
ordering and hosted port parity must be tested so neither bypasses selection.
Relationship evidence must not advertise staged/paused policies as active.

This deliberately changes approve-and-enable semantics, with updated UI wording
and verifiers. It adds no customer cohorts, arbitrary policy editor, new payment
authority, model training or live provider action. It is not the complete Phase 4
exit: consented replay datasets and staged customer cohorts remain follow-ups.
