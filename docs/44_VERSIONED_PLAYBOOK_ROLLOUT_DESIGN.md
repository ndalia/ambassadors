# Versioned playbook rollout design

> **Status: first local Phase 4 slice implemented and verified through built
> HTTP and browser checks; hosted verification remains pending.** This document describes the source-backed first slice;
> it is not evidence of a live or hosted rollout.

## Decision summary

The existing `public.playbooks.revision` remains the version identity. We do
not add a second `playbook_versions` table and we do not add fields to the
frozen `Playbook` DTO. A rollout is a separate, auditable state for an existing
approved playbook revision. Evaluation records bind the rollout to the exact
policy digest that was tested.

The implemented first slice is organization-wide staged/active/paused/rollback behavior
for the existing `TRANSFER_FROM_STORE_UNDER_LIMIT` policy only. It has no
customer cohort selector. A paused rollout fails closed to the existing human
case path; it must never silently fall back to an older version. Rollback is an
explicit manager action naming a previously evaluated revision.

The implementation is additive:

- `Playbook` in `src/contracts/index.ts` remains unchanged.
- `src/contracts/playbook-rollout.ts` adds version detail, evaluation, rollout,
  audit, rollback-target page, and manager-action receipt types. Existing
  list/review DTOs keep their current wire shape.
- Current consent, server-side price, budget, catalog, and inventory checks
  remain mandatory for every order. A rollout can select a candidate policy;
  it cannot grant purchase authority.
- The managed migration, local installer override, staff read routes, manager
  action route, and read-only/operator-plus-manager detail UI are source-backed.
  Built HTTP rehearsal, browser/UI verification, and hosted compatibility are
  still pending and are not claimed here.

## Current call graph and the local override hazard

The current execution path is narrower than the UI wording suggests:

```text
customer route / portal / MCP
        |
        +--> src/server/tools/commerce.ts
        |       customer --------------------> ambassadors_order
        |       personal agent --------------> ambassadors_agent_order
        |       delegated personal agent ---> ambassadors_delegated_agent_order
        |                                               |
        |                                               v
        +--------------------------------------- ambassadors_order
                                                        |
                         server price + consent + budget |
                                                        v
                         online stock available? ------ yes -> online receipt
                                                        |
                                                        no
                                                        v
                         active store policy candidate + SF-STORE row lock
                                  |                         |
                                  | policy/stock valid       | otherwise
                                  v                         v
                          store receipt/event          human case/order
```

Evidence for the current graph:

- `src/server/tools/commerce.ts` calls
  `ambassadors_order`, `ambassadors_agent_order`, or
  `ambassadors_delegated_agent_order`; the delegated function calls the agent
  function, and the agent function calls the canonical order function
  (`supabase/migrations/20261026190034_agent_protocol_telemetry.sql` and
  `20261026205347_hosted_agent_delegations.sql`). None accepts a caller-supplied
  playbook id or revision.
- The baseline runtime definition of `ambassadors_order` remains in
  `supabase/migrations/20261101212418_invited_pilot_runtime.sql:2084`.
  The Phase 4 managed override is
  `supabase/migrations/20261104105554_playbook_rollouts.sql`; it requires an
  active rollout, matching passed evaluation, and the recomputed digest before
  locking `SF-STORE`. The online path and recovery-offer path remain separate.
  Applying that managed migration to a hosted database has not been verified.
- The local demo installs `scripts/local-playbook-rollout.sql` after
  `composeLocalCheckoutInstall` in `scripts/start-local-demo.mjs`. That final
  loopback-only override replaces the checkout selector and updates the local
  relationship evidence readers. The source-parity audit can compare the
  override with the managed migration, but a hosted parity result is still
  pending.
- `ambassadors_resolve` still creates a new `playbooks.revision` and disabled
  proposed row. The Phase 4 approval trigger now persists the six-vector
  evaluation, creates a staged rollout, and restores `enabled=false`; explicit
  manager activation is separate.
- The Phase 4 migration and local override make relationship
  objective/knowledge readers require an active rollout, passed evaluation,
  and matching digest before reporting an approved procedure. Staged and
  paused rows remain historical evidence, not active procedures.
- No worker was changed to choose or enable a playbook directly. The canonical
  order function remains the execution boundary; worker/recovery code must not
  grow a second selector.

Manual pending-order completion is also separate. It must continue to perform
fresh consent, current price, budget, and stock checks and must not reuse a
rollout merely because a prior order was created while a policy was active.

## Durable model

### Existing playbook row is the immutable version

`public.playbooks.revision`, together with the existing unique key
`(org_id, code, revision)`, is the version identity. A new policy is a new row
created by the existing proposal flow. There is no duplicate version table.

The Phase 4 managed migration and local override install an immutability
trigger before exposing the staged approval path:

- Once `status='approved'`, reject direct changes to `status`, `code`, `revision`,
  `source_case_id`, `conditions`, `action_spec`, and
  `requires_customer_consent`, including approval metadata. A new policy
  requires a new proposed row and a new revision.
- Status/approval metadata transitions go through the governed approval
  function. Rollout actions change rollout rows, not policy contents.
- During compatibility migration, `enabled` may remain a derived compatibility
  gate used by existing fixtures and frozen readers, but it is not the
  authority for selection. The selector requires the rollout state as well.
  Activation sets it true and pause/rollback-out sets it false in the same
  transaction; direct toggles must not activate a row by themselves.
- Tests that mutate approved JSON must assert the immutable failure or create a
  new proposal row.

### Evaluation records

Implemented table: `public.playbook_evaluations`. This is an append-only record of
the bounded policy vectors used for a particular revision and policy digest.
The implemented table contains:

```text
id uuid primary key
org_id text not null
playbook_id uuid not null
playbook_revision integer not null
policy_digest text not null                 -- sha256, canonical JSON
vector_set text not null                    -- store-transfer-v1
status text check (status in ('passed','failed'))
vectors jsonb not null                      -- exactly six bounded results
evaluated_by text not null
created_at timestamptz not null
unique (playbook_id, policy_digest, vector_set)
```

The digest is computed from canonical, server-read policy fields:
`code`, `conditions`, `action_spec`, `requires_customer_consent`, and
`revision`, in a fixed key order. Do not include customer names, consent
tokens, free-form operator notes, or private case evidence. Activation must
recompute and compare the digest; a digest mismatch fails closed even if an
immutability guard was bypassed.

The first vector set is the existing narrow policy proof, persisted as bounded
names and booleans rather than raw request data:

| Vector | Expected result |
| --- | --- |
| `northline/SF-STORE/10000/stock=1/consent=true` | allowed |
| amount `10001` | denied |
| store stock `0` | denied |
| consent `false` | denied |
| store `OTHER-STORE` | denied |
| organization `other-org` | denied |

The policy predicate is useful evidence, not an authorization grant. Every
real order still resolves the product price and customer consent on the
server, checks the current budget, locks the selected inventory row, verifies
current stock, and rechecks consent after waiting for the lock. A stale
evaluation cannot authorize a different customer, product, price, quantity,
store, or organization.

Evaluation rows are append-only. The database trigger rejects updates/deletes;
an evaluation id and digest are carried into rollout and reuse events. If a
new vector set is needed, it creates a new evaluation row and does not rewrite
the old proof. The UI may map the six known names to readable labels, but the
stored evidence remains the bounded names and booleans above.

### Rollout state and audit

Implemented table: `public.playbook_rollouts`. It references the existing
playbook row and a passed evaluation, rather than copying policy JSON:

```text
id uuid primary key
org_id text not null
playbook_id uuid not null
playbook_revision integer not null
scope_kind text not null check (scope_kind = 'organization')
playbook_code text not null
version integer not null
state text not null check (state in ('staged','active','paused','rolled_back'))
evaluation_id uuid not null
policy_digest text not null
updated_at/updated_by not null
staged_at/activated_at/paused_at/rolled_back_at timestamptz
```

The first slice has exactly one organization scope. A partial unique index
must permit at most one `active` rollout per `(org_id, playbook code)` while
allowing historical staged, paused, and rolled-back rows. The rollout stores
the digest/evaluation identity so the selector never needs to infer proof from
mutable metadata.

Implemented table: `public.playbook_rollout_audit`. It is append-only and records
one row per state transition, with `action`, `actor`, `rollout_id`, playbook
id/revision, evaluation id/digest, resulting state, and the idempotency key.
Keep event data to identifiers, digests, and bounded state. Never put consent
tokens, customer contact data, raw
operator notes, or policy JSON in the audit row/event.

All rollout writes are service-role-only through governed functions. A
manager-scoped action locks the playbook and its rollout (or takes a stable
org/code advisory lock), validates the expected revision/digest, and performs
the state change and audit insert in one transaction. Replayed idempotency
keys return the original result. A stale expected revision returns a conflict;
it must not silently move a different revision. Database constraints remain
the final protection against two active rows.

## Lifecycle semantics

The transition rules below are implemented for the first slice:

| Action | Required current state | Result | Automatic selection |
| --- | --- | --- | --- |
| approve | proposed playbook, passed evaluation | playbook approved; rollout staged; compatibility `enabled` remains false | no |
| activate | staged (or explicitly re-activate paused), exact passed evaluation/digest, expected revision | one active rollout; compatibility `enabled=true` if retained | yes |
| pause | active, matching expected revision | paused; compatibility `enabled=false` if retained | no |
| rollback | active or paused current rollout plus explicitly named previously passed target revision | current rollout rolled back; target becomes active atomically | target only |
| reject | proposed | rejected; no rollout | no |

Approval is still a manager decision with proposer/approver separation. The
approval trigger persists the vector result and creates the staged rollout, but
approval alone does not start automatic fulfillment. The frozen approval DTO
remains wire-compatible; the rollout detail/action contract carries the new
state.

`paused` means no automatic store fulfillment for that revision. **There is no
implicit fallback from paused to the previous active revision.** If no rollout
is active, the canonical order function creates the existing
`STORE_FULFILLMENT_RULE_MISSING`/approval human case (subject to the existing
retry behavior), without decrementing stock or creating a completion receipt.
An operator may explicitly activate a chosen staged/paused revision, or use
rollback to name the target. A pause does not rewrite already-created receipts
or cancel an in-flight transaction that already holds the inventory lock.

Rollback is not “pick the newest enabled row.” It names a target revision,
requires that target's passed evaluation and matching digest still exist, and
changes both rollout state and compatibility `enabled` flags atomically. If the
target is not valid, the entire transaction fails and the current state is
unchanged. Rollback does not re-run purchase authority; every subsequent order
repeats live consent, price, budget, and stock checks.

## Selection and transport invariants

The final Phase 4 `ambassadors_order` implementation embeds one server-only
selection join after its existing server-side product/consent/budget checks and
before the store completion decision. It receives only values computed inside
the function (org, product, quantity, total, consent result, store) and:

1. joins `playbooks` to an `active` organization rollout and a passed
   evaluation;
2. requires matching org/code/revision and a recomputed policy digest;
3. applies the existing narrow policy bounds;
4. orders deterministically by revision descending then id; and
5. returns at most one candidate without accepting a playbook/version from
   HTTP, MCP, A2A, or agent payloads.

The selector is not allowed to bypass the `SF-STORE` row lock. The canonical
function locks inventory and checks `v_store_qty >= v_qty`, rechecks consent,
and only then decrements stock and creates the existing simulated receipt. A
candidate that fails any live check produces the existing human case path.
The recovery-offer path remains offer-bound and online-stock-bound; it is not a
second rollout selector.

All governed transports converge on this boundary:

- customer API/portal and MCP use the customer branch;
- the local personal-agent branch uses `ambassadors_agent_order`;
- hosted delegated agents use `ambassadors_delegated_agent_order`, which
  validates the active delegation before forwarding;
- any future A2A purchase capability must forward to the same canonical
  function, never implement its own playbook lookup.

`playbook_reused` adds only redacted identifiers (`playbookId`,
`revision`, `rolloutId`, `evaluationId`, and digest) while preserving the
existing event/receipt contract. It must not expose private evaluation vectors
or customer consent details.

## Customer cohorts are not implemented

The implemented slice is organization-wide and has no customer cohort
selector. Do not interpret a UI percentage or an unpersisted random choice as a
rollout.

If a later slice introduces cohorts, it must add an explicit additive selector
contract and durable, auditable inputs: a validated scope/cohort selector,
stable customer identity hashing with a rollout-specific salt, and a bounded
assignment rule evaluated inside the canonical function. The assignment must
be deterministic across customer, worker, hosted, MCP, and delegated calls;
must never accept a caller-supplied customer override; and must be covered by
activation/pause/rollback CAS semantics. A paused cohort has the same
fail-closed behavior as a paused organization rollout.

## Implemented migration and source-install order

The source slice is installed by the managed migration
`supabase/migrations/20261104105554_playbook_rollouts.sql`. It creates the
evaluation, rollout, and audit tables; append-only and approved-policy
immutability triggers; the six-vector evaluation and digest functions; the
staged-approval trigger; the service-role rollout RPC; the final checkout
selector; and bounded detail/rollback-target RPCs. The selector requires an
active rollout, passed evaluation, matching revision/code, and recomputed
policy digest before store fulfillment.

The local demo cannot assume managed migrations are the final definition. After
`composeLocalCheckoutInstall`, `scripts/start-local-demo.mjs` installs the
loopback-only `scripts/local-playbook-rollout.sql` as the final checkout and
relationship-reader override. `scripts/hosted-compatibility-source-audit.mjs`
contains the source comparison, but running the built/hosted parity check is
still pending. No hosted deployment claim follows from the local override.

Relationship objective and knowledge readers in both overrides join active
rollout state, passed evaluation, and the matching digest when presenting a
procedure as available. Staged and paused rows remain historical evidence.
`enabled=true` without an active rollout is not sufficient for execution.

## Verification strategy

### Source slice and pending proof

The migration, local override, route handlers, and UI are source-backed, but
the built HTTP rehearsal, browser/UI verification, hosted compatibility, and
governed-transport proof remain pending. This document makes no live, hosted,
or cohort-support claim. The remaining disposable-Postgres/HTTP gate must use
an exact random database with no hosted URL or provider credentials and cover
both direct state transitions and the canonical order function:

1. Resolve a case and assert the next revision is proposed/disabled with no
   rollout.
2. Approve it and assert a passed bounded evaluation plus staged rollout; a
   purchase still creates the existing human case rather than a receipt.
3. Activate with the exact revision, evaluation, digest, and expected revision;
   assert stale concurrent activation receives a conflict.
4. With fresh customer consent, current server price, sufficient budget, and
   one unit of `SF-STORE` stock, exercise customer, local personal-agent,
   delegated-agent, portal, and MCP calls. Assert one receipt, one stock
   decrement, and a redacted reuse event containing the revision/evaluation
   identity.
5. Exercise missing/expired/revoked consent, over-budget/current-price
   mismatch, zero/insufficient stock, wrong organization/store, and a caller
   payload containing a fake playbook id/revision. Assert no bypass, no
   completion receipt, and no oversell.
6. Pause and repeat the store attempt. Assert no previous revision is selected,
   no stock is decremented, and the existing human case/error is returned.
7. Explicitly roll back to a previously passed target, then assert only the
   named target is active and its revision appears in the reuse event.
8. Attempt a direct approved `conditions`/`action_spec` mutation and a digest
   mismatch activation. Both must fail without changing rollout state.
9. Assert evaluation and rollout audit rows cannot be updated or deleted;
   anonymous/authenticated callers cannot invoke service-role transition
   functions; foreign-org rows are invisible and cannot be selected.
10. Run the local/hosted source-parity audit and relationship-reader checks so
    staged/paused policy rows are not reported as active procedures.

The gate must include query-plan/bound checks for the selector: indexable
org/code/state joins, no unbounded policy/evaluation scan, one candidate at
most, and no second per-customer lookup. A skipped SQL gate is not evidence of
rollout safety.

### Implemented additive API and UI slice

The additive contract and source-backed routes are:

- staff reads: `GET /api/v1/playbooks/:id/version/page?limit=20&cursor=...`
  and `GET /api/v1/playbooks/:id/rollback-targets/page?limit=20&cursor=...`;
- manager mutation: `POST /api/v1/playbooks/:id/rollout` for explicit activate,
  pause, or rollback actions.

The route/server implementation validates bounded, scoped pages and redacted
projections. Manager actions require the exact actor assertion, rollout version,
policy digest, and idempotency key; rollback additionally requires a server-
listed older previously active target. Operators can read the detail but cannot
mutate it. `src/app/(workspace)/workflows/playbooks/[id]/page.tsx` and
`src/components/PlaybookRolloutDetail.tsx` expose the persisted revision,
evaluation vectors, current active revision, audit pages, and explicit manager
controls without optimistic authority. `PlaybookReviewCard` explains that
approval stages a rule and activation is separate.

Built HTTP rehearsal, browser/UI verification, and the final hosted proof are
still pending; source tests alone do not establish hosted parity.

## Follow-ups deliberately outside this slice

- deterministic customer-cohort selection and canary percentage contracts;
- analytics attribution for staged/active/paused/rolled-back revisions;
- broader playbook codes beyond the narrow store-transfer policy;
- unknown-provider or live delivery reconciliation (this remains simulated
  commerce only);
- built HTTP, browser/UI, hosted source-parity, and governed-transport
  verification for this source slice.
