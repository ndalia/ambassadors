# Independent local workflow queues

The supervised local worker uses one serial dispatch loop for each enabled
queue. A recommendation request waiting on a model or transport no longer holds
the worker's dispatch slot for an unrelated support reply or merchant event.

The existing queues are purchase workflows, recommendation refreshes, merchant
orders and manual experiences. Customer replies are included only when both
customer-reply intake and operator replies are enabled. Configuration, internal
routes and worker authentication remain the existing local setup.

## Scheduling and observations

Each queue awaits its own HTTP dispatch before starting another. Processed work
continues immediately; idle or error observations wait two seconds in that queue.
Other queues continue during that wait. At most four or five client-observed
dispatch requests can be active in this worker process.

An aborted or timed-out HTTP request can continue on the server. This polling
bound does not establish a provider-concurrency or spending limit. Existing
database claims, leases, fences, checkpoints and reservation evidence still
govern business effects and uncertain outcomes. The 110-second observation
timeout and finite result classifications are unchanged.

Work inside a single queue remains serial. Purchase or merchant personalized
follow-ups can still delay subsequent transactional work in that same queue.

One process heartbeat continues every 15 seconds, with a five-second request
timeout. Periodic heartbeat requests do not overlap. `dispatchSequence` counts
completed observations in completion order, and `lastDispatch` is the most recent
completed observation across queues. It is not a per-queue progress record or a
delivery receipt. The Workflows health view still counts worker processes, so
one worker process can service all enabled queues.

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
observing later reply and merchant dispatches, exercise all reply-flag
combinations, measure queue-local cooldowns and serialization, check completion
and heartbeat ordering, and stop during startup, cooldowns and active requests.
They close their connections and join or kill child processes. No configured
provider or primary business queue is used by these tests.
