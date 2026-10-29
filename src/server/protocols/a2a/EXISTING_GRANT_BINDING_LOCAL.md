# Local existing-grant binding checkpoint

## Default-off server rollout

Grant-bound Supabase A2A is disabled unless the server explicitly sets
`AMBASSADORS_A2A_GRANT_BINDING_ENABLED=true`. No request header, caller metadata
or NODE_ENV value can opt in. The disabled POST path returns the existing 503
shape before delegation lookup, customer reads or SDK/telemetry/task work. Direct
checkpoint/store/executor paths also reject through the guarded authority accessor.
Explicit local demo mode keeps its existing behavior; MCP delegation resolution
is unchanged. No public DTO or wire error format changes.

After explicit opt-in, A2A resolves the current principal and calls the existing
candidate-only `ambassadors_assert_a2a_delegation` before entering the SDK. This
helper only reads/locks live authority. An absent helper or unavailable database
returns the existing 503 without a legacy/local/in-memory retry. Current authority
denials remain 401. A missing claim RPC also cannot enter the SDK or write a
fallback task/event. No readiness result is cached.

This narrow admission check is not a complete schema attestation: the entire
migration must be applied atomically and its RPC set/ACLs verified before opt-in.
Do not enable against a partial migration or remove functions from a live schema.

Hosted cutover still requires separate approval: promote the exact candidate
through the integrator's migration workflow after all 14 prerequisites; stop old
hosted API writers; apply the complete column/trigger/RPC/ACL transaction; verify
service-only invoker access and both customer/grant boundaries, revocation,
expiry, replay and unchanged error/audit behavior in an authorized isolated
hosted target. Existing unbound journal rows stay unbound and are not backfilled.
Only then enable the server flag for the verified deployment. No migration,
hosted call, credential setup, scheduler or provider is activated by this patch.
Twilio factories remain default-off and unchanged.

The rollout regressions use a controlled resolved-principal mock, no bearer
credential, and assert call order before SDK/task/telemetry boundaries. Existing
local SDK-client and hosted MCP authorization tests still run separately. These
are source/mock tests, not fresh SQL/provider authentication proof.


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
migration runner's directory. SHA-256:
`bd238a1c42d9a4b6ee21e0b9e7806c6094f93e85c79705cead88b4826a630df0`.
With explicit user approval, the 14 baseline migrations and this exact candidate
were applied only to the newly created local database
`postgresql://neha@127.0.0.1:54329/ambassadors_a2a_grant_binding_test`.
It has not been applied to a hosted project or an existing database.

The candidate adds immutable journal grant provenance without a grant FK or
backfill, enforces existing-grant checks and consistent short transaction locks,
preserves owner read/cancel, and caps claims at grant expiry. It introduces no
scheduler, worker invocation, credential issuance or renewal of grants.

Verification at exact source head
`67bc8dca020b8959643a30bb77e2ea0cf18bae50` is complete for the local SQL slice:

- **13/13** focused persistence/concurrency tests passed.
- Aggregate **210 passed, 76 skipped** with only this dedicated DB configured;
  other DB suites were unconfigured. This is not an all-databases test pass.
- Exact-head typecheck passed. The coordinator also confirmed an isolated
  Webpack production build passed as a supplemental historical check only. The
  standard Turbopack build remains blocked by the prior internal port-bind
  denial; no alternate build is accepted as clearing that gate.
- The final audit retained **30 append-only test events** and found zero synthetic
  users, sessions, bindings, grants, tasks, journal rows, orders, exchanges,
  mutation receipts, negative inventory or running test sessions.

The detailed cases, command, cleanup boundaries and limitations are recorded in
[the SQL verification note](../../../../tests/server/fixtures/a2a-existing-grant-binding.md).
The rollback-only SQL fixture was also executed by the coordinator. All fixture
identities and grant hashes were fictional and unusable as credentials. No
existing database was reset; no credentials were read or issued; no hosted
migration, push, PR change, merge or deployment occurred in this verification.

This proves local SQL behavior and source/build checks. It does not prove
hosted/provider Auth, live HTTP interoperability, hosted migration compatibility
or deployment. Those remain separate gates. A future cutover must stop old
hosted processes before enabling guarded RPCs; legacy RPCs remain local-only.
