# Local existing-grant binding checkpoint

This source checkpoint implements the local preparation requested from baseline
`be30ed24b204bf55e7a95819393891077b04fb62`. It is not deployed, pushed or attached
to a PR. Existing PR snapshots remain unchanged. The earlier ADR remains a
historical proposal, not an applied migration or proof of the behavior below.

Hosted mode requires the delegation UUID resolved into the server context. Claim,
advance, read, list, cancellation and pre-step checks use new guarded RPC names;
a missing ID or denied hosted RPC cannot select the legacy local path. Explicit
local mode retains its existing RPCs and failure behavior. A caller's metadata
does not select authority. Hosted non-checkpoint snapshot saves fail closed.

The executor checks authority before initial output, between steps, and after the
catalog read. Hosted authority loss propagates without a failed transition or
success artifact. The handler rechecks before replay/busy output and SendMessage streamed
output. Owner cancellation uses the guarded SQL operation directly, without a
recommendation-filtered GetTask preflight. The canonical input/fingerprint,
public Task payload, wire error mapping and purchase authority are unchanged.

The additive candidate is
`supabase/proposed_migrations/hosted_a2a_existing_grant_binding.sql`, outside the
migration runner's directory. It is **UNAPPLIED and SQL execution is UNVERIFIED**.
The Supabase CLI is unavailable here; no migration timestamp was invented.
After separate approval, create a migration via the CLI and transfer/review this
candidate before applying it. It adds a nullable immutable journal UUID with no
grant FK or backfill, binds only new hosted messages, preserves owner reads and
cancel, limits new-message continuation to a paused checkpoint, and uses live
grant/issuer/consent checks with consistent short transaction locks. Hosted claim
leases cannot outlive their grant. It adds no queue, scheduler, issuance, scope,
renewal, revocation trigger or hosted-to-local fallback.

The prepared SQL fixture and remaining concurrency matrix are in
`tests/server/fixtures/a2a-existing-grant-binding.sql` and its companion Markdown.
They have not been executed. No existing database was reset or mutated for this
checkpoint. No credentials were read or issued. No hosted migration was applied.

Validation of the current local source:

- `npm run typecheck`: passed.
- `npm run test` with all Ambassadors, Supabase and PostgreSQL environment
  configuration removed: **197 passed, 76 skipped**. All DB-dependent suites
  skipped; this is unit evidence only. The new authority suite has 15 tests.
- Candidate SQL structure and whitespace checked locally; no SQL executed.
- Isolated `npm run build`: **BLOCKED**. After replacing an out-of-root
  dependency symlink with a real local copy, Turbopack could not bind its internal
  PostCSS worker port under the sandbox (`Operation not permitted`). No build
  success is claimed; the attempt was not retried after that sandbox failure.

Required next gate: explicit approval to prepare a fresh dedicated local test DB,
apply the baseline plus candidate, and execute the prepared SQL and concurrency
tests. Positive HTTP/provider authentication, hosted schema compatibility and
cutover remain separate verification/deployment gates. This source must not be
activated against a DB lacking its new RPCs. During a future cutover, stop old
hosted processes before enabling this path; legacy RPCs remain local-only.
