# Trusted queue transaction/concurrency cases — PREPARED, NOT EXECUTED

All future cases target only the separately approved fresh
`ambassadors_a2a_worker_queue_test` at 127.0.0.1:54329. No runner is registered,
no DB was connected, and none of the SQL here was executed. A manual runner
now implements these 13 scenario groups through test-only SQL session ports;
see `scripts/verify-trusted-queue.mjs --plan` for its unexecuted manifest. See the consolidated
plan in `src/server/protocols/a2a/TRUSTED_WORKER_QUEUE_VERIFICATION.md` for order
and approval boundaries. Do not reset an existing DB or touch the 30-event DB.

Use the existing persistence harness's interactive psql marker technique, not
its setup/reset hooks. A/B are controlled actor sessions; A also queries
`pg_stat_activity` / `pg_blocking_pids` to prove B's lock wait before releasing.
Bound every statement and the observation loop. Poll `clock_timestamp()` without
sleeps, fake clocks, rewritten lease expiry or inferred elapsed-time barriers.
Initial fixtures are committed synthetic users/bindings/hash-only grants so both
sessions see them; there are no passwords/auth sessions/valid bearers. Internal
lease tokens remain in runner memory, never files or reports. Retain append-only
new test events and report their IDs/counts; clean only recorded mutable IDs.

Common observations: canonical snapshot/journal digests, original request
fingerprint/bound grant, Task status/version/fence/token-hash/expiry, queue ID /
revision/attempt/state/original due/deadline, stock digest, order/receipt counts,
and operation-scoped event IDs. Compare exact state deltas, not merely success.

1. **Concurrent due claim, no duplicate.** Enroll one sync operation with an
   actually expired original HTTP lease. A begins `ambassadors_worker_take_due`;
   retain the transaction after it returns the lease. B starts the same scoped
   take and waits at customer authority lock. After the barrier commit A; B must
   return no work while A's canonical lease is live. Exactly one attempt and one
   revision generation is added; one live token hash/fence exists. Repeat with
   two due jobs, tied due time and distinct UUIDs: stable ordering among unlocked
   eligible rows, bounded result, no duplicate operation across workers.
2. **Queue SKIP LOCKED.** A locks only the selected queue row directly (test
   fixture control, no subsequent authority/canonical operation in A). B takes
   due work; it skips that final row and may claim another eligible row. A then
   rolls back. Never call a guarded transition in A while B owns authority and
   waits for A's canonical row: that would create a test-induced lock cycle.
3. **Original due vs retry due.** While canonical HTTP lease is live, selection
   postpones ready/retry queue metadata without incrementing attempts or changing
   canonical state. Replay enrollment with original limits: same job, no attempt
   reset. Changed original due/deadline conflicts. Only mutable `due_at` moves.
4. **CAS defer/stop races.** After a worker claim, A performs defer or stop but
   holds transaction; B submits old revision/version/fence/token. Observe B wait,
   commit A, then B denies. Queue delta occurs once, Task/journal/events unchanged.
   Stale token/fence, missing revision and changed operation cannot write.
5. **Renewal races.** Apply all task/message-lock expiry, cancel-first,
   consent-first, revoke-first and inverse ordering cases from
   `a2a-worker-renewal-lock-waits.md`, using this fresh target and queue-aware
   `ambassadors_worker_renew` with job/revision/version/fence/token. The original
   grant-bound renewal RPC is an internal prerequisite, not an alternate worker
   deadline path. No caller deadline is sent; stored deadline is authoritative.
6. **Hard deadline at commit.** A holds a canonical task row. B starts worker
   advance with a valid claim and waits. A observes actual queue deadline and
   releases; B denies, with no canonical checkpoint/event/queue progress. Grant
   can remain live. Repeat at real grant/lease expiry. No proposed clock override.
7. **Atomic advance + lost response.** A advances profile checkpoint in an open
   transaction; commit, then discard its response in the future runner. Reconcile
   with the original revision/version/fence/token/expected step. Require exact
   canonical version+1/step/state and queue revision+1, not merely any progress.
   The next step runs once. Repeat terminal commit response loss: one exchange,
   one requested/completed event pair, no duplicate journal/order/receipt.
8. **Uncertain no-progress and restart.** Abort a transition before commit; fresh
   reconciliation returns the original live generation. Defer only after that
   read and live checks. Crash after a committed profile transition; recreate the
   adapter with no saved token, wait actual lease expiry and reclaim the original
   operation. Fence/attempt increase; only proposals remain. A stale earlier
   process cannot advance or stop the newer generation.
9. **Expired/exhausted retirement.** Let due deadline expire with DB clock, or
   finish the final permitted attempt/lease without completion. Selection records
   queue-only stopped reason and removes the row from eligible work. It must not
   mark Task failed or emit outcome events. The still-live final attempt must not
   be fenced merely by polling. Cancellation/scrub/actual completion retirement
   uses canonical state, never guessed success; late completion past the enrolled
   deadline is not reported as in-deadline worker completion.
10. **Authority/tenant denial.** Null-bound legacy work, absent journal, wrong
    agent/message pair, non-sync/INPUT_REQUIRED and terminal enrollment deny.
    No caller grant/tenant/role is an enrollment argument. Changed grant, disabled
    issuer, revoked/expired grant, lost base/profile consent fail execution gates.
    Queue-only ended-authority halt returns no Task/input/output and cannot mutate
    Task history. Browser roles cannot EXECUTE or access the private schema.
11. **Fixed horizon/limits.** New enrollment beyond DB now+5 minutes, beyond grant
    expiry or with due>=deadline denies. Original due/deadline, max=3, lease duration
    and operation cannot be rewritten. Due limits and return batch bounds use DB
    clock and are not widened by an injected JS clock. Attempts increment only on
    a real new canonical claim. Exhausted/deadline rows cannot strand eligible work.

12. **Revoke versus enrollment.** With no queue row, A completes the canonical
    revoke RPC but holds its transaction; B enrolls and must wait on the grant
    SHARE lock before journal/task/queue insertion. Commit A: B returns
    UNAUTHORIZED, with zero new queue row. Reverse the ordering: A enrolls and
    holds its transaction (the existing helper holds issuer binding and grant
    SHARE locks throughout); B's revoke waits. Commit A, then B. One enrolled
    row exists, future selection retires/halt-metadata only under ended authority,
    and no Task/checkpoint/event is created by enrollment. Record only the real
    expected revocation event. Observe the actual grant-row blocker, not time.
13. **Stop reason evidence.** On a live leased job at attempt one, submit each of
    CANCELED, PROFILE_CONSENT_ENDED, DEADLINE, RETRY_EXHAUSTED and FENCED with the
    correct current token/version/fence/revision. Each must deny CONFLICT and
    leave queue/task/journal/event digests unchanged. Then independently establish
    real cancel, scrub, DB deadline or maximum attempt and require only its exact
    matching reason to succeed. A mismatched terminal reason cannot classify
    live canonical work. STEP_FAILED requires current owned live execution;
    AUTHORITY_ENDED requires actual ended grant/issuer/base eligibility. Neither
    fabricates a canonical Task failure. Stale/new-owner generations still deny.

`a2a-trusted-queue-lock-waits.sql` is the separate NOT-EXECUTED interactive
fixture. The interactive-fixture caller supplies exactly one operation flag per actor, all
other flags false, and binds locators derived from canonical fixture replies.
It keeps A's transaction open and suppresses raw RPC results with psql gset.
The runner must capture B's PID, prove blockers, release A and assert exact
state/error outcomes; unproven barriers fail. For reason denials, set wait_stop
and each invalid stop_code in separate sessions, asserting CONFLICT plus unchanged
hashes; a returned acknowledgement is a failure even if later fixture cleanup
would remove it. This fixture is not a scheduler or an automatically registered
test runner.

The transaction fixture `a2a-trusted-queue-regression.sql` is also NOT EXECUTED and
rolls back its assertions. These concurrency cases require future committed
fixtures and separately approved isolated test writes. Passing mocked JS tests
cannot establish SQL compilation, lock order, SKIP LOCKED or crash durability.

The manual runner compiles its own fixed commands; it statically checks these SQL
fixtures but does not execute them as files. Its current verification is limited
to injected process/database ports and static checks. In particular, its restart
case closes a psql session and reclaims through canonical SQL; deployed worker
restart, adapter recreation, provider authentication and all actual SQL/lock
behavior still require their own execution evidence. Default `--plan` opens no
process or database. The exact gated execution command and lifecycle safeguards
are in the consolidated verification document.
