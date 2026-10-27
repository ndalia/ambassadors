# Local queue verification — PASSED (13 SQL groups)

All 13 actual local PostgreSQL scenario groups passed, with **164 case
assertions**, plus the rollback-only regression fixture. This is SQL/session
verification, not provider Auth, hosted deployment, a deployed-worker restart,
protocol-client verification, model training or production scheduler activation.

Target: `postgresql://neha@127.0.0.1:54329/ambassadors_a2a_worker_queue_test`.
The name was verified absent before creation. Only this database was created and
written. The existing 30-event grant-binding database was never connected or
modified. No reset, drop, truncate, usable credential issuance, hosted change,
push, merge or deployment occurred.

## Successful case receipts and exact source provenance

| Group | Case assertions | Runner source | JSONL receipt |
| --- | ---: | --- | --- |
| `concurrent_claim` | 14 | `2735a7f` | `run-06-other12.jsonl` |
| `skip_locked` | 2 | `2735a7f` | `run-06-other12.jsonl` |
| `original_due` | 5 | `2735a7f` | `run-06-other12.jsonl` |
| `queue_cas` | 10 | `2735a7f` | `run-06-other12.jsonl` |
| `renewal_races` | 42 | `2735a7f` | `run-05-renewal-races.jsonl` |
| `hard_deadline` | 12 | `2735a7f` | `run-06-other12.jsonl` |
| `uncertain_commit` | 6 | `2735a7f` | `run-06-other12.jsonl` |
| `restart` | 6 | `25839dd` | `run-07-restart.jsonl` |
| `retirement` | 14 | `25839dd` | `run-08-final5.jsonl` |
| `authority_acl` | 13 | `25839dd` | `run-08-final5.jsonl` |
| `fixed_limits` | 7 | `25839dd` | `run-08-final5.jsonl` |
| `revoke_enroll` | 7 | `25839dd` | `run-08-final5.jsonl` |
| `stop_reasons` | 26 | `25839dd` | `run-08-final5.jsonl` |

The results are consolidated from four runs, not claimed as one uninterrupted
13-group run. The six passed cases in run-06 remain valid; that invocation later
failed in restart, which was retried successfully in run-07. Between `2735a7f`
and `25839dd`, every candidate, compiled-command file, process transport, planner
and CLI byte is identical. The harness change adds clock timing diagnostics only;
barrier predicates, timeout budgets, actions and cleanup are unchanged.

Machine-readable evidence is retained at:

- `/private/tmp/ambassadors-queue-db-verification-8oi6xh2z/consolidated-matrix-receipt.json`
- `/private/tmp/ambassadors-queue-db-verification-8oi6xh2z/final-database-audit.json`
- `/private/tmp/ambassadors-queue-db-verification-8oi6xh2z/setup-receipt.json`
- `/private/tmp/ambassadors-queue-db-verification-8oi6xh2z/recoverable-retry-apply.json`

## Final read-only database audit

Exact identity: neha, 127.0.0.1, port 54329 and the target name above. Seed remains
3 consented fictional customers, 30 products and 60 inventory rows. Stock digest
is unchanged at `cce3dc244bf13565535567ed3b27913f`; negative stock, orders and
purchase/action receipts are zero.

Auth users/sessions, bindings, grants, customer agents, snapshots, journals, queue
jobs, messages and mutation receipts are all zero. No other target session remains.
All **14 audit events** are retained: 6 delegation revocations, 4 A2A requests and
4 A2A completions. Previously captured event hashes are unchanged. Every scenario
also checked its exact expected event/receipt trace before targeted cleanup.

The private jobs table has RLS enabled. Anon/authenticated have no schema usage or
table SELECT; service_role has SELECT/INSERT/UPDATE and no DELETE. All 8 public
queue RPCs and 6 private helpers are SECURITY INVOKER, executable by service_role
and denied to anon/authenticated. Function-definition SHA-256s are in the final
audit receipt. No candidate permission, schema or RLS policy was weakened.

## Applied sequence and recoverable failures

The user's approval on 2026-10-27 was: "yes, do the work and create the db", for
the consolidated exact-target verification scope. The approved initial source
was `848a65489ea5cc6d23cc063bf292047484aaf14a`.

Applied once: local SQL auth scaffold, the 14 baseline migrations in filename
order through `20261027014839_durable_a2a_checkpoints.sql`, six insert-only
fictional seed statements, grant binding, renewal, then the queue pair atomically.
No provider Auth users, passwords or sessions were provisioned. Extracted
insert-only seed SHA-256:
`2247ea6030e08ef2097c9e9309117ed7eb33242bc0022c059e75f169ed8f2f37`.

The failure history is preserved, not replaced by the successful receipts:

1. Original RPC compilation failed at file line 245/body line 11 with `syntax
   error at end of input`. The entire queue transaction rolled back; read-only
   checks proved no schema/table/functions/triggers or migration ledger entry.
   The clarified approved recoverable retry adds only parentheses around two
   CASE expressions in IF/ELSIF comparisons (source lines 220/239). No signature,
   intended behavior, ACL or schema change. Original RPC hash:
   `be9680e666a3536b936e4ed52ce34d1c6f77e4eec7e5e43c81a4bd9fbdc7841d`.
   Applied repaired hash:
   `3e24b0a3d452bfb2e8a20f8549055261207bdc852a10513df2a7c6fcda43a4f7`.
2. Run-01 falsely reported a backend leak because `NOT EXISTS(...)::text` cast
   before NOT. Parenthesizing the boolean fixed the test-only cleanup probe.
   Read-only inspection showed no remaining fixtures, events or sessions.
3. Run-02 exhausted 250,000 polls before real expiry. A read-only 30-second
   probe reproduced failure at 10.28 seconds, with 19.73 seconds remaining.
   A 10 ms client yield throttles observations; only actual DB clock/Lock
   predicates can pass. The corrected probe observed actual expiry at 30.016s.
4. Run-04 stopped at consent_first because the fixture guard read auth.users,
   which service_role cannot SELECT. It now checks the synthetic user's exact
   org/customer/role auth_binding and explicitly uses service_role. No grant or
   candidate ACL changed. All ten renewal variants then passed in run-05.
5. Run-06 failed closed in restart on a 79.994-second monotonic clock wait.
   Timing diagnostics were added; no timeout was widened. With a temporary
   process-scoped idle-sleep inhibitor, run-07 passed in 40.47s with matching
   wall/monotonic time and 14 ms maximum observation gap. The earlier host gap's
   cause remains unproven. Run-08's final five groups passed in 257.85s.

## Runner gates and cleanup limits

`node scripts/verify-trusted-queue.mjs --plan` starts no child process or DB
connection. It validates candidate hashes and statically checks the prepared SQL
fixtures. It is not a SQL parser. Conflicting plan/execute modes fail closed.

Manual execution still requires NODE_ENV=test, explicit opt-in, the exact raw
URI with no alias/password/query/hash override, and a matching confirmation:

```sh
NODE_ENV=test \
AMBASSADORS_QUEUE_HARNESS_ENABLED=true \
AMBASSADORS_QUEUE_TEST_DATABASE_URL=postgresql://neha@127.0.0.1:54329/ambassadors_a2a_worker_queue_test \
node scripts/verify-trusted-queue.mjs --execute \
  --confirm-db ambassadors_a2a_worker_queue_test
```

This target already exists; do not recreate it or reapply completed stages.
The runner requires clean mutable state, retains prior events and supports an
explicit `--case` subset. Its receipt lists only selected cases. It does not
create/apply/seed/reset anything and has no package registration, app route,
public tool, timer-based worker or production import.

Every connection verifies database/host/port/session user/PID before writes.
psql uses no shell, -X/-w, scrubbed configuration and no inherited credentials.
Server statement/lock limits are 50/45 seconds; client query timeout is 55s.
Clock/blocker observations are bounded at 40/5s with a 10ms poll yield. Holders
release only after real owned-session pg_blocking_pids evidence. No pg_sleep,
forced lease rewrite or elapsed-time-only success is used.

Cleanup tracks synthetic users/grants/agents/message hashes/receipt keys. It
checks stock, business effects, exact event traces and retained audit hashes,
then deletes only recorded mutable fixture IDs. Pending waiters are canceled
before holder rollback. Backends are checked gone, including the persistent
observer, and the cleanup verifier closes gracefully. Unexpected evidence fails
and is preserved. SIGKILL cannot guarantee cleanup; nonempty preflight refuses
reuse. Runtime activation, background enrollment policy, hosted application and
usable bearer issuance remain separate, unresolved scopes.

## Source checks and build boundary

Typecheck and **49 harness unit/static tests** pass. The credential-free Vitest
suite passes **298 tests, 89 skipped** (32 passed / 8 skipped files). These skips
are other DB suites; the 13 actual SQL groups above ran through the standalone
harness. Safe-plan subprocess-blocking proof and final exact-head isolated
Webpack build outcome are recorded in the external final verification receipt.
Do not infer hosted/provider behavior from this local evidence.

## Exact applied-source and fixture hash manifest

Hashes are SHA-256 of current source bytes. Baselines are the 14-file applied
range, in order. The queue RPC row is the repaired applied file. The source
remains under proposed_migrations; this gate did not register hosted migrations.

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
