# Independent local workflow queues

The supervised local worker uses independent serial dispatch loops. Canonical
purchase and merchant work each have an order-update lane and a recommendation
lane, so model work does not occupy their transactional dispatch slot.

The existing queues are purchase workflows, recommendation refreshes, merchant
orders and manual experiences. Customer replies are included only when both
customer-reply intake and operator replies are enabled. Configuration, internal
routes and worker authentication remain the existing local setup. These are five
logical queues; purchase and merchant queues each use two disjoint dispatch lanes.

## Scheduling and observations

Each lane awaits its own HTTP dispatch before starting another. Processed work
continues immediately; idle or error observations wait two seconds in that lane.
Other lanes continue during that wait. Six client-observed dispatch requests can
be active, or seven when customer replies are enabled.

An aborted or timed-out HTTP request can continue on the server. This polling
bound does not establish a provider-concurrency or spending limit. Existing
database claims, leases, fences, checkpoints and reservation evidence still
govern business effects and uncertain outcomes. The 110-second observation
timeout and finite result classifications are unchanged.

Work inside one lane remains serial, and shared database or Telegram transport
contention can still affect latency. Transactional lanes claim purchase
confirmations and shipment-delay notices. Recommendation lanes claim personalized
follow-ups and, for canonical workflows, approved recovery offers. The existing
generic claim interfaces remain available for compatibility; the worker schedules
only the lane interfaces for these two families.

One process heartbeat continues every 15 seconds, with a five-second request
timeout. Periodic heartbeat requests do not overlap. `dispatchSequence` counts
completed observations in completion order, and `lastDispatch` is the most recent
completed observation across dispatch lanes. It is not a per-lane progress record or a
delivery receipt. The Workflows health view still counts worker processes, so
one worker process can service all enabled lanes. Its five raw queue rows retain
aggregate purchase/merchant counts across their two lanes. Legacy completion
identities remain readable alongside the four explicit lane identities.

## Shutdown and supervision

Signal handlers are installed before the first heartbeat. Stopping during startup
prevents queue loops and the periodic timer from starting. Normal shutdown sets
the stop flag, clears the timer, aborts every active dispatch and cooldown, joins
the queue loops and any in-flight heartbeat, then sends one final stopped
heartbeat with its own bounded signal. Completed dispatches after stop do not
change observations.

An unexpected queue-loop failure stops its sibling loops, finishes coordinated
cleanup and exits unsuccessfully. The existing launcher restart/backoff policy
is unchanged. No provider retry or new job is created by this scheduler.

## Verification

Run the isolated runtime checks under Node 24:

```sh
npm test -- --maxWorkers=2 tests/server/workflow-worker-runtime.test.ts tests/server/workflow-worker-parallel-runtime.test.ts tests/server/workflow-worker-dispatch.test.ts
```

The tests spawn the real worker against ephemeral loopback HTTP servers with
fake credentials and sanitized environments. They hold recommendation work while
observing later transactional and reply dispatches, exercise all reply-flag
combinations, measure queue-local cooldowns and serialization, check completion
and heartbeat ordering, and stop during startup, cooldowns and active requests.
They close their connections and join or kill child processes. No configured
provider or primary business queue is used by these tests.

The storage upgrade and lane-claim checks also run in a guarded disposable
database on the local PostgreSQL cluster:

```sh
node scripts/verify-local-workflow-lanes.mjs --confirm-disposable-db ambassadors_workflow_lanes_test
```

This starts the three owning SQL installers at pinned pre-C42 revision 37a6dfd,
upgrades twice, compares existing active leases and receipts, verifies opposite
lane isolation and ten real claim races, and removes the disposable database in
`finally`. It uses no primary reset or configured provider.
