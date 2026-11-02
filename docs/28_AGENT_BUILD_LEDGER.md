# Long-horizon agent build ledger

This ledger tracks the full continuing build requested on November 1, 2026.
An increment is complete only when its product behavior and persistence have
been verified and its exact-head checks have passed before merge. Local and
hosted evidence are recorded separately.

| Requirement | Acceptance evidence | Current state |
| --- | --- | --- |
| Persistent customer relationship objective | Saved goal, finite budgets, due wake, wait/pause/stop, real restart preserving the exact objective | C48 merged in PR #97; local production observer active |
| Bounded model planning | Model selects a permitted next action; source/policy check controls application; durable count/generation reservations, uncertainty and replanning | C49 merged in PR #98; local provider check and exact-head Linux CI passed |
| Customer brain | Sourced preferences, purchase/support episodes, feedback and corrections, permission-aware retrieval, explicit expiry/supersession | C50 merged in PR #99; local UI/SQL proof and exact-head Linux CI passed |
| Business brain | Approved knowledge revisions, catalog/policy/procedure sources, task-relevant retrieval with citations | C50 merged in PR #99 with reviewed revisions and exact planner retrieval |
| Governed execution | Typed capability, explicit authority, persisted intent and receipt; no model-derived privilege | C51 one-shot grants, canonical draft receipts and Manager/customer handoff verified locally |
| Outcome-driven replanning | Actual resolution/redemption updates the next decision without repeating the completed work | C51 two clean worker journeys plus a real built-app purchase and natural follow-up wake |
| Evaluation loop | Deterministic act/wait/stop cases, adversarial model results, real isolated SQL/restart/concurrency tests, visible operational status | C48–C51 verified locally; final execution suite 2,429 tests and 2×40 SQL/worker cases |
| Hosted readiness | Source-based compatibility matrix, required migrations/auth/worker changes and deployment gates; actual hosted proof only if exercised | C52 invited workspace deployed; real Auth, Chrome commerce/approval/reuse journey and natural Supabase Cron wakes verified; details in docs/33_HOSTED_MVP.md |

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

## Release evidence and rollout boundaries

1. C49 released in PR #98 (`c25025f`). Choosing the second of two valid sources was
   verified to apply that exact choice. Invalid/unknown/stale outputs cannot grant
   authority or cause an automatic replacement call. Known and unresolved provider
   usage remains durably accounted for within the fixed objective budget.
2. C50 released in PR #99 (`fc9c9dc`). Reviewed revisions, permission-aware
   customer episodes and bounded retrieval are verified, including actual planner
   payloads and real publication/expiry races. The full local suite passed 2,377
   tests with 113 skips; production UI, build, typecheck and Linux CI passed.
3. C51 connects Manager-authorized care proposals to one canonical recovery
   draft, then observes its actual linked offer and purchase receipts. Two clean
   40-case worker trials include the model-plan handoff and authorization races.
   A separate real Next/PostgREST browser journey completed a purchase and its
   next natural fifteen-minute wake without duplicate work. See
   `docs/32_GOVERNED_RECOVERY.md`; release CI/merge evidence belongs to the PR.
4. The retained local product keeps Maya's original objective/deadline, reviewed
   memory, all five orders/receipts and all commerce fingerprints. Sends/payments
   remain disabled. Simulated purchase ages in tests are not weeks of real-world
   operation; the actual natural wakes and restarts are identified separately.
5. C52 implements the separate invited-hosted release identified by the historical
   assessment in `docs/31_HOSTED_READINESS.md`. Managed compatibility migrations,
   customer-owned Auth sessions, fourteen explicitly bound fictional accounts,
   the public storefront/workspace and independent private Supabase Cron jobs
   are deployed. A real Chrome journey completed three new simulated orders,
   separate Manager approval, one automatic procedure reuse and fixed-price
   recovery, with saved receipts. Natural observer wakes were verified separately
   from browser polling. See `docs/33_HOSTED_MVP.md` for exact evidence and the
   uncompleted standalone HTTP story-script limitation. Hosted model generation,
   customer sends, live imports and external-agent execution remain disabled.
6. C53 verifies governed recovery on the actual hosted runtime: a natural observer
   wake created Maya's source-linked suggestion; a Manager authorized one draft;
   the independent execution job saved a `brand_agent` receipt; the next observer
   wake waited on the linked offer without another draft. Separate Manager offer
   approval and customer consent then produced a persisted $28.80 simulated
   purchase. See `docs/33_HOSTED_MVP.md` for IDs, timing and verification limits.
   Follow-up fixes clarify session checking and fresh-request saving, omit absent
   optional personal-agent metadata, and preserve each sanitized smoke report.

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
