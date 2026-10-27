# Local queue verification — actual SQL run in progress


## Current database checkpoint: original apply stopped on compilation

The user approved the original exact-hash local plan on 2026-10-27 at
17:28:49 UTC: "yes, do the work and create the db". The approved source was
`848a65489ea5cc6d23cc063bf292047484aaf14a`. An exact loopback maintenance-catalog
probe confirmed that `ambassadors_a2a_worker_queue_test` was absent before
creation. The new database identity was verified as neha / 127.0.0.1 / 54329 and
zero application tables. No existing database was reused or reset.

Applied only to that fresh target: local SQL auth scaffold, all 14 baseline
migrations, six insert-only fictional seed statements, the unchanged grant
binding candidate, and the unchanged renewal candidate. The extracted seed
SHA-256 is `2247ea6030e08ef2097c9e9309117ed7eb33242bc0022c059e75f169ed8f2f37`.
The original queue DDL and RPC pair was attempted in one transaction and rolled
back on the RPC compilation failure:

```
psql:supabase/proposed_migrations/a2a_trusted_worker_queue_rpcs.sql:245:
ERROR: syntax error at end of input
LINE 11: ...nt_step=case p_expected_step when 'profile_loaded' then 'que...
```

The proposed minimal source fix parenthesizes the CASE expressions at source
lines 220 and 239, both used in PL/pgSQL IF/ELSIF comparisons. No function
signature, schema, ACL, RLS policy or intended condition changes. Original RPC
SHA-256 was `be9680e666a3536b936e4ed52ce34d1c6f77e4eec7e5e43c81a4bd9fbdc7841d`;
revised source SHA-256 is
`3e24b0a3d452bfb2e8a20f8549055261207bdc852a10513df2a7c6fcda43a4f7`.
The source pin below reflects this proposed revision, **not apply approval**.

The parent clarified that this exact syntax-only repair is a recoverable retry
covered by the approved verification scope. An exact source comparison proved
only those two parentheses changed; a read-only catalog check proved the prior
queue schema/table/functions/triggers and both possible migration ledgers were
absent. Only the queue DDL plus repaired RPC were then applied atomically to the
same database. Completed stages were not reapplied. The rollback-only queue
regression passed.

The first actual 13-group attempt stopped in `concurrent_claim` with
`BACKEND_SESSION_LEAK`. Read-only inspection confirmed no leftover fixture rows,
audit events, business effects or sessions. The cleanup probe itself failed
because `NOT EXISTS(...)::text` casts before NOT. The harness-only correction is
`(NOT EXISTS(...))::text`; the runner also reports the original case failure
before final cleanup can mask it. An injected transport regression checks this
probe and closure of both sessions. The affected-case retry then failed with `BARRIER_TIMEOUT` after 10.09 seconds;
read-only inspection again found no mutable rows, events, business effects or
sessions. A separate read-only 30-second expiry observation reproduced the
underlying poll-limit defect: 250,000 polls exhausted after 10.28 seconds while
19.73 seconds remained to actual expiry. This was a clock-wait failure before
any lock barrier could be established, not evidence of missing SQL locks.

The harness now yields 10 ms between negative observations, retaining the real
DB clock / Lock predicate as the only success condition and existing wall-time
bounds. It records clock poll counts and elapsed time, and actual A/B PIDs,
owned-session identity, wait_event_type and pg_blocking_pids for lock barriers.
Client cadence never establishes a barrier or fakes expiry. The corrected
read-only 30-second probe passed after 30.016 seconds and 2,603 observations,
with actual expiry reached and no fixture/event changes. The affected case
passed in isolation at `e957e8da4a007ad1eee4804df2c5e0311d782f93`, with actual
Lock/advisory waits and complete cleanup. The full matrix then passed
concurrent_claim, skip_locked, original_due and queue_cas, followed by renewal
lease_task, lease_message, grant_task, grant_message, deadline and cancel_first.
It stopped before a consent_first lock barrier with PERMISSION_DENIED.

Read-only inspection showed all fixtures/events/orders/receipts/sessions zero,
unchanged stock and consent restored. Privilege checks proved service_role can
UPDATE customers and SELECT auth_bindings but cannot SELECT auth.users. The
harness consent fixture's EXISTS guard wrongly read auth.users. Its repair uses
the synthetic auth_user_id plus exact org/customer/role binding guard, and
explicit service-role execution. No candidate permission or schema change is
made. The renewal-only retry passed all ten variants with 42 case assertions in
184.36 seconds at `2735a7fea565be6bace85397425372e156b5d75e`, retaining two
expected revocation events and no mutable fixtures. The other-12 invocation
then passed concurrent_claim, skip_locked, original_due, queue_cas,
hard_deadline and uncertain_commit. It failed closed in restart when a
30-second clock wait reported 79.994 seconds of monotonic elapsed time.
Read-only inspection confirmed four expected immutable events, zero mutable
fixtures/orders/receipts/sessions and unchanged stock. No timeout was widened.
The harness now records wall elapsed and maximum observation gap as well.
Restart must be retried alone with a temporary process-scoped idle-sleep
inhibitor before the unverified groups proceed; the cause of the host timing
gap remains unproven.
A read-only check confirmed no queue schema/RPCs at the original rollback checkpoint, 3 customers, 30 products,
60 inventory rows, no negative stock and zero auth users/sessions, grants, tasks,
orders, receipts, audit events or other target sessions. All seven applied
`*_with_delegation` functions are INVOKER and deny anon/authenticated while
allowing service_role. The existing grant-binding database was never connected.
Non-DB checks still pass: typecheck, 298 tests (89 skipped), and static plan.
No usable credential, provider Auth user, hosted change, scheduler, push, merge
or deployment was created. Detailed setup receipt, error, original approved
manifest and proposed diff are retained under
`/private/tmp/ambassadors-queue-db-verification-8oi6xh2z/`.

## Historical source-only plan and verification

The following sections record the preparation/source checkpoint before the
approved database apply. Current execution status is the checkpoint above.

This is the single future DB plan for the local queue implementation. It
supersedes earlier suggestions to test renewal in the 30-event grant-binding DB.
No DB connection, SQL execution, migration, credential or scheduler was used to
prepare this source. All SQL remains under `proposed_migrations` or marked test
fixtures; source/unit success does not prove SQL compilation or concurrency.

## Implemented source and remaining boundary

`trusted-queue-adapter.ts` composes the real default-off orchestrator with typed
RPC storage, authority and queue-aware checkpoint adapters. Constructor and manual
composition require explicit test opt-in and perform no RPC. Enrollment accepts
only a strict customer-agent/message locator plus due/deadline. SQL derives all
identity, task and bound delegation; caller identity/grant fields are not arguments.
Due scope is a filter, not authority. Raw lease tokens are only transient method
arguments/replies; they are never stored by the queue. The adapter has no app
route, registration, timer, process, public tool, credential issuer or side effect.

The queue DDL and RPC candidate implement explicit enrollment, deterministic
bounded claim, guarded inspection, exact canonical reconcile, queue-only defer/
stop, and deadline-aware renewal/advance. They are NOT APPLIED OR EXECUTED.
They use the existing journal/grant/snapshot graph, a private non-exposed schema,
service-only SECURITY INVOKER functions and no new roles or authority table.
Application activation and background enrollment semantics remain unapproved.

## Self-review fixes included

- Composite row lookup is a separate `%rowtype` SELECT, not `j.* INTO row,scalar`.
- Enrollment uses the existing authority helper, which holds issuer-binding,
  grant and profile FOR SHARE locks until commit, then fresh expiry checks.
  Revoke-vs-enroll in both orders is prepared as a DB lock-wait gate.
- Immutable `enrolled_due_at` preserves idempotent enrollment after retry moves
  only `due_at`. A fixed DB-enforced five-minute horizon also cannot exceed grant
  expiry. Maximum attempts, deadline, lease duration and operation are immutable.
- Due polling retires expired/exhausted/terminal/ineligible queue metadata under
  revision + observed canonical version/fence CAS; it does not strand those rows
  or mark Tasks failed. Polling a still-live leased final attempt does not fence it.
- Stop reasons require canonical cancel/scrub with the exact incremented fence;
  deadline/exhaustion use DB time/count; authority-ended requires actual ended
  eligibility. A live token alone cannot assert a false terminal reason. FENCED
  cannot stop another owner. Queue-only STEP_FAILED never changes Task state.
- A busy original HTTP lease is not stolen: only non-owned ready/retry metadata
  is deferred without an attempt. A real claim and queue generation commit in
  one transaction; a final pass rechecks all returned leases before commit.
- Reconciliation requires the exact expected step/version/state/fence and journal
  completion, tolerating only the corresponding queue revision or revision+1.
  Unknown advance responses reconcile; deterministic refusals do not retry.

## One fresh target; no reset or reuse

Additional approval is required to create only
`postgresql://neha@127.0.0.1:54329/ambassadors_a2a_worker_queue_test` if absent.
Do not create it now. On an unexpected existing target, stop; do not reset/drop
or truncate it. Never connect to the existing `ambassadors_a2a_grant_binding_test`
or a hosted project for this gate; its 30 audit events must remain untouched.

Preflight after approval: exact host/port/user/name, no URL overrides/password,
source hashes, empty new schema/fixture state, pre-existing local anon /
authenticated / service_role roles and required invoker privileges. No role
creation is authorized; missing roles/permissions are a blocker. Keep all
connection configuration local and credential-free, with no provider Auth users.

## Application order, only after separate approval

1. Create the absent fresh DB once; stop on any identity/state mismatch.
2. Apply `tests/server/fixtures/a2a-trusted-queue-auth.sql` to that exact new DB:
   minimal SQL `auth.users/auth.sessions`, not provider authentication.
3. Apply exactly the 14 existing migrations in filename order from
   `0001_initial.sql` through `20261027014839_durable_a2a_checkpoints.sql`.
4. Load only insert statements for fictional Northline org, three customers,
   Fall Edit, 30 products and 60 inventory rows. Do not execute the seed's reset /
   TRUNCATE statements or run the reset helper. No actual customer data.
5. Apply `hosted_a2a_existing_grant_binding.sql` once in this fresh target.
6. Apply `a2a_existing_grant_lease_renewal.sql` once.
7. In one transaction apply the queue DDL `a2a_trusted_worker_queue.sql`, then
   `a2a_trusted_worker_queue_rpcs.sql`. Roll back on any DDL/ACL/compile failure;
   no PUBLIC EXECUTE exposure window or private-schema API exposure.
8. Audit schema/ACL: all RPCs INVOKER, PUBLIC/anon/authenticated denied, service
   only, private schema not exposed. No role creation, grant issuance or RLS bypass.

These source files are candidates, not registered migrations. Approval to run
this isolated gate does not approve placement in migration history, hosted apply,
background enrollment policy, route registration, scheduler activation or deploy.

## Prepared tests and execution sequence

- `a2a-trusted-queue-regression.sql`: rollback-only strict enrollment/idempotency,
  fixed horizon, live-lease non-steal, immutable limits, no business effects and ACL.
- `a2a-trusted-queue-concurrency.md`: exact 13-case DB matrix, NOT EXECUTED.
- `a2a-trusted-queue-lock-waits.sql`: two-session interactive SQL branches;
  the manual runner must supply validated derived locators, one operation per
  actor, all other flags false, and explicit blocker/real-clock assertions.
- `a2a-trusted-queue-stop-reasons.sql`: on an actually claimed live first-attempt
  job, mismatched reasons must fail and leave queue/task/journal/event digests
  unchanged. It creates only temporary test helpers inside its rolled-back scope.
- Renewal lock patterns in `a2a-worker-renewal-lock-waits.md` are reusable cases,
  not permission to run old-target files. Use the fresh target and queue-aware
  renewal. Do not bypass the old fixtures' exact-database guards.

During a future approved run, fixtures commit so both actors see them; generate
only synthetic SQL users/bindings and unusable grant hash metadata, no passwords,
auth sessions or bearer issuance. Wait for actual canonical lease expiry by
bounded observation queries without sleep/clock override, then claim via the
queue RPC. Never UPDATE expiry to simulate recovery. Keep raw lease tokens only
in runner memory/stdin, not files, process arguments, reports or queue state.

Observe real `pg_blocking_pids` / lock waits before releasing each holder. Cover
claim/SKIP LOCKED/no duplicates, defer/stop CAS, revoke-vs-enroll, renew vs cancel /
revoke / consent, post-wait grant/lease/deadline expiry, exact uncertain commit
reconcile, process restart/reclaim/stale fence, retirement and tenant/ACL denial.
No barrier observation means FAILED/UNVERIFIED, never pass based on elapsed time.

Compare canonical and queue digests, fixed operation/fingerprint/deadline,
version/fence/token-hash/lease, attempt/revision/state, stock and actual event /
receipt counts. Denials produce no Task output/orders/events. Only a valid final
canonical recommendation transition may append its expected requested/completed
pair. Canonical revoke may append its expected event. Those new fictional audit
rows remain; cleanup removes only recorded mutable fixture IDs, never audit rows.
Verify closed sessions, no negative stock, no orders/purchase receipts, stable
original fixture hashes and exact remaining audit counts. Do not train anything.

## Manual runner checkpoint — source and injected ports only

`node scripts/verify-trusted-queue.mjs --plan` is the safe default. It validates
four candidate hashes and statically checks the four prepared SQL fixtures, then
prints `NOT_EXECUTED` with the 13 selected scenario groups and file hashes. It
starts no child process or database connection. Importing the runner and helpers has no side effect.
No package script, route, scheduler, production import or worker registration was
added. The runner does not create the database, apply migrations or load seed. It
requires an already prepared approved target. Empty-table preflight cannot prove
creation provenance: at the separately approved creation step, any database
already bearing this name must cause a stop, never reuse/reset/drop/truncate.

Only after separate approval and preparation of the exact fresh database, the
manual SQL invocation would be:

```sh
NODE_ENV=test \
AMBASSADORS_QUEUE_HARNESS_ENABLED=true \
AMBASSADORS_QUEUE_TEST_DATABASE_URL=postgresql://neha@127.0.0.1:54329/ambassadors_a2a_worker_queue_test \
node scripts/verify-trusted-queue.mjs --execute \
  --confirm-db ambassadors_a2a_worker_queue_test
```

Optional `--case concurrent_claim,skip_locked` selects only those named groups;
its receipt lists that subset, not all 13. Duplicate/unknown names fail. The
runner directly compiles fixed test commands and does not execute the raw fixture
files. Static checks reject DROP/TRUNCATE/RESET, sleeps, dynamic SQL, role creation,
event deletion and direct canonical lease rewrites; they are not an SQL parser.

The runnable groups are concurrent claim/order/batch, queue SKIP LOCKED, original
HTTP lease and enrollment replay, defer/stop CAS, ten renewal order/expiry races,
post-wait deadline/grant/lease advance refusal, two lost-response reconciliations,
transaction rollback and session restart/reclaim/stale owner, retirement/deadline/
three actual attempts, authority/locator/browser ACL refusal, immutable limits
and separate grant horizon, revoke/enroll in both orders, and false/established
stop reasons. Restart here closes a psql actor and reclaims through SQL; it does
not prove a deployed worker or application restart. It does not run protocol
clients, provider Auth, a scheduler, commerce mutations or production transport.

Safety review and injected-port coverage:

- The raw URI must exactly equal the password-free loopback target. Alternate
  host/port/database/user, query/hash overrides and aliases fail before opening a
  process. Each connection reads its database/host/port/session user/PID before
  configuration or writes. psql uses `-X -w`, no shell, a scrubbed environment and
  null password/service files. No inherited provider or database secret is used.
- Server statement/lock limits are 50/45 seconds and client query timeout is 55
  seconds. Blocker/clock observations use monotonic 5/40-second budgets, bounded
  polls with a 10 ms client yield, and fail even if a successful observation returns after its budget.
  Case/run elapsed limits are checked at completion/between groups; active
  queries remain bounded by their own limits. No sleeps or forced expiry edits.
- Holders release only after actual `pg_blocking_pids` evidence. Barrier failure
  reaches fixture cleanup: pending waiters are canceled before holder rollback,
  and all tracked actor processes close. Scoped backend cancellation/termination
  requires the exact database, user, random application label and owned PID.
- Cleanup records synthetic user/grant/agent IDs before any uncertain reply,
  plus message digests and revoke keys. It checks the initial stock digest,
  zero orders/action receipts/negative stock, exact task event pairs and revoke
  events, exchange/mutation counts and prior audit hashes before deleting only
  those mutable IDs. Events are retained. Unexpected business effects preserve
  evidence and fail; cleanup never resets, drops or truncates anything.
- The persistent observer closes on success and error. A short-lived cleanup
  observer verifies that backend is gone and no other harness session remains,
  then disconnects gracefully. A stuck/forced final close fails. Client process
  count must reach zero. SIGINT/SIGTERM request cleanup; SIGKILL cannot guarantee
  fixture cleanup and a later nonempty preflight refuses reuse.
- The final local review also checks late backend-gone replies, broken stdin,
  verifier closure after observer-close failure, actor backend checks after a
  child-close error, and rejection of conflicting `--plan --execute` modes. An
  AST assertion requires exactly the 13 CASES keys, each an async method with an
  awaited scenario and assertions; contention code has no sleep/pg_sleep call.
- Unit tests exercise a complete `original_due` success with stock initialization
  and targeted cleanup, a `concurrent_claim` barrier-timeout failure through the
  real orchestrator, wrong connected identity, malformed output, query timeout,
  observer success/failure cleanup and zero active fake sessions. These are
  injected-port tests, not PostgreSQL concurrency evidence.

Current evidence: **49 harness unit/static tests pass**. With Ambassadors, Supabase, Postgres
and DATABASE_URL settings removed, the full suite passes **298 tests with 89 skipped**
(**32 passed / 8 skipped files**); typecheck and diffcheck pass. The safe plan path
was run. **All 13 real SQL groups remain NOT_EXECUTED** and all four candidates
remain unapplied/uncompiled/unverified for this gate. No database connection,
SQL execution, hosted mutation, credential change, push, PR, merge or scheduler
activation occurred during this runner checkpoint.

## Checks and missing approvals

Credential-free unit/contract tests exercise the actual TS adapter via injected
RPC responses and the real manual orchestrator, with an injected clock. They
prove serialization, strict locators, response/owner validation, CAS ack checks,
default-off gates and uncertain-result control flow. They do not implement or
prove PostgreSQL locks, SKIP LOCKED, transaction atomicity, SQL grammar or durable
process recovery. Prepared SQL tests have not run. SQL syntax/concurrency and
production transport behavior remain unverified gates.

Still required: approval for the exact fresh-target creation/apply/test scope
and its fictional audit appends; SQL/ACL/concurrency verification; explicit
background enrollment semantics under the currently manual-retry A2A contract;
then separate runtime activation/deployment. External effects and purchases are
excluded. The app continues with no registered queue worker or live scheduler.

## Future commands — NOT RUN

After the fresh-target approval and preflight only, use `psql -X -w` with
`ON_ERROR_STOP=1` and the exact password-free URI above. Apply the auth scaffold
first, each baseline file in filename order with `--single-transaction`, and the
insert-only fictional seed. Apply the binding and renewal candidates once each
with `--single-transaction`. The final pair must be atomic:

```
psql -X -w -v ON_ERROR_STOP=1 --single-transaction \
  -d postgresql://neha@127.0.0.1:54329/ambassadors_a2a_worker_queue_test \
  -f supabase/proposed_migrations/a2a_trusted_worker_queue.sql \
  -f supabase/proposed_migrations/a2a_trusted_worker_queue_rpcs.sql
```

Then run the rollback-only regression with `psql -X -w -v ON_ERROR_STOP=1 -d`
and this same URI plus `-f tests/server/fixtures/a2a-trusted-queue-regression.sql`.
The stop-reason and interactive lock fixtures require the separately approved
future runner's derived in-memory locators; do not invoke them with fabricated
claims or print the variables. The concurrency runner is implemented under
`scripts/verify-trusted-queue.mjs`
and `tests/server/helpers/trusted-queue-*.mjs`; none of its real SQL cases has
executed. The interactive SQL branches remain separate prepared fixtures.

Credential-free source checks (already run with all Ambassadors/Supabase/PG/DB
configuration removed from the child environment) are:

```
npm run typecheck
npm run test -- tests/server/a2a-trusted-queue-adapter.test.ts tests/server/a2a-worker-orchestrator.test.ts tests/server/a2a-existing-grant-authority.test.ts tests/server/a2a-local-coordinator.test.ts
npm run test
git diff --check
```

Prior adapter checkpoint results (before the manual runner): **81 focused tests passed** in four files; aggregate
**249 passed, 89 skipped**, **31 passed / 8 skipped files**. All DB suites were
unconfigured. Typecheck, diffcheck and an isolated `npm run build -- --webpack` passed. No SQL parser, DB test or fixture
was run; SQL remains uncompiled/unverified.

## Exact apply and fixture hash manifest

Every hash below is SHA-256 of the local source file, not proof of execution.
Baseline files are the exact 14-file range in the order listed. Queue DDL and
RPCs must be reviewed/applied together; the old schema-only draft is superseded.

| Order | File | SHA-256 |
| --- | --- | --- |
| 2 | `tests/server/fixtures/a2a-trusted-queue-auth.sql` | `db0c1009216843489e14f394136b2c77cc4130bbe31398a9c61e0d8512309ba4` |
| 3.1 | `supabase/migrations/0001_initial.sql` | `558c60a94d945ee3662361fe868d77dcb6e47b658daedd185e02f9a1197af434` |
| 3.2 | `supabase/migrations/20261026180027_persisted_commerce.sql` | `4b9c030bbeeb0c0a8dee46abff07ce7f1974e30fbdc456f9041c1263288f2f34` |
| 3.3 | `supabase/migrations/20261026180123_operator_learning.sql` | `77a5fb26e1ed649722e218cf0ee8524234346e3ef453a894352bcb10a2ccc2a8` |
| 3.4 | `supabase/migrations/20261026180125_campaign_launch.sql` | `43ad267d1bbe9ba8bd285ea66bc1f48a0e5833842ca18d7253ff963d6dec8b74` |
| 3.5 | `supabase/migrations/20261026190034_agent_protocol_telemetry.sql` | `e473f3d2fd5d6bf576c72e50c88433c50d2e1e5f896f030c248a59cf85af5214` |
| 3.6 | `supabase/migrations/20261026190153_freeze_launched_recommendations.sql` | `953a8df2386ed94dc20ff0035a75feb330461bdf7a9bcda8f7285396cb963171` |
| 3.7 | `supabase/migrations/20261026190300_revalidate_consent_after_inventory_lock.sql` | `c5c93380ab6245f83c472548bcc38ba9a8bf946949521c83b016338e78b0b278` |
| 3.8 | `supabase/migrations/20261026190400_support_extensions_schema.sql` | `a577807e91f1b53bf97daa4e6f0165c39f8cb694e431bb9af78c56d222a4ba91` |
| 3.9 | `supabase/migrations/20261026205229_hosted_auth_bindings.sql` | `4527a9d608c9de5d9a9ece0b23b4863f7974645f47ec2bcbea7cc13facd2ee49` |
| 3.10 | `supabase/migrations/20261026205347_hosted_agent_delegations.sql` | `cf752c1b2f51535ca8a73c0fbaae602b90d4127dc7c104ce9bd7c3500641fb0f` |
| 3.11 | `supabase/migrations/20261027003506_customer_agent_memory_tasks.sql` | `6306fd0f77ece8bc37ceca7b9cc81255cca7a7601dfb3ad96b960f103f463e25` |
| 3.12 | `supabase/migrations/20261027003629_durable_a2a_tasks.sql` | `15aba117c6e4d1bbbf0bce73ac1e499984b248a62baf1856a937d52e29e026fe` |
| 3.13 | `supabase/migrations/20261027004341_one_time_credential_receipts.sql` | `9084eada4c1fab53471759b4ea5b4d5d30f010ebc2ba7e61c497d4d2b4f6c40f` |
| 3.14 | `supabase/migrations/20261027014839_durable_a2a_checkpoints.sql` | `d3d3c8e2c736aa67559b5802d6b2cfa66ce855725059f01ead126fa59b48e227` |
| 5 | `supabase/proposed_migrations/hosted_a2a_existing_grant_binding.sql` | `bd238a1c42d9a4b6ee21e0b9e7806c6094f93e85c79705cead88b4826a630df0` |
| 6 | `supabase/proposed_migrations/a2a_existing_grant_lease_renewal.sql` | `032655489f34a8536a50c42753df612110840d5177d5241869be084bafec2df6` |
| 7a | `supabase/proposed_migrations/a2a_trusted_worker_queue.sql` | `fae6ae3cbca6ca3d555806cd0f2b82d519a8b003209600f16d129fc59df8c44e` |
| 7b | `supabase/proposed_migrations/a2a_trusted_worker_queue_rpcs.sql` | `3e24b0a3d452bfb2e8a20f8549055261207bdc852a10513df2a7c6fcda43a4f7` |
| test | `tests/server/fixtures/a2a-trusted-queue-regression.sql` | `70aae6895fa801f2ad49fcef5abefe6413fdf1606b23c33fbfb67f41942b350c` |
| test | `tests/server/fixtures/a2a-trusted-queue-stop-reasons.sql` | `e9f9a18839e83864feaa9d08e5fb6242cd7d8d3a428ee082127cad135c01f4d6` |
| test | `tests/server/fixtures/a2a-trusted-queue-lock-waits.sql` | `9f02e69cba58fb62ea0eae9ade5d20aaf7f9c37bdd904b72139b591468a95631` |
| test | `tests/server/fixtures/a2a-trusted-queue-concurrency.md` | `75a951d9ccdcd52a31fd11066db9475ac0a996941648e9790f4bfd1103470d4d` |
| runner | `scripts/verify-trusted-queue.mjs` | `e1b4fa0464fca2069fb95d999eab09a45b8c2909d2f3c7d5e90ffb0019e92d7a` |
| runner | `tests/server/helpers/trusted-queue-commands.mjs` | `8ad860ba478b0a793f3ddf79c996cf03f738d88bbd3a40f84f0d50caa73b6120` |
| runner | `tests/server/helpers/trusted-queue-plan.mjs` | `12de9b570fdd4d7ae63ea0d81233eafa1d3e4fa3f656675b30910600d45d6daf` |
| runner | `tests/server/helpers/trusted-queue-process.mjs` | `662f978774f65fa4b06bb9716af922fc55cac525b549a7e5715747705156f618` |
| runner | `tests/server/helpers/trusted-queue-harness.mjs` | `23a7e931086f97a57a518900465db6630f9c22b0927d541cca7253556df4dbca` |
| runner | `tests/server/a2a-trusted-queue-harness.test.ts` | `bd93419ea9420edb8eb948dacbfec77feed36775f11331cd46a431cd5a7e3fc1` |
