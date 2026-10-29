# Draft ADR: existing-grant binding for hosted A2A operations

Status: **HISTORICAL PROPOSAL — retained for review; not an implementation or rollout approval**.
Historical baseline: `be30ed24b204bf55e7a95819393891077b04fb62`.
This draft records planning against that baseline. Code, test, and rollout
statements below require fresh verification before being used as current status.
This file is separate from the committed snapshots of PRs #25–#28.
No production source, migration, database, credential, scheduler, or public
contract is changed by this document.

## Decision and smallest integration

Bind each **new hosted message operation** to the existing delegation ID
resolved from its bearer. Keep the Task owned by its existing organization and
customer. Enforce the binding on replay, reclaim, and checkpoint commit.

The first implementation remains request-driven. It closes the gap between
HTTP authentication and durable execution; it does not enable a worker,
scheduler, production lease renewal, or automatic continuation. The test-only
coordinator and its fake-clock SQL must not be promoted into production.

The grant ID is a non-authorizing historical reference, not a credential.
A worker could later resolve the operation's recorded grant from the database,
but possession of an ID alone never permits selecting arbitrary work or acting
as a customer. Background invocation remains a separate authorization decision.

## Current evidence

| Location | Current behavior / gap |
| --- | --- |
| [external-agent.ts:15](/Users/neha/ambassadors/src/server/policies/external-agent.ts:15) and [route.ts:106](/Users/neha/ambassadors/src/app/api/a2a/route.ts:106) | Hosted requests resolve a bearer digest to an active persisted grant and put the server principal, including `delegationId`, in the SDK context. Local mode has no persisted delegation ID. |
| [checkpoint-service.ts:61](/Users/neha/ambassadors/src/server/protocols/a2a/checkpoint-service.ts:61) and [task-store.ts:77](/Users/neha/ambassadors/src/server/protocols/a2a/task-store.ts:77) | Claim, advance, cancel, load and list omit the delegation ID when calling SQL. |
| [checkpoint migration:198](/Users/neha/ambassadors/supabase/migrations/20261027014839_durable_a2a_checkpoints.sql:198) | The message journal holds owner scope, message digest, fingerprint, task association and version, but no grant provenance. The active task lease already identifies its message digest. |
| [existing grant resolver:100](/Users/neha/ambassadors/supabase/migrations/20261026205347_hosted_agent_delegations.sql:100) | Validity requires an enabled issuer customer binding, matching tenant/customer, base consent, no revocation and an unexpired grant. It does not require the issuer's browser session to remain logged in. |
| [delegated-order guard:121](/Users/neha/ambassadors/supabase/migrations/20261026205347_hosted_agent_delegations.sql:121) | Existing precedent for a by-ID grant check, row locks and an expiry check after a blocking operation. No purchase code is changed by this proposal. |
| [cancel preflight:447](/Users/neha/ambassadors/src/server/protocols/a2a/checkpoint-request-handler.ts:447) and [task-load filter:953](/Users/neha/ambassadors/supabase/migrations/20261027014839_durable_a2a_checkpoints.sql:953) | Cancellation first loads through recommendation/profile eligibility; changed budget/styles can hide an owner-cancelable task. |
| [frozen replay rule:475](/Users/neha/ambassadors/docs/03_API_CONTRACTS.md:475) | Uncommitted recovery requires an explicit same-ID/same-fingerprint retry. There is no scheduler. This ADR adds an authorization condition, not a fingerprint field. |

## Resolved compatibility semantics

### Owner-authorized reads are not operation execution

Every hosted request must still present a currently valid existing bearer.
An active grant for customer B cannot access customer A's data, regardless of
task/message IDs. The proposed SQL read wrappers recheck that live caller grant.

For the same customer, `GetTask` and `ListTasks` retain their existing ownership
and profile-filtering rules, including legacy snapshots. They do not require
the grant that created every historical operation. They never acquire a lease,
bind a legacy message, or make a task executable. An owner-readable snapshot is
not evidence of authority to replay/reclaim its originating operation.

### Legacy unbound work

- Existing journal rows remain `delegation_id = NULL`; no inference from the
  customer, current grants, token digests, timestamps, or telemetry is permitted.
- Hosted `SendMessage` with an old unbound message ID is denied, including a
  committed replay. It must not return a replay/busy result or acquire a lease.
  A currently valid owner grant may instead use `GetTask`/`ListTasks` as above.
- An unbound queued/running operation cannot be adopted by a new grant. Start
  a new task rather than transfer unfinished synchronous work.
- A customer-owned checkpointed Task already paused at `INPUT_REQUIRED` may
  accept a **new explicit continuation message** under an active same-customer
  grant, with the negotiated extension, task/context IDs and current version.
  Revalidate the submitted profile constraints. Insert a new bound journal row;
  do not modify or backfill its old row.
- Local demo mode retains its existing environment-token compatibility path.
  Null-bound local work is never eligible for hosted/background execution.
  Hosted mode with a missing ID fails closed; absence is not a local-mode switch.

### Immutable messages and explicit continuation

A new hosted journal row receives the server-resolved grant UUID in the same
transaction that accepts its canonical claim. The UUID is immutable, including
`NULL -> UUID`: only INSERT establishes authority provenance.

Same message ID plus same request fingerprint requires that exact, still-valid
grant for replay, busy observation through `SendMessage`, reclaim and advance.
A different same-customer grant cannot take over that message. Grant mismatch
is authorization denial, not an idempotency collision.

A new explicit continuation message may use a different **already-active**
same-customer grant only at the supported checkpoint pause. It has its own
immutable binding. It does not renew the old grant or inherit purchase scope.
Terminal tasks never reopen. Uncommitted work still uses its original message
ID/fingerprint; a new ID is not a shortcut around an expired/revoked authority.

Keep canonical fingerprint inputs and hashing unchanged. Compare delegation
binding separately, before returning replay or taking a lease. Do not accept
`delegationId`, issuer identity, auth mode, worker identity or new authority
fields from request bodies/metadata.

### Cancellation, stale tasks and consent

`CancelTask` is owner control, not execution of the originating message.
Any current valid same-customer grant may cancel an owner task, including a
legacy or budget/style-stale task. Require owner/tenant, live caller grant and
base profile consent, but not old recommendation-input eligibility or purchase
scope. A grant for another customer remains denied.

Replace the profile-filtered `inner.getTask()` cancellation preflight with the
guarded owner/status cancel transaction. Return only a minimized canceled Task.
Repeated cancellation is idempotent; completed/failed/rejected tasks retain the
existing not-cancelable response. Keep version/fence behavior unchanged.

Base profile-consent withdrawal retains the existing A2A scrub/fence trigger.
It is distinct from memory-retention consent and external grant revocation.
No private customer-agent memory becomes accessible through this integration.

### Revocation, deletion and retained audit

Revocation blocks the grant's new requests, replay, reclaim, pre-step checks and
commit. Do not delete the task/journal/audit, scrub independent first-party
memory, or label an interrupted task completed/failed merely because authority
ended. Existing minimized task data remains subject to owner-read/profile
filters and the separate base-consent scrub policy.

The minimum slice uses **live validation**, not a new revocation trigger that
rewrites task status or leases. An in-flight computation may finish locally,
but cannot publish proposals or persist a checkpoint after the authority check
fails. No completion telemetry is committed on that denial. An inert lease may
expire naturally; its inactive grant cannot reclaim it. An authorized owner can
cancel, or start a new task. Do not add reverse-locking retirement callbacks.

Grant deletion, including the existing issuer-deletion cascade, has the same
execution-denial effect because by-ID lookup no longer finds the grant. Retain
the journal UUID as an immutable, non-secret tombstone. Therefore the proposed
UUID column deliberately has **no cascading foreign key** to `agent_delegations`.
Creation-time validation under locks establishes the reference; deletion cannot
erase replay/audit or block the existing deletion cascade. This does not change
separate customer/account erasure policies. Missing/deleted grants never become
valid merely because their historical UUID remains.

### Expiry, queued work, leases and commits

Use database `clock_timestamp()`, never a caller timestamp or fixture clock.
Expiry denies selection/claim, replay, pre-step execution and commit. A lease
does not extend a grant, and a grant does not renew a lease. Expired leases may
be reclaimed only by the original active bound grant and explicit retry.

Recheck expiry after lock waits and immediately before the final durable
transition/telemetry. Cap a hosted claim's lease expiry at the grant expiry.
No production renewal RPC is added. A granted transaction that wins the shared
authority locks may commit before a concurrent revocation; if revocation wins
first, the operation must deny. Tests must prove this serialization rather than
promise retroactive cancellation of an already committed result.

## Proposed production/source changes — not performed

| File | Exact intended change |
| --- | --- |
| `src/server/policies/external-agent.ts` | Keep bearer resolution. Add/validate a private hosted-versus-local authority distinction so a hosted missing ID cannot select legacy RPCs. No new token issuer or session refresh. |
| `src/server/protocols/a2a/checkpoint-service.ts` | Select new guarded hosted RPCs for claim/advance/cancel and a nonmutating pre-step authority check; pass only the trusted ID. Local mode retains existing regression calls. |
| `src/server/protocols/a2a/task-store.ts` | Carry the current verified grant into hosted load/list wrappers; retain customer ownership and current profile filters. No journal binding is required for an owner read. |
| `src/server/protocols/a2a/checkpoint-request-handler.ts` | Route sync/SSE replay and cancellation through guarded operations. Remove the stale-task cancel preflight. Do not let hosted authority denial fall through to an unguarded inner send or synthetic failed Task. |
| `src/server/protocols/a2a/recommendation-executor.ts` | Check bound authority before first event/work, before each step and after expensive reads. Publish proposal artifacts only from an authorized committed result. Authority denial must bypass the catch-and-terminalize fallback. |
| `supabase/migrations/<CLI-generated>_a2a_existing_grant_binding.sql` | Add one nullable UUID, an immutability guard, service-only grant validator and guarded RPC variants. Adjust internal locking/claim plumbing only as required; do not overwrite old migrations. File to be generated only after implementation authorization. |
| `tests/server/a2a.test.ts`, `tests/server/hosted-agent.test.ts`, `tests/server/a2a-task-store-persistence.test.ts` | Preserve wire/local compatibility and update trusted-ID plumbing expectations. |
| `tests/server/a2a-existing-grant-authority.test.ts`, `tests/server/a2a-existing-grant-persistence.test.ts` | Proposed new unit and isolated SQL matrices below. Add a guarded HTTP verifier only if an already-valid credential is available. |

The existing `src/app/api/a2a/route.ts` already supplies the verified principal;
no request field, endpoint, Agent Card capability, shared DTO or UI change is
needed. `src/contracts/**`, frozen `docs/03_API_CONTRACTS.md`, package/config,
MCP permissions and PRs #25–#28 remain untouched by this draft. The integrator
owns any approved ADR addendum to the frozen contract.

## Minimal data model and guarded RPC design

Proposed DDL shape, **not an executable/applied migration**:

```sql
-- PROPOSAL ONLY
ALTER TABLE public.a2a_task_messages ADD COLUMN delegation_id uuid NULL;
-- Deliberately no FK/cascade: retain immutable provenance on grant deletion.
-- A trigger rejects any change to an existing row's delegation_id.
```

No bearer, token hash, issuer session, permission copy, due queue or renewal
table is added. Existing rows stay null. No speculative index is needed for
operation-ref lookup through the existing journal key and grant primary key.

Proposed service-only functions are `ambassadors_assert_a2a_delegation`,
`ambassadors_a2a_claim_with_delegation`,
`ambassadors_a2a_advance_with_delegation`,
`ambassadors_a2a_cancel_with_delegation`,
`ambassadors_a2a_load_with_delegation`, and
`ambassadors_a2a_list_with_delegation`. Names/signatures are internal proposals;
no user-facing capability is registered. Revoke PUBLIC/anon/authenticated
execution explicitly; grant only the existing server service role. Use
security-invoker code and existing RLS/owner checks, not SECURITY DEFINER.

The live predicate is the existing grant resolver's predicate by UUID: matching
Northline customer, enabled issuer `auth_bindings` row with customer role,
current base consent, `revoked_at IS NULL`, and expiry after database time.
Do not require a live browser session, refresh credentials, extend TTL, change
`allow_purchases`, or treat purchase permission as necessary for recommendations.

A future worker resolver takes an operation reference and loads its recorded
UUID internally. It cannot accept a replacement grant, synthesize a customer
principal, adopt null-bound work, or invoke execution merely because an ID
exists. Its invocation/selection policy remains dormant in this slice.

## Validator and transaction lock order

For the MVP, prefer a transaction advisory lock per trusted `(org, customer)`
for every new guarded hosted A2A RPC. This serializes that customer's short DB
transitions, not the whole HTTP request or catalog computation. It is a deliberate
small-scale tradeoff to avoid introducing mixed message/task lock inversions.

Order: customer advisory lock -> issuer binding `FOR SHARE` -> grant `FOR SHARE`
-> customer/profile `FOR SHARE` -> existing canonical message/task advisory and
row locks -> version/token/fence check -> last expiry/consent check -> commit.
An initial nonlocking grant/journal lookup may identify the issuer/reference,
but is not authorization and must return no protected data; validate again
after acquiring the locks. Never lock task/journal rows before authority rows.

All hosted claim, advance, read/list and cancel paths must use that same outer
ordering. Keep the existing revoker's binding-before-grant order compatible.
Do not hold DB locks across JavaScript/SDK callbacks. Base-consent withdrawal
must be able to win before the next transaction and retain its existing scrub
behavior. Include revoke/delete/cancel/claim/replay lock races in verification.

Do not run an old unguarded hosted process against the migrated database during
cutover. Migration/source rollout and legacy-core access need integrator review;
local compatibility servers must remain on isolated targets. No rollout is
authorized here. This draft does not claim a proven concurrency implementation.

## Failure codes and wire compatibility

| Condition | Required internal result | Public compatibility |
| --- | --- | --- |
| Invalid/missing/revoked/expired bearer at request boundary | `UNAUTHORIZED` | Existing HTTP 401, no task lookup or existence disclosure. |
| Missing hosted ID, null legacy binding, cross-grant same-message attempt, deleted/revoked/expired grant or disabled issuer binding | `UNAUTHORIZED`, fixed generic message | Keep current `protocolize()` mapping to generic `A2AError`: SDK JSON-RPC `-32603`, `ErrorInfo.reason = INTERNAL_ERROR`. No grant/task IDs, raw DB details or reason oracle. |
| Valid current authority, unknown/foreign task | `NOT_FOUND` | Existing `TaskNotFoundError`, `-32001`. |
| Changed fingerprint, stale version/token/fence, conflicting lease | `CONFLICT` | Existing checkpoint conflict `-32010` and documented bounded metadata. |
| Malformed request | `INVALID_INPUT` | Existing `RequestMalformedError`, `-32602`. |
| New message targeting terminal task | terminal refusal | Existing `UnsupportedOperationError`, `-32004`; no reopen/journal mutation. |
| Cancel completed/failed/rejected task | not cancelable | Existing `TaskNotCancelableError`, `-32002`; repeated canceled result remains idempotent. |
| Missing DB/server configuration | `NOT_CONFIGURED` | Existing route-level 503 behavior; never use fixture success. |

The unauthorized mapping is verified in current
[protocolize():185](/Users/neha/ambassadors/src/server/protocols/a2a/checkpoint-request-handler.ts:185)
and the installed SDK. It is intentionally opaque but not an authority-specific
wire code. Introducing such a code/reason, or changing HTTP/SSE error semantics,
requires a separate compatibility decision and integrator ADR note. Do not
silently reclassify grant denial as checkpoint conflict or publish a failed Task.

This proposal changes observable authorization outcomes for cross-grant and
legacy replay. It does not pretend that unchanged wire fields mean unchanged
authorization semantics; those restrictions require explicit ADR approval.

## Deterministic local test matrix — not run for this draft

| Layer | Required proof |
| --- | --- |
| Unit/context | Only the server-resolved ID reaches hosted RPCs; body/metadata IDs cannot override it; hosted missing ID denies; explicit local mode remains compatible. No bearer/token persistence. |
| Unit/executor | Denial before first work/event, between profile and catalog, after catalog and before commit; no fallback execution, terminalization, artifact or success telemetry on authority loss. Authorized sync/SSE ordering remains unchanged. |
| Isolated SQL | Metadata fixtures representing pre-existing active read-only grants, without calling issuance or constructing usable bearers. Check owner/tenant, revoked/expired/deleted grant, disabled issuer binding, base consent and budget/styles. |
| Replay/legacy | Same grant replays idempotently; changed grant cannot replay/reclaim; null legacy replay denies; active-owner get/list stays profile-filtered; new explicit paused-task continuation under another existing grant succeeds; no unfinished sync takeover or terminal reopen. |
| Cancellation | Active same-customer grant cancels stale or legacy owner work without recommendation eligibility. Foreign/revoked caller denies; repeat cancel is stable; cancel-versus-commit invalidates stale fence. |
| Retirement | Grant delete retains journal UUID, fingerprints and audit; no FK cascade or account-deletion blockage. Revocation preserves owner data but prevents execution. Base-consent withdrawal still scrubs/fences as before. |
| Clock/locks | Grant expires while waiting; revoke wins vs commit wins; binding deletion; replay/advance/cancel contention. Use controlled worker/transaction barriers and bounded timeouts, not arbitrary sleeps or fake production-clock writes. |
| Trace | No duplicate checkpoint, exchange or requested/completed event; unchanged public payload/fingerprint; zero orders and purchase receipts; no raw credentials or private input in failures. |
| Local HTTP | Official SDK against isolated Next/PostgREST using only an already-valid existing credential. Verify mid-operation denial and current-task reads after restart. Route-import tests are not live HTTP proof. |

The positive HTTP path is blocked if no valid existing bearer is available.
Do not renew/reissue the expired test credential, sign in to create a replacement,
or run `verify-hosted-agents.mjs` unchanged: that verifier issues a temporary
delegation. No credential read or availability check is performed by this draft.
SQL metadata fixtures prove SQL policy only, not Supabase provider authentication.

After authorized implementation, run focused unit/isolated SQL tests, the full
test command with honest skip counts, typecheck, and an exact-source build away
from running demo build files. Hosted schema history/prerequisites have not been
verified; the current branch's 14 migrations and unmerged PR dependencies must
not be assumed present on a hosted target.

## Person B contract note

No UI work is required for this slice. Public Task/status/checkpoint fields,
message IDs, negotiated metadata, request fingerprint fields, first-party DTOs,
grant issue/revoke DTOs and purchase consent remain unchanged. Grant binding,
validator reason and lease details stay server-only. A valid owner grant may
read/cancel while replay of another/legacy operation denies; the UI must not
interpret a readable Task as permission to execute it. No new event union or
scheduler status is proposed for shared contracts.

## Approval gates and requested review

This ADR recommends the operation-level, owner-read/cancel-compatible policy
above. It is not approval to implement it. Request one read-only review from
the existing integrator chat, **“Integrate Ambassadors dependencies and…”**
(`01a17992-07f2-77c1-b945-de7cdca0bc52`), covering the frozen-contract addendum,
legacy/cross-grant semantics, immutable tombstone reference, and SQL lock/
cutover plan. Reviewer must not edit/apply/merge/deploy or access hosted state.
No agent has been contacted for this draft.

After that policy review and explicit implementation authorization, A can
prepare local production source, one unapplied migration and isolated tests on
a new branch without changing PR snapshots. Hosted schema/access changes,
production scheduling/renewal or external side effects, credential issuance or
refresh, merge and deployment each remain separately authorized actions.

Unverified: implementation correctness, concurrency behavior, positive live
HTTP/provider authentication, hosted migration compatibility and deployment.
Only proposal-file existence/content is checked in the present task.
