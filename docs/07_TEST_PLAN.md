# 07 — Acceptance tests

## Ranking freshness UI verification — 2026-10-29

Recommendation cards record a browser-observed check time only after a successful,
customer-scoped response. Pending reads show checking; failed reads retain the
last verified recommendations and time as a snapshot. Other cached customer cards
are dated snapshots. An initial failed or unfinished read invents no check time.

The original page reproduced the held-response bug by keeping its "Current ranked
edit" label. Twelve focused page/hook tests pass with the fix, including pending,
failure/retry, unchanged historical timestamps, late customer/role responses,
A-to-B-to-A selection, StrictMode cleanup, hidden-tab behavior and one current
in-flight request. The five-second refresh remains unchanged. Node 24 full suite:
1,450 passed, 109 skipped; production build and typecheck pass. This UI verification
used mounted components and controlled reads; no primary browser, database, model,
message or provider action was performed.

## Local external-agent feedback verification — 2026-10-29

Fresh local A2A recommendations use the customer's persisted likes/dislikes. The
official SDK regression covers full-catalog positive anchors, budget/stock candidate
filtering, all-disliked empty results, current feedback on checkpoint resume, safe
public rationales, failed storage/configuration and unchanged hosted behavior.
Committed task reads and same-message replay preserve their original snapshot.

Node 24 verification: 1,410 tests passed, 109 skipped; production build and
typecheck passed. The opt-in real HTTP/PostgREST/PostgreSQL test passed separately:
customer portal dislike -> saved feedback -> checkpoint resume -> persisted A2A
result -> unchanged historical replay after later votes. No order or consent was
created. Its randomly named disposable database and loopback processes were removed.

`node scripts/verify-local-a2a-feedback.mjs --confirm-disposable-database` passed
canonical SQL regression checks and six two-connection rounds: both customer-lock
orders, first-ever and changed negative votes, and an old repeatable-read snapshot.
Removing the isolation guard only inside the disposable database reproduced an
incorrect old-snapshot completion; restoring the guarded owner rejected it. The
suite also checks service-only access, current consent, cross-customer isolation,
response/price/budget/stock/uniqueness invariants, empty results, reinstall, unchanged
replay fingerprints and no completion side effects on rejected proposals.

To repeat the combined HTTP test with local PostgreSQL on port 54329 and PostgREST
available, run `AMBASSADORS_A2A_FEEDBACK_LIVE=true npx vitest run tests/server/a2a-feedback-live.test.ts`.
Both database checks create only new random test databases and drop only their own
database. No hosted migration or real provider was exercised.

## Local MVP verification — 2026-10-28

Two complete HTTP rehearsals against isolated local PostgreSQL/PostgREST passed from fresh seeds, followed by a full browser walkthrough using the six guided steps. Each produced two receipt-backed simulated orders, one escalation, and one approved automatic reuse. The browser verified explicit customer consent, persisted operator evidence, separate manager approval, and matching dashboard outcomes. Layouts were checked at 375, 768, and 1440 pixels without document overflow. The scenario was reset afterward for presentation.

TypeScript and the Webpack production build pass. Unit tests pass; database suites without dedicated test URLs remain explicitly skipped. The live HTTP/SQL rehearsals establish the core persistence path. Public hosting, real messaging and a fresh official-client protocol smoke are outside this local verification.

## P0 end-to-end (must work twice from fresh seed)
- [ ] Campaign preview ranks items differently for Maya, Jordan, Priya, using explainable preferences.
- [ ] Clicking customer offer creates a run with proper customer ID and tool trace.
- [ ] Simulated purchase always requires explicit, correctly scoped consent.
- [ ] Purchase price comes from server catalog, not client.
- [ ] Out-of-stock online product creates `STORE_FULFILLMENT_RULE_MISSING` case with full context.
- [ ] Human resolution persists store, operator evidence, resulting order receipt, and elapsed operator time.
- [ ] Human trace produces a proposed playbook; proposal is not auto-active.
- [ ] Only manager approves playbook; must pass positive and negative tests.
- [ ] Approval persists six policy vectors and stages the exact revision without enabling execution.
- [ ] A separate Manager activation enables the same type of *authorized* action; reuse retains exact revision, digest, evaluation and rollout IDs.
- [ ] Stale actor/version/digest and conflicting activation are rejected without state changes; command replay returns the original receipt.
- [ ] Pause has no implicit fallback; explicit rollback restores only a previously active, evaluated lower revision.
- [ ] Rollout audit/target pages are bounded and tenant-scoped; Operator reads are permitted and rollout mutations are denied.
- [ ] Approved policy contents and evaluation/audit history are immutable; migration backfill rejects malformed legacy policy.
- [ ] Existing local databases apply pending migrations before final rollout overrides, preserving the same canonical checkout guards.
- [ ] Business dashboard metrics reflect newly created events; refreshing doesn't reset state.
- [ ] Action retries use idempotency; no duplicate orders, no double stock decrements.

## P1 protocols
- [ ] A2A Agent Card validates; official client can send a request to official server; unauthorized requests fail.
- [ ] MCP client can discover and call the allowed 2–3 tools from actual MCP server.
- [ ] External personal agent cannot read other customers' private history.

## P1 UI
- [ ] Desktop/mobile layout usable at 375, 768, 1440 widths.
- [ ] All buttons work or are plainly disabled with explanation.
- [ ] Loading/error/empty states; accessible labels and keyboard navigation.
- [ ] Identical metrics between run detail and dashboard aggregate.

## Negative scenarios
- No consent, product not found, insufficient stock everywhere, unauthorized operator, unapproved playbook, wrong tenant, replayed order, forged price, malformed agent request.

## Tests & commands
Run `npm run typecheck && npm run test && npm run build`. Test with Supabase seeded data. Save actual log output in PR; do not claim passing until run.

## Manual experience actor-bound recovery (C32)

Mount the real experience control against actual GET/POST handlers and local
session cookies, with only the RPC/provider-status transports mocked. Lose a
terminal Operator commit response, change only the cookie to Manager, and verify
recovery returns the actor-change denial without another enqueue or command.
Restore Operator and recover the exact body/key/receipt. Fresh actor mismatch
must persist no command; persona navigation and full remount must preserve the
original journal. A temporary definitive failure during recovery cannot clear an
unresolved original key. Server tests verify both actor directions, strict input,
and denial before transport inspection. No live provider is required.
Also mount before another tab stores its uncertain key, then submit from the
stale fresh-request button: adoption must preserve the original key after a
definitive failure and replay that exact request successfully after remount.

## Reply context follow-through (C33)

Verify that only an Operator with an exact customer/reply context receipt sees
the shared experience control. Context save, receipt reads and lost-response
recovery must never enqueue automatically. A verified receipt read after an
unconfirmed committed context save clears the stale error and enables the action
without repeating the save. Wrong-source evidence, held context, read failures,
active or unproven experience outcomes, Manager inspection and late customer
responses must stay safe. Explicit queueing uses the existing customer/actor/key
body; interrupted experience submission retains the existing recovery lifecycle.

## Effective recommendation preview (C34)

Use a profile of technical/olive and active customer memory of classic/navy.
With otherwise identical products/history/feedback/stock, the selected Operator
preview must match fresh execution order, scores and factors (B/C/D rather than
profile A/B/C). Cover independent fields, explicit empty overrides, missing or
inactive memory, purchase affinity, feedback, zero stock/budget and empty results.
Generic context and historical task artifacts must retain their prior semantics.

Run the canonical disposable verifier with its exact confirmation argument.
Check real service-only permissions, org/actor/customer consent, latest grant,
expiry/revocation/supersession, absent/disabled agent, bounded purchase history,
reinstall and READ ONLY calls with unchanged row fingerprints. Do not infer a
concurrency guarantee from a single-statement snapshot test.

Mounted UI checks must prove selected-Operator-only fetches, effective field
sources and explicit None values, no profile fallback as an agent preview,
validated timestamps, pending/error snapshots, stale-scope rejection and no
overlapping/hidden-tab polling. Automatic preview rendering must not call the
legacy brain/task/surface/reasoning/outreach chain. Explicit inspection retains
historical access; closing or changing scope stops its polling and late chains.
Mount the real delivery panel with an unmanaged legacy task, dispatch a held send
and close inspection. Start experience must remain disabled until that request
settles. New customer/role delivery controls must remain blocked too, and the old
completion must not paint its receipt into the new scope.
Cover Next.js's normalized localhost request URL with a configured 127.0.0.1
browser Host, while denying a public request URL even with a forged loopback Host.

## Customer Telegram promotion pause (C35)

Verify one Pause recommendations control on the first visible card for an
active verified customer-linked contact. Shared-demo and unavailable contacts
must omit it. Three cards with feedback and More options must fit 48 components;
each card remains within seven callbacks, four rows and two buttons per row.
The generic shopping action endpoint must reject this Telegram-only action.

Use a genuine registered signed handle and exact accepted child/message. Require
private nonbot sender identity, current contact ID/revision/purpose, bot/chat
binding and customer consent. Deny changed, expired, unaccepted and wrong-source
evidence, including shared-demo contacts. Pause alone lasts 30 days; shopping
controls retain the one-hour/session bound. Test day two, deadline boundaries,
action/expiry MAC tampering and SQL registration limits independently.

Canonical disposable SQL checks must prove proactive becomes transactional once,
while transactional and none remain unchanged. Replays with different callback
IDs recover the same immutable source receipt, including after storefront
re-enable. Verify simultaneous presses, both storefront update orderings, contact
replacement/revocation and rejection of older-snapshot isolation. Acknowledge
failure must not repeat the saved write. Preserve profile fields, contact purpose,
consent, memory grants, purchases and the canonical single preference-change event.

Pause dispatch must finish before generic principal/task/model/send processing.
Existing promotional guards must deny later work after pause, while transactional
order updates remain eligible and none stays blocked. Do not claim that an
already-accepted provider effect was retracted. Use mocked transports and a fresh
disposable database; no phone delivery or new customer grant is needed.

## Transactional shipment-delay update (C36)

Run the canonical report RPC with a receipt-backed completed order. The first
new case must atomically create one delay job; concurrent reports, exact replay
and another key for that same case must create none. Reinstall and existing
historical cases cause no backfill. Forced report audit/receipt failure rolls
case/job/event back together. Protect the original report fact while allowing
normal offer version changes; later offer proposals must not invalidate a notice.

Transactional and proactive customers receive only the deterministic delay
text through the original contact. None, revoked consent/contact, changed bot,
disabled transport and invalid source facts block effects. Promotional offers
retain their proactive and manager-approval requirements. Unknown job kinds must
invoke no recommendation task or model. Purchase dispatch replays must exclude
later delay jobs sharing their purchase receipt.

Verify real two-connection report/reservation/settlement ordering, lease fencing,
late exact provider acceptance after cancellation or lease loss, restart recovery,
and refusal/unknown outcomes without a second send. READ COMMITTED is required
for fresh authorization/reservation; recording known historical acceptance does
not require a live lease. Accepted proof must be reconciled before current policy.

Replies to exact accepted delay-message evidence must enter the correct customer
inbox with receipt/case provenance, even after wrapper cancellation. Deny unknown,
unaccepted, ambiguous, wrong-bot/chat/sender and changed-contact sources. Existing
operator replies must retain the exact saved incoming thread and transactional
policy. Verify new source/job labels, report provenance and unchanged role/action
guards in mounted UI tests. Use mocked providers and a fresh disposable database;
no real delay report, phone send or new customer grant is needed.

## Recovery order source selection (C37)

Mount the actual recovery panel with blended history whose first item is a
merchant-reported purchase fact. Only explicit ambassadors_checkout and legacy
source-omitted orders may appear, become the default, survive refresh selection
or pass the report submission guard. Merchant-only history must show an eligible
order empty state while retained cases remain inspectable. A forged/stale select
value or refresh changing the selected order's source cannot post that fact UUID.
Keep existing role and late-customer-response guards; the server's canonical
order/action-receipt/run requirements remain unchanged.

## Merchant shipment-delay ingress (C38)

Use the actual authenticated route with strict four-field input and canonical
disposable storage. Unknown purchase facts return retryable 409 with no writes;
recording order.completed allows the same original delay payload to succeed.
Race purchase arrival and competing delay events through separate connections.
Exact replay, second-ID duplicate and changed timestamp must preserve one logical
delay/decision/deadline. Cover future, before-purchase and valid stale events,
millisecond normalization, altered replay and atomic audit failure rollback.

The new plain merchant notice permits transactional preferences, blocks none or
withdrawn consent, and remains bound to the original contact/bot. Exercise flags,
relink, preference changes, READ COMMITTED guards, reservation ownership, restart,
late acceptance after lease/deadline changes, and unknown outcomes without resend.
No canonical commerce, inventory, consent, memory, task/model or brain/feedback
revision may change. Purchase-event replay must still return only its original
two notification IDs after a delay exists. Verify private grants, reset and
reinstall without backfill.

Accepted merchant delay replies use the reservation/logical-delay source, exact
bot/chat/message/contact and existing operator thread. Test cross-source and
customer denials, ambiguous/unaccepted messages and wrapper state independence.
Mounted staff views must distinguish delay receipts from purchase outcomes,
handle independently bounded missing/orphan records honestly, preserve known
acceptance when ingestion is off, reject cross-customer nested source data, and
expose only the four-field setup example to Managers. No live cloud Zap, public
tunnel or Telegram delivery is needed for these checks.

## Request-only fresh recommendations (C39)

Verify the first linked product card replaces its short refresh control with a
separately signed 30-day request. Preserve shared-demo and legacy controls, the
one-hour shopping expiry, component/keyboard budgets and 64-byte packet limit.
Private non-bot sender/chat equality, exact accepted message, bot/contact revision,
registered source, MAC and deadline must all bind before intake. Generic shopping
and web dispatch cannot use the new request action as purchase authority.

After the old task expires, consume using current feedback/brain/memory state.
Paused/none, consent withdrawal, inactive agent and changed contact deny new
work. Same-handle replay across context changes, concurrent callback delivery,
changed callback/update fingerprints and lost acknowledgments preserve one saved
command and fixed deadline. Concurrent distinct handles admit at most one new
origin request; a blocked handle remains unused. Legacy uniqueness and behavior
must remain independent. Read the clock after customer lock waits.

Manager release must be role/customer/version/idempotency bound, limited to a
new-origin needs_attention request with no live lease, and append a disposition
without retrying or sending. Race release with worker claims and new admission.
Disposed commands cannot resume effects, but late accepted evidence must remain
recordable and reconcile before policy. Retain the original uncertainty, consumed
handle and human follow-up path. Cover old SQL upgrade, reinstall/reset ownership,
private ACLs, client response binding, Manager-only UI and stale polling results.
Use two connections to establish an old REPEATABLE READ snapshot, commit exact
provider evidence elsewhere and deny fresh release in that old snapshot. Exact
already-committed disposition replay remains readable under that isolation.

## Global blocked-request handoff (C40)

Prove that unknown, acknowledged-unknown and confirmed-failed fresh requests
blocking admission all appear in the separate blocked_requests filter. Count
before the 50-row limit; seed more than 50 older unrelated records so All activity
cannot accidentally satisfy discovery. Scope count, total and rows consistently.
Include a live lease in discovery with release disabled. Legacy refreshes and
other sources have no fresh-request release metadata or eligibility.

Release and phase acknowledgment remain independent. Release removes only blocked
filter membership; uncertainty remains in its existing review filter until
separate acknowledgment or outcome proof. Exact late accepted evidence wins in
the read projection before wrapper reconciliation, retains the disposition and
disables release. Preserve raw worker-health counts. Verify true pre-C40 projection
upgrade, reinstall without data changes, private grants and canonical reset.

Mounted global UI tests must inspect customer B while workspace customer A is
selected, release only B with its exact version/key, and retain the original
request across uncertain responses and scope changes. Reject nested foreign
disposition metadata. Fence old polls and late selected-source/persona responses;
fetch canonical projection after mutation rather than replacing it with a
historical command receipt. Keep acknowledgment and release journals separate.
Show an absent older-server blocked count as unavailable, never zero.

## Independent workflow dispatch (C41)

Spawn the real worker against an isolated HTTP server with fake credentials and
an explicit sanitized environment. Hold recommendation dispatch open and require
new customer-reply and merchant requests after that hold starts. The old serial
source must fail for missing progress rather than an external setup error.

Exercise all reply-flag combinations, one observed in-flight dispatch per queue,
four/five aggregate bounds, independent two-second idle/error cooldowns and
immediate processed continuation. Complete requests out of order and verify the
coherent completion-sequence/last-dispatch heartbeat snapshot. Keep existing
timeout and finite error classification tests.

Stop during the initial heartbeat, cooldowns and several active requests. Verify
no subsequent dispatch, abort all held requests and interrupt cooldown waits. Hold
a periodic heartbeat through shutdown; the final stopped request follows its
completion and no periodic request follows. Unexpected loop failure must stop
sibling loops and preserve unsuccessful exit for supervision. All subprocess
tests must join/kill children and close server connections in finally cleanup.
Do not infer server/provider concurrency bounds from client abort observations.

## Transactional dispatch lanes (C42)

Use canonical disposable storage and a true pinned pre-C42 upgrade. Cover every
workflow kind, empty/invalid/null lane calls, unchanged generic selection and
recovery, and service-only grants. Hash all opposite-lane rows and events before
and after transactional claims, including unbound queued rows, expired leases,
ambiguous effects, checked-at fields and late accepted proof. Test both lane
directions. Reinstall must preserve active lease bindings and saved receipts.

Race opposite-lane claims through separate database connections and prove an
unrelated transactional claim proceeds while a recommendation claim lock is held.
Race generic/lane and same-lane calls to prove no duplicate live lease. Preserve
accepted evidence before withdrawn policy, safe resume, original effect keys and
unknown-outcome blocking without providers.

Processor tests reject invalid requested lanes and wrong-lane or changed-source
claim responses before effects; transactional lanes never call task/model/cards.
Route tests keep old dispatch shapes and validate four fixed new selectors under
the existing auth, strict query and origin boundaries. Hold both recommendation
HTTP lanes while requiring new same-family transactional requests. Schedule six
or seven lane loops with no generic family loops, preserving C41 lifecycle tests.

Round-trip all legacy/new heartbeat identities and retain exactly five raw queue
aggregates with unchanged counts. UI tests show distinct lane labels while
preserving aggregate rows and explaining their relationship. No model/provider
concurrency or general latency guarantee follows from these observations.

## Dew Edit accelerator scenario — 2026-10-31

Final local implementation: 2,118 tests passed, 109 environment-dependent skips;
production build and typecheck passed. Three complete fresh-seed HTTP/database
rehearsals passed, followed by a clean skincare-only reset. Authenticated beauty
ingress, exact replay/stale/conflict handling, SQL entitlement withdrawal and
window checks, UI consent and locked access were verified separately. Actual
browser checks covered 375/768/1440 widths. See `docs/24_SKINCARE_DEMO.md` for
commands, outcomes and open presentation gates. No real provider delivery or
backup video is established by these checks.

## C48: persistent relationship care observer

Verify the canonical SQL decision policy through newly created disposable local
databases. A purchase before the care window waits; a supported unresolved issue
creates one source-grounded proposal; reviewed recovery waiting on a customer
waits; eligible seven-day purchases can propose a check-in only with proactive
permission and no open issue. Missing or truncated evidence must fail closed.

Exercise stable fingerprints, source revisions, obsolete pending proposals,
repeat observations, exact-key replay after a lost response, conflicting keys,
simultaneous due workers, idle ticks, and separate-process restart using the same
saved objective/wake. Verify pause/resume/stop, deadline, evaluation exhaustion,
withdrawn consent and unsupported/foreign principals. Every scenario must assert
zero model/provider calls, extra purchases and granted commercial authority.

Mounted staff UI tests cover scoped loading, delayed foreign responses, server
actor-change fences, receipt identity, exact uncertain-command recovery after
remount, and read polling without automatic mutations. Review/dismissal must
never appear as customer contact or operational resolution. Show a configured
scheduler separately from a recent persisted worker check. A browser-width check
verifies the relationship panel and expandable source evidence.

## C49: bounded model planning and exact outcome accounting

Verify canonical second-candidate selection before care proposal insertion,
priority-bound capability references, urgent-wait denial, exact stored raw-output
binding, mode/consent/source/epoch fences and immutable known usage. Count and
generation must share one input/schema. Assert four-attempt/request caps and
known+reserved token/cost accounting for valid, invalid, partial, failed and
unknown outcomes. Never repeat a started generation after response loss.

Exercise actual SDK transport with malformed outputs while preserving metadata,
zero/overlimit count responses, bounded body reads, and no SDK retries. Two fresh
disposable SQL trials must prove phase recovery, concurrent reservation, real
worker restart and lost-response safety. Mounted UI tests require Manager-only
mode changes, exact actor/key/mode receipt recovery after runtime disablement,
separate model/policy attribution and deterministic fallback, stale review guards
and unknown-result controls. Display time zones across the repeated DST hour.

Provider interoperability is separate: the retained immutable live intent
permitted exactly one count and generation against a newly created disposable
fixture. Its saved receipt proves actual provider usage/application; it is not
Next.js authentication proof. The production UI separately enabled Maya's mode
and correctly used zero model requests when no new eligible action existed.
See `docs/29_MODEL_PLANNING.md` for exact results and boundaries.

## C50: reviewed knowledge and exact retrieval provenance

Prove role-bound note proposal/correction/review/retraction with immutable
receipts, exact uncertain-command recovery, required expiry and source revisions.
A pending or rejected correction must not remove the old current revision;
approval swaps it atomically. Expired/retracted knowledge must never resurrect
older context. Filter pending/active discovery before page limits.

Exercise actual retrieval input through the C49 processor/SDK with fake provider
transport and fresh canonical SQL. Check customer/tenant isolation, private-memory
canaries, consent withdrawal, malformed/foreign sources, source changes and
4,096-byte/seven-item bounds. Relevant corrections change semantic fingerprints;
drafts, unrelated notes and read times do not spend model turns. Preserve known
provider usage after a source/knowledge race while denying application. Test
publication fences with separate connections and a fresh clock after waits.

Mounted UI tests distinguish current retrieval from the saved plan snapshot,
show provenance and context-only authority, and preserve actor/version/key
bindings across pending commands and role/customer changes. Run two clean
provider-free database trials and the production UI flow; verify retained
commerce fingerprints before and after upgrading the local app.

## C51: governed execution and outcome-driven replanning

Run two clean actual-worker journeys through canonical order → delay evidence →
care suggestion → Manager one-shot grant → brand-agent draft → separate Manager
offer approval → fresh customer consent → simulated purchase receipt → observer
wait. Prove no duplicate care while its exact linked offer awaits action, no
notification from draft preparation, and no unsupported claim about the original
shipment. Current and historical grant/offer/order receipts must remain distinct.

Exercise two workers, lost responses and process restart; exact authorization and
cancellation replay after disablement; immutable grant terms; stopped/paused/
expired objectives; consent, feedback, product, price, stock and VIP changes;
real lock waits in both orders against canonical recovery and control actions.
Known failures save a terminal result; later polls cannot repeat them. Context
corrections and model-mode changes must not silently revoke canonical authority.

Preserve legacy offer snapshots and apparel behavior. Standalone observer SQL
reinstall must not replace the installed exact-offer suppression predicate with
its optional-module placeholder. Verify old planner/knowledge harnesses against
the new SQL. Mounted UI checks include relevance, runtime-off explanations,
Manager-only exact-preview confirmation, historical unused cancellation, scoped
receipts and same-command recovery after remount. Real built-app browser proof
uses a new owned database and separate localhost origin, then removes only that
fixture. Recheck phone/display widths and retained commerce after upgrade.
