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
  Webpack production build passed. The earlier sandboxed Turbopack attempt was
  blocked by an internal port bind; it is superseded by that Webpack check, not
  reclassified as a successful Turbopack build.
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
