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

## Local browser readiness profile

On the administration candidate `d2dfb1a` (tree
`aed7532d48edc6ec88c80da3a31d4909f6fb3e7f`), five fresh-document customer
page reloads reached a verified ready DOM in **162, 143, 135, 137 and 135 ms**.
The Cua wall clock brackets reload, documented DOM locator waits and DOM
observation; these are upper bounds including automation overhead, with the
subsequent accessibility confirmation capture excluded. Ready means the
10,012-profile fixture has 20 rendered directory rows, `aria-busy=false`, 21
sidebar options with Maya selected, a visible Maya form and no context-loading
indicator. An immediate 43 ms observation with zero rows was explicitly rejected
as unready. A first protocol including native AX capture took 5,670 ms and was
inconclusive for app latency; it is retained rather than interpreted as a
comparable page measurement.

Profile: Apple M5 Pro, 48 GiB RAM, macOS 26.6.2, Codex in-app browser (engine
not reported), 1280×720 viewport, loopback network, no artificial throttling,
local fictional Operator auth and existing Maya selection. Browser assets and
server/database caches were warm; the document was reloaded each time. No
concurrent load was active during these browser trials. All five observations
are below the 2-second target on this profile only. Cold-cache, WAN, slower
devices, hosted Auth and simultaneous load remain unmeasured, so this does not
complete the production usability or capacity gate. Raw observations and both
controls: `output/release/team-access-candidate-evidence/browser-readiness.json`.

## Fourth CI run: full component workload completed

[CI 41837049175](https://github.com/ndalia/ambassadors/actions/runs/41837049175)
passed for PR head `3817922da72de21d7cfb97a27f27b0ff4ac1e4b1`, actual merge
`947f9eac2f93e6979a4b45abf20c81ba4d407d42`. The seven-operation workload
observed 1,800,222 ms against the unchanged 1,800,000 ms target. Both requested
60-second burst windows completed (61,831 and 61,674 ms), reaching 100 clients.
Across 357,131 requests, 313 failed: 311 HTTP 500 responses and two timeouts,
**0.08764%**, below the unchanged 0.1% threshold. None were excluded. The raw
report has no per-error timestamps, so it cannot establish that every 500 was
caused by the controlled restart. Search/detail p95/p99 bounds were **300/500
ms**, within the 500/1,500 ms targets; peak observed DB connections were nine.

The adjoin proof retained one order/run/case for ten duplicate simulated
purchases, one completion for two competing stock attempts with zero oversell,
and 10,000 distinct fake recipient acceptances with zero queued/running/attention
rows. It reached a durable 5,000-acceptance checkpoint, restarted the worker and
database, recovered API access in 2,827 ms and preserved admitted work. A
subsequent independent restart/backup/restore drill preserved fixture counts
and the exact mock replay receipt in a separate owned database. No real money
or live message delivery occurred. Unit/UI: 2,941 passed, 131 optional skips;
required SQL: 47 passed with zero skips.

Linux resource observations used two logical CPUs and about 7.75 GiB host RAM.
Peak observed PostgreSQL CPU was 98.2% of one core. Peak summed process RSS was
about 1.63 GiB, including shared mappings; it is not unique physical usage or a
hosted compute-sizing result. The report correctly remains
`MEASURED_WITH_GAPS` / `NOT_PRODUCTION_CAPACITY`: hosted/cloud cost, realistic
browser/network profiles and other roadmap gates remain open. The newer team
access and merchant-source changes require their own exact-head CI.

Raw evidence: `output/capacity-http/full-ci-41837049175-capacity-http.json`;
source-bound manifest, SQL/unit and recovery evidence are retained under
`output/release/full-ci-41837049175/`. Earlier failed reports remain retained.

## Later administration CI: short promotion timeouts

[CI 41844253862](https://github.com/ndalia/ambassadors/actions/runs/41844253862),
head `b3f6bdf`, actual merge `35677edfec22e33493579a62bef28b274c5aeebf`,
passed its 48 SQL gates and build, then failed the 15-second HTTP smoke. Two
of 1,924 requests timed out at the unchanged 5-second limit, both promotion
previews (0.10395%); no failures were excluded. Promotion p95/p99 bounds were
2,000/5,000 ms. This runner reported two AMD EPYC 7763 logical CPUs, different
from the prior full run's EPYC 9V45 profile, so the two runs are not controlled
performance comparisons.

Read-only investigation found no new context-lock or inventory-order defect.
Audience preparation still made five parallel exact-count requests over the
10k fixture for every preview. The repair replaces them with one service-only
SQL aggregate and one customer scan, preserving every VIP, segment, consent and
launch-window predicate. Behavioral 10k SQL/ACL/boundary checks pass; a fresh
combined CI is required to determine its load effect. Deadlines and acceptance
thresholds remain unchanged. Raw failure:
`output/capacity-http/failed-team-ci-41844253862-capacity-http.json`.

## Current administration/source CI: full error-rate gate missed

[CI 41854734368](https://github.com/ndalia/ambassadors/actions/runs/41854734368),
PR head `7fe706d5abc0b7181b28eeb887a6bb043ba27161`, actual merge
`8083474192f71c61ebbdda3c870cd40af00339d5`, passed typecheck, unit/UI, all
50 required SQL checks, build and the short HTTP/restart/restore rehearsal.
The full component workload then failed the unchanged error-rate gate:
**379 / 330,016 requests, 0.11484%**, against **<0.1%**. All 362 HTTP 500
responses and 17 timeouts remain counted; no requests were cancelled.

The run observed 1,800,179 ms, completed both 60-second 100-client bursts
(60,894 and 60,910 ms), and met search/detail p95/p99 bounds of 400/600 ms.
It preserved the purchase/stock invariants and 10,000 unique fake acceptance
receipts, with zero queued/running/attention rows. The controlled worker and
database restart retained the 5,000-receipt checkpoint and recovered API access
in 3,737 ms. Because the error assertion stops the parent harness, this long
run did not reach its subsequent independent backup/restore drill or final
release manifest; the separate short rehearsal did pass those checks.

This runner used two AMD EPYC 7763 logical CPUs and about 7.75 GiB host RAM;
PostgreSQL peak CPU was 112.7% of one core and nine DB connections were observed.
Cloud cost remains unmeasured. The report remains `MEASURED_WITH_GAPS` /
`NOT_PRODUCTION_CAPACITY`, with an explicitly failed acceptance gate.

The report lacks per-request timestamps, so it cannot establish which failures
coincided with the injected restart. The next diagnostic revision retains
timestamped request samples, complete per-second error counts and restart
boundaries, plus opt-in sanitized upstream error codes from the owned test
proxy. Timestamp/code collection itself does not retry, exclude or reclassify
failed requests, change deadlines or relax thresholds. Causation remains open
until that evidence is collected. The upstream log covers the entire owned
HTTP rehearsal, including negative probes before the capacity workload; use
its timestamps and scope rather than equating its total with API failures.

A separate limited resilience change uses the official SDK's GET mode for
three audited `STABLE` read RPCs: customer pages, case triage and audience counts
with valid launch dates. Optional null arguments are omitted to retain their
SQL defaults; audience requests with required null launch arguments stay POST.
Mutation and volatile RPCs remain POST. This lets the SDK's existing read retry
policy apply and enforces a read-only database transaction. It is not a claim
that the full error-rate failure is repaired; the next source-bound workload is
the verification authority.

Raw failure: `output/capacity-http/failed-full-ci-41854734368-capacity-http.json`.
The retained unit/SQL/short-recovery reports are under
`output/release/failed-full-ci-41854734368/`. The earlier successful run remains
associated only with its own source revision.

## Customer-controls checkpoint: full component CI passed

[CI 41892295027](https://github.com/ndalia/ambassadors/actions/runs/41892295027)
passed for PR head `cd5397da4debfb06ad66de432c0c1e35093afc79`; the tested
synthetic merge was `e07291fc4bd15e143d9e352eb6807c3d9099be91` and tracked-file
hash `80b14789836aa24c7f63ed36b4b8f7d1ff95c90503dd70792736aa01dfe91205`.
[PR 105](https://github.com/ndalia/ambassadors/pull/105) was subsequently merged
as `f4d0da9aa90d950af1941eb0783c76b5fc29f4f3`. Post-merge CI is a separate run.

The workload observed **1,803,997 ms** and **418,535 requests**: 418,190
successful, 344 HTTP 500s, one timeout and zero cancellations. All **345 errors
(0.08243%)** remain counted, below the unchanged <0.1% threshold. Search/detail
p95/p99 bounds were **300/500 ms**. Both 100-client bursts exceeded 60 seconds
(61,080 and 61,074 ms). The fake campaign retained **10,000 distinct acceptance
receipts**, with zero queued/running/attention rows. Purchase replay and
competing-stock invariants passed without real commerce.

The controlled restart began at 19:14:44.083Z and recovered API access in
3,297 ms, preserving the durable 5,000-acceptance checkpoint. Complete error
windows place HTTP 500 request starts in 19:14:43–46Z, with retained samples
completing during the restart interval. This supports restart correlation;
the timeout at 19:12:38Z predates that restart and is not attributed to it.
The separate owned backup/restore proof completed in 1,827 ms and preserved
fixture counts and the canonical replay receipt. It is not hosted recovery.

The runner had two AMD EPYC 9V74 logical CPUs and about 7.75 GiB host RAM.
Peak observed PostgreSQL CPU was 105.6% of one core, peak summed process RSS
about 1.69 GB including shared mappings, and nine DB connections were observed.
The runner differs from earlier runs; this is not a controlled speedup claim.
Cloud cost, hosted Auth/network, realistic initial-page timing and production
sizing remain unmeasured. The result remains `MEASURED_WITH_GAPS` /
`NOT_PRODUCTION_CAPACITY`.

Raw report: `output/capacity-http/full-ci-41892295027-capacity-http.json`.
Source-bound manifests and check/recovery reports:
`output/release/full-ci-41892295027/`. The subsequent SMS worker and read
optimizations have separate commits and verification; this result is not
silently reassigned to them.
