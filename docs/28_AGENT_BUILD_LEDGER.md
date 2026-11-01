# Long-horizon agent build ledger

This ledger tracks the full continuing build requested on November 1, 2026.
An increment is complete only when its product behavior and persistence have
been verified and its exact-head checks have passed before merge. Local and
hosted evidence are recorded separately.

| Requirement | Acceptance evidence | Current state |
| --- | --- | --- |
| Persistent customer relationship objective | Saved goal, finite budgets, due wake, wait/pause/stop, real restart preserving the exact objective | C48 merged in PR #97; local production observer active |
| Bounded model planning | Model selects a permitted next action; source/policy check controls application; durable count/generation reservations, uncertainty and replanning | C49 merged in PR #98; local provider check and exact-head Linux CI passed |
| Customer brain | Sourced preferences, purchase/support episodes, feedback and corrections, permission-aware retrieval, explicit expiry/supersession | C50 implemented and locally verified; release checks pending |
| Business brain | Approved knowledge revisions, catalog/policy/procedure sources, task-relevant retrieval with citations | C50 reviewed revisions and exact planner retrieval verified locally; release checks pending |
| Governed execution | Typed capability, explicit authority, persisted intent and receipt; no model-derived privilege | Existing commerce/recovery controls; relationship-plan handoff pending |
| Outcome-driven replanning | Actual resolution/redemption updates the next decision without repeating the completed work | Source observation exists; full plan-to-execution-to-outcome rehearsal pending |
| Evaluation loop | Deterministic act/wait/stop cases, adversarial model results, real isolated SQL/restart/concurrency tests, visible operational status | C48/C49/C50 observer, planner and brain cases verified; execution journey pending |
| Hosted readiness | Source-based compatibility matrix, required migrations/auth/worker changes and deployment gates; actual hosted proof only if exercised | C49 source assessment complete in docs/31_HOSTED_READINESS.md; hosted runtime unverified |

## Verified foundation

C48: PR #97 (`ff8c133`) adds the persistent care observer. The full local suite
passed 2,236 tests with 110 environment skips; typecheck, production build and
Linux CI passed. Two fresh disposable database trials passed 26 cases each.
The production UI started Maya's goal; the worker evaluated it without an
explicit check and preserved its exact checkpoint across an app/worker restart.
A later natural fifteen-minute wake advanced the evaluation count from one to
two, retaining the waiting state and saving another future wake. No model or
provider was invoked. Retained commerce fingerprints matched the baseline.
See `docs/27_RELATIONSHIP_AGENTS.md` and ignored local proof in
`output/relationship-agent/`.

## Remaining implementation sequence

1. C49 released in PR #98 (`c25025f`). Choosing the second of two valid sources was
   verified to apply that exact choice. Invalid/unknown/stale outputs cannot grant
   authority or cause an automatic replacement call. Known and unresolved provider
   usage remains durably accounted for within the fixed objective budget.
2. Complete the C50 release. Reviewed revisions, permission-aware customer
   episodes and bounded retrieval are implemented and locally verified, including
   the actual planner payload and real publication/expiry races. Preserve the
   private-memory boundary and exact source/usage evidence during release.
3. Connect approved plan capabilities to canonical internal business actions.
   Represent authority as persisted, bounded Manager approval; keep offer
   approval and customer purchase consent separate. Track execution receipts and
   source outcomes so later planning closes or revises the work.
4. Rehearse the full multi-wake journey twice with controlled source-clock
   changes in disposable persistence. Preserve the working sample workspace and
   exercise real UI actions separately. Never equate simulated source ages with
   weeks of real operation.
5. Finish a concrete hosted-readiness assessment: identify every local-only
   gate, schema and authentication dependency, worker supervision requirement,
   tenant boundary, credential requirement and deployment test. Implement safe
   compatibility fixes within scope; report any unexercised hosted gates plainly.

## Invariants throughout

- Existing scenarios and retained orders/approvals are preserved.
- Customer sends and real payments stay off unless separately authorized.
- Generated/inferred content does not become a customer-confirmed fact or an
  approved business policy by itself.
- Model selection, deterministic eligibility, human approval and actual
  execution receipts remain distinguishable.
- Unknown outcomes preserve the original intent and reservation rather than
  receiving an automatic replacement call.
- Each release records tests, actual persistence/provider evidence, limitations
  and its merge commit; passing mocks alone do not establish provider operation.
