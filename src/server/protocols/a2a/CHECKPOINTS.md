# Local durable recommendation execution

This extends the first bounded customer-agent slice. The authoritative contract
is the checkpoint-control ADR in `docs/03_API_CONTRACTS.md` (PR #22). The flow
uses the official A2A SDK request handler and JSON-RPC transport. It does not
place orders, read first-party private memory, or add delegation authority.

## Execution and recovery

```mermaid
flowchart LR
  C[Authenticated SDK client] --> H[Request handler]
  H --> Q[Atomic message claim]
  Q -->|Committed replay or busy| S[Current minimized Task]
  Q -->|Claimed lease and fence| E[SDK executor]
  E --> P[Fresh profile and catalog checks]
  P --> F[Fenced checkpoint commit]
  F --> S
  F -->|Final proposals| T[One persisted A2A exchange and events]
  X[CancelTask] --> K[Lock row and invalidate fence]
  K --> S
```

Default synchronous sends commit profile validation and proposals in one
request. Their first-call response remains a completed recommendation Task.
The optional, negotiated checkpoint mode commits at most one step per send:
profile validation returns input-required/version 1; a new message ID with the
current version commits proposals at version 2. The client explicitly resumes.

SQL generates canonical task/context IDs. A tenant/customer-scoped message-ID
digest and validated-intent fingerprint identify retries, including default
synchronous sends. A committed retry returns the current durable Task without
executing again. An interrupted operation can reclaim an expired lease only
through an explicit retry. Its new fence prevents an expired worker committing.
There is no scheduler or autonomous recovery loop.

Cancellation locks the same row and invalidates its lease fence. Repeated
cancellation returns the current canceled Task. A new message targeting any
terminal Task is rejected; a committed same-ID replay still returns its current
Task. No failed or canceled Task is silently restarted.

## Data and authorization

`a2a_task_snapshots` holds the authoritative current Task and job checkpoint;
`a2a_task_messages` holds replay digests and non-content association/version
metadata. Execution input is restricted to the already authorized budget and
profile style subset. Neither raw messages nor arbitrary client metadata are
retained. Task histories are empty; public metadata contains only fixed flags
and the allowlisted checkpoint/version fields. Lease tokens remain server-side
and only their digests persist.

Every new claim, retry, read and commit rechecks the owner, tenant and current
profile constraints. Base profile-consent withdrawal fences active work,
cancels nonterminal jobs and scrubs inputs/proposals across all task states,
including telemetry copies. Existing delegations must still be active at the
HTTP boundary on every request. Memory retention consent and purchase consent
are separate; this flow neither reads private memory nor grants either consent.

Final proposal validation and A2A telemetry commit in one transaction. Duplicate
messages and stale workers cannot create another completion exchange. All
prices are from the current server catalog and recommendations require separate
customer approval. Inventory is read, never decremented by this skill.

## Protocol limits and verification

Checkpoint control requires the advertised URI in the request header and in
`Message.extensions`, plus its strict namespaced `Message.metadata` object.
Header-only requests keep synchronous behavior. Checkpointed streaming and push
notifications are unsupported; default synchronous SSE remains supported and
deduplicated. SSE failures preserve the JSON-RPC ID and SDK ErrorInfo. The
application-specific conflict code is `-32010`, documented by the ADR; it is not
a new standard A2A error.

After a process restart, GetTask/ListTasks and resubscription can read durable
snapshots. Live event-bus continuity is not persisted. Resubscription alone does
not restart work; the client must explicitly send a valid retry or continuation.

The SQL suite covers replay, expiry/fencing, concurrent claims and checkpoint
commits, cancellation races, terminal retry behavior, scope denials, consent
scrubbing and current budget/style checks. Official SDK tests cover the wire
contract, negotiation, default compatibility and typed errors. The guarded
`scripts/verify-a2a-checkpoints.mjs` prepares state before an actual API restart
and resumes afterward, using only an explicitly configured unexpired local test
credential. Its state contains no token, profile value or proposal content.

This milestone remains local only. Hosted migration/provider-auth verification,
new MCP task/memory exposure, A2UI renderer interoperability and negotiated
A2UI-over-A2A support are separate and are not established by these tests.

## Recorded local checks

At functional commit `b035f41`, the full suite passed **226/226 tests in 31
files**, with all seven isolated database variables configured and no skips.
The seven local fixtures were rebuilt from all 14 migrations and fictional
seed data. Typecheck passed, and the default production build passed in an
isolated checkout at that exact commit. The focused SQL, official SDK and
harness-guard suites passed 14/14, 13/13 and 12/12 respectively. The source
review identified two compatibility gaps in the earlier candidate; regressions
now verify the original submitted/working/artifact/completed first-stream
sequence and ordinary synchronous sends carrying unrelated extension markers.
Recovered queued work stays working rather than regressing to submitted.

The Supabase CLI security/performance advisor found no warnings or errors on
the isolated loopback database. This is not a repository security audit.
Production API port 3015 and PostgREST ports 55444/55445 target only the local
`ambassadors_a2a_tasks_test` fixture. Public official-SDK discovery succeeded,
and the unconfigured agent route refused a request with HTTP 503 before any
task action. ProtoJSON omits default `false` fields; the official decoder
restores the optional extension's `required: false` value.

The actual authenticated HTTP prepare/restart/resume run is **blocked**: the
prior local test bearer expired, and the approved milestone excludes creating
credentials. A bounded local test-bearer approval is pending elsewhere; no
replacement, renewal, rotation or revocation has occurred. No new live HTTP task
receipt or hosted provider-auth result is claimed by this verification record.
