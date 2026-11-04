# Mixed HTTP capacity harness

Status: implementation harness; not a production-capacity claim.

`scripts/roadmap-capacity-http.mjs` is the provider-free Phase 1 workload
module. The existing HTTP rehearsal owns the disposable database, app,
PostgREST/proxy processes, staff-session setup, baseline proof and final
artifact persistence. It calls this module only after those checks pass. The
module never chooses a hosted URL, starts the shared `54329` cluster, or reads
provider credentials.

## Workload and fixture

The module seeds one deterministic fixture under the `capacity-http-v1` marker:

- 10,000 customers, 10,000 runs and 10,000 simulated orders;
- 2,500 human cases with persisted case-work state;
- 50,000 retained agent events; and
- one synthetic product and stock row needed by approval reads.

All generated UUIDs set RFC 4122 version/variant bits. IDs, names, timestamps,
order keys and event rows are deterministic. The fixture uses only the exact
random database supplied by the caller. The module refuses to seed if its
marker is already present and reports `cleanupOwner: parent-http-harness`; the
parent drops that exact database (including on interruption) after this module
and all cooperative callbacks settle.

The caller passes the exact random `ownedDatabase` created by the HTTP
rehearsal (`ambassadors_roadmap_http_<timestamp>_<pid>_<six-hex>`), and the
module verifies `current_database()` before preflight. It also
refuses to seed when any marker row already exists. The caller passes
`fixtureProvenance.sourceHash` (for example, the source hash of the fixture and
migration inputs). The report also includes a SHA-256 hash of that provenance
plus the generated SQL, so a result can be tied to the exact workload source.

## Interface

```js
const report = await runRoadmapCapacityHttp({
  origin,
  sql, // owned disposable-DB callback; returns `t` for module preflight checks
  ownedDatabase,
  staffSessions: [
    { actor: 'operator_demo', cookie: signedOperatorCookie0 },
    // 99 more distinct signed cookies; two fictional actors may be alternated.
  ],
  fixtureProvenance: { sourceHash, ...provenance },
  fetchImpl, // defaults to global fetch
  durationMs: 30 * 60_000,
  requestTimeoutMs: 5_000,
  signal,
  observeConnections,
  resourceProfile,
  runAdjoin,
});
```

`origin` must be loopback. The caller supplies 100 distinct signed cookie
sessions, using exactly the two fictional actors `operator_demo` and
`manager_demo`. The steady workload runs 50 of those sessions. During that
steady load, each of two waves adds the other 50 sessions for a sustained
window, so the active-session peak is 100 rather than 50 reused cookies. In
full mode each window is 60 seconds; short smoke scales each window to
`durationMs / 6` and reports requested and observed window durations. The workload mixes
bounded customer search/detail, case triage, run summary/events, approval
reads and the default Dew Edit promotion preview. The promotion response is
validated as a bounded comparison (at most three profiles and three recommendations
each), with exact audience metadata and no legacy outcomes array; synthetic
capacity profiles must not enter the skincare comparison.

`runAdjoin` is the one optional callback supplied by the existing operations
helper. It receives `{ signal }` and runs during steady load. Its exact result
must prove `simulatedPurchaseRace.attempts === 10`, distinct run/order/case
counts of one, `competingStock.attempts === 2` with one completion, zero
remaining stock and `noOversell === true`,
`syntheticCampaign.recipients === 10000`, 10,000 accepted and
distinct fake receipts, zero queued/running/attention work, and
`databaseRestart.safeCheckpointWorkerRestart`, `.apiRecovered` and
`.persistedCountsPreserved` all true with `.realMoney` and `.liveDelivery` both
false. A smaller or incomplete result remains `FAILED_CONTRACT`; it cannot be
presented as either the campaign or restart gate. In full 30-minute mode the
callback must settle during the steady window. Short smoke may omit it and
reports both gates as unmeasured.

## Report and gates

The report contains exact request/error/cancellation counts, per-operation and
search/detail p50/p95/p99 latency, payload-size distributions, peak active
clients, requested/observed burst-window durations, bounded raw samples, fixture
provenance/hash and cleanup status. The
latency and payload gates use fixed bounded histograms that count every
observation; the raw 200-entry deterministic rolling reservoir is debug context
only. An optional asynchronous connection observer is retained with the same
bound. CPU, RAM and cost are never inferred:
`osResourceProfile` requires actual Linux `/proc` samples from owned processes;
Mac runs remain unmeasured for CPU/RSS. Sampled RSS can double-count shared
mappings, and observed CPU excludes intervals that cannot be reconciled across
process restarts. Cloud cost remains unmeasured. Database connections are
`UNMEASURED` when no observer is supplied. Histogram percentiles are conservative
bucket upper bounds; unlike the exact maximum, they are not individual samples.

Acceptance targets are search/detail p95 <= 500 ms, p99 <= 1,500 ms and
unexpected request errors < 0.1%. A 30-minute run reports duration separately
from these targets. A short smoke run is explicitly `SHORT_SMOKE_ONLY` and
reports the 30-minute gate as unmeasured. Browser usability is always
`UNMEASURED_CUA_REQUIRED` until a separate CUA/browser measurement is attached.
Every report carries `claim: NOT_PRODUCTION_CAPACITY`; failed or incomplete
runs retain their metrics and never become a production-readiness claim.

## Safety and verification

The module fails closed for public origins, inherited hosted Supabase URLs and
common provider credentials. Each request uses `fetch` with an `AbortSignal`
and a bounded timeout. Optional observer/adjoin callbacks receive the same
signal and are awaited to settlement before the parent drops the fixture; they
must cooperatively stop outstanding work when cancelled. The module owns no process
restart; a restart drill must remain inside the disposable-cluster closure
owned by the caller and must never target local PostgreSQL `54329` shared by
other work. HTTP 200 is accepted only when the JSON `Result.ok` envelope and
the endpoint-specific bounded identity/shape checks pass.

`tests/server/roadmap-capacity-http.test.ts` covers loopback/provider guards,
fixture markers and RFC-valid UUID generation, mixed reads and latency/error
metrics, bounded samples, adjoin proof handling and cancellation. Tests use a
short injected-fetch smoke only; they do not claim or simulate the 30-minute
acceptance run.

The standard CI rehearsal runs a 15-second smoke. A pull request carrying the
`capacity-acceptance` label additionally runs the full 1,800-second component
workload, including simulated purchase races, a 10,000-recipient fake campaign,
safe worker checkpoint/restart and an owned database restart. This requires
measured Linux CPU/RSS and connection samples. Browser/network usability and
cloud cost still require separate evidence, even when every component gate passes.

## Customer-page comparison (local short smoke)

On the same local 15-second mixed profile with 100 signed sessions at peak, the
recorded baseline completed 3,927 requests with zero errors and search/detail
p95/p99 upper bounds of 750/1,250 ms. The single-RPC customer-page candidate
completed 21,443 requests with zero errors and bounds of 125/250 ms. These are
separate short local observations, not a controlled causal estimate or the
30-minute acceptance result. Raw artifacts are retained under
`output/capacity-http/{baseline-before-customer-rpc,after-customer-rpc}-capacity-http.json`.

## First full Linux component run

[CI run 41809712559](https://github.com/ndalia/ambassadors/actions/runs/41809712559)
tested PR merge `84d711dff8c0a45cb8a72592554dbcc26717f863` (head `1b4cf3c`).
Its unchanged raw report is retained locally at
`output/capacity-http/full-ci-41809712559-capacity-http.json` and in the CI artifacts.

- Steady duration: 1,800,083 ms; 627,590 requests; 76 errors (0.0121%).
- Search/detail p95/p99 histogram bounds: 250/300 ms; peak 100 signed sessions.
- Burst observations: 60,277 and 60,314 ms.
- Ten same-key purchase attempts produced one order/run/case; the two-request
  stock race completed once with zero remaining units and no oversell.
- The fake campaign admitted/drained 10,000 recipients with 10,000 unique
  acceptance receipts; no queued/running/attention rows remained.
- Owned database restart recovered the API in 543 ms and preserved its midpoint
  (5,000 accepted) before the restarted worker drained the rest.
- Linux profile: two logical CPUs, 8.32 GB host RAM, eight peak database
  connections, 1,694 samples and one failed observer sample. Peak summed process
  RSS was 1.62 GB and may double-count shared mappings; cloud cost is unmeasured.

The job failed its burst-completion assertion: the second window was marked
incomplete despite its measured 60,314 ms duration. The harness subtracted
floating-point absolute deadlines before comparing the planned window length.
At a binary exponent boundary that subtraction can be microscopically smaller
than the requested duration. Completion now compares absolute deadlines,
retaining the full-window/clipping check and the observed-duration acceptance
assertion. A virtual-clock regression reproduces this numerical boundary.
The original report is not rewritten; a clean repeat is required. Browser,
hosted environment and cost gates remain open even after that repeat.

The first repeat, CI `41815353262`, stopped at the strict 15-second smoke before
the long run: 3,811 requests and six `UND_ERR_SOCKET` failures in the first read
wave. All six occurred within about 40 ms of dispatch. Synchronous fixture SQL
can block the load generator while its previously warmed HTTP sockets expire.
An owned child-server control reproduced an immediate post-block connection
reset; yielding one timer turn allowed pending socket-close callbacks to drain.
The harness now yields after seeding and before measurement/dispatch. It adds no
retries, excludes no errors, and changes no acceptance threshold. The real-socket
test exercises this lifecycle; the precise race remains timing-dependent.

## Third CI run: sustained bursts verified; campaign worker timed out

[CI run 41820691395](https://github.com/ndalia/ambassadors/actions/runs/41820691395)
used PR head `0dfdb8e92b40ad5a52b74f79f9b321fd927964ad` and actual merge
`65e6f955cfed65ec454ceea0a921a1393290de2c`. It failed after 1,237,436 ms
of the requested 1,800,000 ms because an owned campaign worker exceeded its
20-minute bound. The two burst windows completed (60,477.888 and 60,385.703 ms).
Across 278,611 requests, six timed out (0.002154%); fifty in-flight requests
were cancelled during failure cleanup. Search/detail p95/p99 bounds were
400/500 ms, within the unchanged targets. Peak clients were 100 and observed
database connections peaked at eight. These partial observations do not
complete the duration, campaign drain or restart gates.

The artifact did not retain the worker's accepted/queued counts on timeout,
so its exact progress and restart phase cannot be inferred. The worker opens
two `psql` processes/connections per accepted recipient; 5,000 acceptances
therefore require roughly 10,000 serial client startups under concurrent load.
The first successful adjoin run used the same worker, so this is a
load-sensitive bottleneck candidate rather than proof of a deterministic
failure. The repair now retains bounded failure progress and reuses one
owned SQL session with separately committed claim/settle statements. Keep
all workload sizes, deadlines and acceptance thresholds unchanged and rerun.

Raw report: `output/capacity-http/full-ci-41820691395-capacity-http.json`.
This remains `NOT_PRODUCTION_CAPACITY`; hosted cost and browser/network
usability remain separate requirements.

The repaired transport passed a separate real PostgreSQL 17 loopback trial:
5,000 unique accepted receipts and 5,000 queued recipients at the durable
checkpoint; a new worker process then reached 10,000 unique accepted receipts
with zero queued/running/attention rows. Elapsed time was 20.7 seconds. This
was a transport trial without the sustained 100-session HTTP workload or a
database restart, so it does not replace the failed full component run.
Evidence is retained at `output/release/campaign-worker-transport.json`.

A later 15-second mixed HTTP smoke on the combined source made 23,344 requests
with zero errors and search/detail p95/p99 bounds of 125/200 ms. Browser
inspection then exposed unbounded local-demo customer directory/sidebar
consumers: 10,012 selector options and more than 10,000 buttons. Hosted mode
already selected the paged branch; local-demo mode has now been changed to
use it too. Browser checks measured 20 directory rows and 21 default sidebar
options on the same 10,012-profile shape, including out-of-page selection,
search and 390-pixel layout checks. This closes that consumer-bounds gap, not
the initial usable-page timing or production-capacity gates.

The next candidate adds the promotion preview to the steady/burst mix; all 15
capacity module tests pass, including expired keep-alive handling with loopback
access. Its built 15-second HTTP rehearsal passed with 8,232 requests and zero
errors. This seven-operation mix differs from the earlier six-operation smokes,
so request totals are not a like-for-like throughput comparison. A full rerun is
still required. The planner SQL verifier also now waits for process `close`
before asserting the concurrent loser stderr; no CAS assertions were weakened.
