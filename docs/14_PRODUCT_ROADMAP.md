# Product-building loop

The working demo has customer context, guarded commerce, real Telegram cards, optional OpenAI explanations and a human resolution loop. Product development now focuses on completing those lifecycles through interruptions, customer choices and operational review.

## Cycle 1 — Durable purchase follow-through

A committed commerce receipt atomically creates one decision per purchase workflow. Checkout returns independently of model/provider latency. A separate bounded worker claims jobs, preserves checkpoints, and rechecks current contact policy before effects. Staff can inspect the source order, current step, attempts, safe events and provider receipt. Ambiguous provider work needs attention and never automatically resends.

Acceptance: worker stopped during purchase, process restart, concurrent claims, operator-completed order, stale-worker fencing, policy withdrawal before delivery, ambiguous send, and foreign-customer access. Verify SQL records, API results and visible UI agree.

Verified locally on 2026-10-28: checkout completed with the worker paused; both queued decisions survived storefront refresh. Resuming produced one accepted confirmation, one saved ready model result and one accepted introduction with three accepted product cards, all on attempt one. Killing the idle worker caused the launcher to replace it while the app remained healthy; receipt counts did not change. SQL rollback regression covers the operator completion path, fencing, policy/flag changes and ambiguous outcomes; a two-process database check demonstrated distinct concurrent claims. The combined suite passed 700 tests with 107 environment-dependent skips, plus typecheck and production build. A separate clean-database bootstrap attempt could not start PostgreSQL because the local system had exhausted PostgreSQL shared-memory allocation capacity, including with an escalated disposable PostgreSQL 17 attempt; no live database was reset.

## Cycle 2 — Customer-owned channel identity

Replace the single configured demo recipient with explicit verified customer-to-chat bindings. Persist contact purpose, revision and revocation; bind queued sends to a contact revision and recheck before delivery. Provide connect, inspect and unlink flows with no secrets in the browser or event log.

Acceptance: two customer bindings route to distinct verified conversations, relinking/unlinking invalidates old queued work, forged/expired linking challenges fail, and shared demo-chat behavior remains explicit and bounded.

Verified locally on 2026-10-28: the private schema installs twice; four rollback-only SQL groups pass for linking, workflow authorization, actual parent/child reservations and callbacks, and durable jobs. The Node 24 suite passes 726 tests with 108 environment-dependent skips; typecheck and production build pass. Mounted UI tests reproduce StrictMode and lost-response recovery. In the running storefront, Priya's connection purpose was narrowed and restored, and Alex did not inherit the shared recipient. The user completed Alex's real private `/start` proof and browser confirmation; the stored contact is active and verified. Alex's existing transactional-only message preference remained unchanged. Connecting created no new workflow jobs or outgoing messages. Distinct destination routing and stale binding denial are covered with synthetic contacts; two live customer conversations were not exercised.

## Cycle 3 — Complete support recovery

Turn shipment recovery from a preview into an order-bound case: explicit delay event, matching alternatives, versioned manager decision, durable notification, fresh customer purchase consent, and a discounted simulated purchase receipt. Start with one same-color product, a fixed ten-percent offer, quantity one and online fulfillment. Revalidate price, stock, budget and contact permission; edits invalidate approval. The promotional offer requires proactive contact permission and the customer explicitly approves its final price.

Acceptance: create/replay delay event for an explicit completed order, approve/reject only as a separate manager, concurrent/stale decisions, price or inventory changes, revoked contact/consent, idempotent discounted checkout and evidence-backed case closure. Approved offer pricing must be resolved inside canonical commerce from the consent binding; never alter catalog prices or trust caller-supplied discounts.

Verified locally on 2026-10-28: Maya's completed cream cardigan order produced a cream trench offer; manager approval generated one Telegram acceptance receipt, and the storefront completed a fresh-consent purchase at $115.20 while catalog price stayed $128. Alex's olive vest produced an olive overshirt offer at $88.20. His transactional-only preference suppressed the proactive offer and personalized follow-up while preserving the order confirmation. Two real database sessions raced separate consents for Alex's offer: one checkout committed, the other was denied, one stock unit was consumed, and replay returned the original receipt. The resulting fictional orders are retained for inspection. The Node 24 suite passed 761 tests with 108 environment-dependent skips; typecheck and production build passed. Recovery commerce, notification, durable-job and Telegram contact rollback regressions passed against the running database, and the private schema installed twice. Astra reviewed the final implementation and fixes. Clean-cluster bootstrap remains blocked by local PostgreSQL shared-memory allocation capacity; hosted GitHub CI remains blocked by account runner availability.

## Cycle 4 — Customer replies with accountable review

Record private Telegram text replies against the exact accepted outgoing message, not the current dashboard selection or a shared chat's guessed identity. Show a separate customer-replies inbox with immutable text, source receipt, explicit operator review/resolution and audit. Keep customer-context edits separate and intentional; do not automatically extract preferences or change contact permission.

Acceptance: duplicate updates/messages, shared-chat attribution, revoked contact, ambiguous/unknown source, group or non-text messages, source-message acceptance after partial card failure, intake failure before cursor advancement, stale or repeated operator review and safe cross-customer UI transitions.

Verified locally on 2026-10-28: the user sent a real threaded Telegram reply to Alex's order confirmation. It appeared under Alex with the correct order reference, then UI review and resolution persisted versions two and three, three audit records and two replay receipts. Opening customer context selected Alex; his existing olive/weekend-trip preferences and transactional-only messaging were preserved. Unthreaded messages were intentionally unassigned. The private schema installed repeatedly and the rollback SQL regression passed, including contact withdrawal, attribution, deduplication, CAS and reset ownership of private replay content. Full Node 24 tests passed 781 with 108 environment-dependent skips; typecheck and production build passed. Astra independently reviewed the implementation. Fixed aggregate intake diagnostics contain no message text or identifiers.

## Cycle 5 — Zapier customer updates

Use Zapier as the integration layer. The first requested event is a customer update that changes saved preferences and current recommendations. Authenticate the connection, map the exact customer, preserve consent and message choices, deduplicate events, reject changed replays and stale updates, and expose an applied receipt. Start with an existing customer and explicit preference fields; broader commerce imports and external actions need their own contracts.

Verified locally on 2026-10-28: an authenticated HTTP event updated fictional Alex's styles, colors and budget; his top recommendation changed from the charcoal hoodie to the olive Utility Trouser. Notes, consent and transactional-only messaging were preserved, with one brain/profile revision bump and no new workflow jobs. Exact replay returned its receipt; changed replay was denied; stale and conflicting events were recorded without applying. An actual open editor retained its draft during a source update, blocked stale saving, then explicitly reloaded the latest context. A same-size event also verified accepted no-op semantics. SQL installed twice and the rollback regression passed. Two real database sessions demonstrated both first-profile writer blocking orders; all four preference transactions rolled back and the nonce fixture was removed. This proves lock ordering, not a committed concurrent race; separate SQL checks cover committed serial outcomes. The full Node 24 suite passed 801 tests with 108 environment-dependent skips; typecheck and production build passed. Astra reviewed the backend and UI. Browser assets contained none of the configured Telegram, OpenAI or integration tokens. No cloud Zap was configured or delivered.

## Cycle 6 — Operator responses in Telegram

The next requested loop is a human operator sending a support response from the customer-replies inbox. Derive the destination from the incoming message's current verified contact, queue the exact human-authored response, preserve provider acceptance evidence, and correlate the customer's next reply. Keep messaging permission, profile changes and case resolution independent. Unknown send outcomes must block automatic retries and fresh-key duplicate sends.

Verified locally on 2026-10-28: the Operator queued a support acknowledgment against Alex's resolved incoming turn. The saved text and queued state survived page reload with the worker paused. Two real database sessions demonstrated one held claim/reservation and no competing claim; both transactions rolled back without changing the queued response. Resuming the worker produced one accepted Telegram response on attempt one, with one reservation and one acceptance record and verified chat/reply target. The incoming review remained resolved and no preferences changed. SQL installed twice; both the new lifecycle regression and prior customer-reply regression passed. Full Node 24 tests passed 826 with 108 environment-dependent skips; typecheck and production build passed. Astra found and rechecked the global Telegram-disable guard, which now prevents claim and send when off.

Live return verified on 2026-10-29: the user replied to that acknowledgment from Telegram. The new open turn appeared under Alex in the operator inbox, linked to the exact accepted operator response and original incoming turn, with the current contact revision and one intake receipt. It remains open for human review; verification sent no additional message and changed no preferences.

## Cycle 7 — Measurable relationship operations

The dashboard's existing counters cover purchase attempts and fulfillment exceptions. Add a compact, receipt-backed view of sales, marketing and support outcomes, separating 24-hour activity from current pending work. Include new recovery purchases, incoming replies and accepted operator responses. Attention items must open the exact customer and incoming turn, including response issues on resolved turns. Correct legacy acceptance counters that rely on wrapper events and miss recovered provider receipts; label service elapsed estimates and purchase-only metrics accurately.

Acceptance: one consistent snapshot; distinct source IDs; receipt-backed completion and full-card acceptance; recovered acceptance without wrapper settlement; no duplicate-event inflation or time shift from extra recommendation cards; known terminal proof removed from uncertain backlog; disabled sending retains historical visibility; safe staff-only metadata; exact attention drill-down with stale-scope protection.

Verified locally on 2026-10-28: the live snapshot shows nine completed orders, four accepted promotions, six accepted follow-ups, two recovery purchases, one received/resolved incoming reply, one accepted operator response, and two open fulfillment cases. The dashboard leads with these relationship outcomes and separates current work from period totals. Actual attention navigation selected Jordan and his exact persisted case; a link from Jordan to Alex's resolved incoming turn selected Alex and its accepted response. A mismatched customer/reply link displayed no other turn, and manual navigation consumed the original target. Real-provider regressions reproduced and repaired slow customer lookups overriding newer selections. SQL regression also repaired delayed parent settlement shifting old card acceptance into the current period. The repeated schema install and rollback regression pass; full Node 24 tests passed 863 with 108 environment-dependent skips, plus typecheck and production build. Desktop and an actual 390px Chrome viewport were checked with no horizontal overflow; the temporary viewport/tab was restored/closed. Astra reviewed the source. No provider effects were triggered by outcome reads or drill-downs.

## Cycle 8 — Review uncertain sends without inventing delivery

Managers can record an immutable investigation of an uncertain operator response. The acknowledgment leaves provider outcome and sending authority unchanged. Reviewed uncertainty remains visible separately from actionable review, and late terminal provider evidence takes precedence in the staff view without changing the private worker state.

Verified locally on 2026-10-29: 878 tests passed with 108 environment-dependent skips, typecheck and production build passed, both private SQL installers ran twice, and operator-response plus outcomes rollback regressions passed. The real accepted Alex response remains accepted in the Manager view with no investigation action. Positive investigation, immutable replay, late acceptance/failure and stale-persona paths are covered by SQL and mounted UI tests; no ambiguous real provider send was induced. Astra reviewed the finished integration. PR #50 is merged. Hosted CI remains blocked before job startup by account runner availability.

## Cycle 9 — Keep expired fulfillment exceptions actionable

The customer storefront now shows the exact existing item, quantity and total for a pending store request. Explicit reapproval replaces an expired grant with a new fifteen-minute grant already bound to the original run. The old grant, order, case and run identities remain intact. Staff can read current approval state and open the exact customer confirmation, while final resolution waits for a fresh eligible approval. Changed prices, inconsistent bindings, reduced permission, policy limits and missing stock remain blocked.

Verified locally on 2026-10-29: the guarded installer ran twice and its rollback regression passed, including original-order canonical completion, exactly one stock decrement/receipt, structured operator learning and a separately approvable playbook. Real HTTP checks verified customer/staff read boundaries and rejected staff mutation, cross-customer/cross-origin actions, caller prices, missing confirmation and stale references without effects. Two actual database sessions demonstrated reapproval/reapproval and reapproval/resolution blocking; all four transactions rolled back and the existing Maya case stayed unchanged. This is lock-order proof, not a committed race claim. The actual customer UI showed Maya's pending $89 denim request, required its checkbox before enabling approval, and the Operator's final action waited for customer approval. No live renewal, fulfillment or message was performed during these UI checks. The current 390px customer viewport had no horizontal overflow; temporary viewport overrides were reset.

Final Node 24 verification passed 912 tests with 108 environment-dependent skips, typecheck and production build. A new regression reproduced a committed resolution with a lost response leaving the old case pending; authoritative queue/run reconciliation repairs it without another mutation. Other mounted regressions cover approval status, current-case gating, deferred case results, exact request recovery and queued refresh after a concurrent poll. Astra reviewed the API, SQL, concurrency harness and final UI fixes with no remaining material blocker.

## Cycle 10 — Explicit feedback improves personal ranking

Customers can save More like this, hide an exact product with Not for me, and Clear either choice. Positive similarity adds at most twelve points using a maximum across liked items; negative feedback does not infer disliked traits. The storefront, staff profile and first-party customer-agent tasks use the same feedback snapshot and deterministic transform, preserving their existing eligibility rules. Saved profile preferences, notes, messaging and purchase permission remain separate. Staff can inspect votes and the numeric contribution.

Verified locally on 2026-10-29: Maya's dislike removed the top Wide Leg Denim and promoted Straight Black Jeans; Clear restored the original ranking. Alex's hoodie like changed his top recommendation from Utility Trouser (45 baseline) to Heavyweight Hoodie (50 with twelve feedback points); the trousers scored 49 with four similarity points and shorts showed eight for shared color/style. The operator profile displayed the same feedback revision and score breakdown. Clear restored Alex's baseline too. Hashed before/after checks confirmed unchanged customer/profile data and no extra orders, jobs, model receipts or outgoing evidence; each customer had exactly two feedback and brain revision increments and no remaining current vote.

Guarded SQL installed twice. Feedback, related Telegram contact/reservation and durable-workflow rollback regressions passed. Two real sessions verified feedback/preference blocking in both orders, rolling back all four transactions and preserving profile, task and vote state; this does not claim a committed race. SQL and deferred provider tests prove feedback before final authorization denies stale recommendation calls. Already authorized/in-flight calls retain their real outcomes. Manual intro acceptance is now saved before later card reservation, and local tasks still honor feedback with purchase-history context disabled.

The offline fixture benchmark passes its six original cases, two counterfactuals and six new feedback checks. Full Node 24 tests passed 964 with 108 environment-dependent skips, plus typecheck and production build. A shared unknown-write classifier now retains original requests after structured internal errors across feedback, response, investigation and fulfillment approval; four mounted regressions reproduced the prior loss before the repair. No new model or outgoing provider calls were used for the live feedback checks. Legacy campaign/A2A ranking and Telegram-native feedback controls remain outside this slice.

## Recommendation consent compatibility repair

The final send guard must preserve canonical task semantics: memory-storage grants are optional. A consented customer can prepare recommendations with no memory grant, while a task bound to a grant must still match the current effective grant. A newly added non-null child requirement incorrectly blocked the existing no-memory flow. The corrected regression reproduced the failure against the running database before the one-line fix; after repair, repeated installation and feedback plus Telegram contact/reservation rollback regressions pass. Canonical no-memory cards are allowed, revoked non-null grants are denied, and feedback/brain/contact freshness checks remain intact. No live model or message was sent for this repair.

## Cycle 11 — Telegram feedback and customer-requested fresh edits

New Telegram product cards expose More like this, Not for me and Clear through source-bound signed callbacks. A vote updates the existing deterministic feedback layer and returns a callback acknowledgment; it does not generate another message or model call. Show updated picks is a separate explicit request that captures current context, feedback, optional memory consent and the exact proactive contact. The existing workflow worker processes a private refresh queue with stable task/model/delivery keys, leases and receipt-backed completion. Requests expire at the earlier of the signed card deadline or fifteen minutes, and repeated clicks cannot renew them.

The staff conversation view previews the actual card images, text and button rows and shows persisted refresh requests for the selected customer. It does not expose customer feedback controls or claim messages were read. Interrupted provider calls remain unconfirmed until existing model and complete card receipts establish acceptance; they are not blindly resent.

Verified locally on 2026-10-29: Node 24 tests passed 984 with 108 environment-dependent skips, typecheck and production build. The finalized SQL installed twice and its application regressions rolled back, covering callback ownership/replay, own-card continuation, stale context/contact rejection, exact model receipt binding, lease fencing, uncertain outcomes, expiry and historical acceptance after expiry/revocation. Two actual PostgreSQL sessions reproduced the old foreign-key lock cycle in an isolated nonce schema, then proved the compatible lock mode avoids it; both inserts rolled back, the schema was removed, and no application rows or providers were touched. Astra reviewed the final SQL, worker, API, UI and lock checker with no remaining blocker. The actual Agent Lab rendered the selected customer's empty refresh history. Fresh phone-button callbacks and an end-to-end refreshed Telegram card set still require live verification; no such provider verification is claimed for this slice.

## Cycle 11 follow-through — Live explanation and operator-state repairs

A real Maya experience created one ready model result and an accepted Telegram introduction plus three accepted product cards with signed feedback controls. Inspecting the result exposed a positional model-output defect: the denim card's prose named the next item. The provider format now binds each rationale to an opaque candidate reference, validates exact coverage and restores server-owned order and prices. The introduction uses that same bound top rationale. Known cross-product name mismatches fail closed, including overlapping catalog names. Historical ready results are preserved.

A genuinely fresh canonical Maya task verified the repaired format against live OpenAI: denim/navy wide-leg prose, black-jeans prose and minimal black-dress prose each matched its own canonical preview card. The model receipt was saved once; retrying the verification reused it. Preview verification created no further Telegram parent or child receipts. A separate fresh Jordan task produced charcoal hoodie, navy bomber and charcoal shorts previews with their own matching rationales. This proves two distinct new reasoning results, not a rewrite of the earlier send. Phone feedback and the customer-requested refreshed delivery remain pending a real button click.

The conversation page also needed to refresh its selected customer's current ranked context after phone feedback. Its current edit now updates independently of the previously accepted recommendation. A separate read-only accepted-task preview checks customer, task/version, context, feedback, model and delivery references; changed snapshots are unavailable rather than adopted as a new experience. Product details in that preview come from the current catalog. Original task storage and replay keys are untouched.

Final local verification passed 1,016 tests with 108 environment-dependent skips, plus production build and typecheck. Mounted tests cover selected-only polling, hidden tabs, non-overlapping reads, manual refresh, stale customer/role results and exact accepted-preview identity/content. Actual browser switching between Maya and Jordan showed the correct current/snapshot labels and distinct profile/feedback revisions. Astra reviewed the final provider and UI repairs with no remaining material blocker.

## Cycle 12 — Merchant purchases update the relationship through Zapier

The authenticated local order-event adapter records immutable merchant-reported purchase facts, separate from Ambassadors checkout authority. Exact event replay returns the original receipt, and an identical external order reuses its fact and notification decisions. New facts update recent purchase signals and invalidate existing agent recommendations once; profiles, inventory, canonical orders, commerce receipts and consent stay unchanged. Customer and staff histories label provenance, and imported fact IDs never enter canonical recovery or storefront order-workflow paths.

One atomic event records independent confirmation and personalized-follow-up decisions. Current transport readiness is supplied only by the server and captured at enqueue; disabling transport cannot defer an old promotional message until later enablement. Old events, disabled workflows, opt-out, order-updates-only preferences and changed contacts produce specific skipped outcomes. The fourth supervised queue uses existing canonical model/card services, stable keys, immutable source bindings, leases/fences and complete acceptance proof. Confirmation evidence also supports exact threaded reply attribution into the existing human inbox. No provider work occurs inside ingest.

Verified locally on 2026-10-29: two concurrent HTTP submissions of fictional Jordan's $74 hoodie event returned the same saved receipt, producing one fact/event and two jobs. His leading recommendation changed from the hoodie to the navy bomber; the prior task's send returned 409. The worker accepted one confirmation and one introduction with three required cards, backed by one ready model result, on attempt one. A separate fictional Alex $88 olive-trouser event changed his leading recommendation to the charcoal hoodie. His confirmation was accepted on attempt one while follow-up stayed skipped at attempt zero with PROMOTIONS_DISABLED, no task/model/delivery references and no increase in his model or recommendation-card counts. Both retained facts have explicit fictional external IDs.

Hashed before/after checks confirmed unchanged customer/profile data, inventory, canonical orders, commerce receipts and consent. Real HTTP rejected missing/incorrect credentials, browser origins, caller-owned authority fields, changed replay and customer/anonymous source access. Disabled ingest was tested before enabling the existing private local configuration. Actual 607px operator views showed the two accepted Jordan outcomes and Alex's accepted/skipped contrast, with reported history separately labeled. Fresh phone feedback on Jordan's cards and a real reply to the new merchant confirmation are not yet verified; rollback SQL covers their source bindings. No cloud Zap was configured.

The guarded installer ran twice and merchant plus related inbox/contact/workflow/ranking/feedback regressions passed with all fixtures rolled back. Final tests passed 1,050 with 108 environment-dependent skips, typecheck and production build. Startup tests verify installer ordering and separate capability propagation. Astra reviewed SQL, worker effects, UI and startup; review repairs include immutable notification inputs, explicit messaging reasons, enqueue-time transport capture and a final synchronous transport check after the last awaited sender guard. Deferred token rotation/disable tests prove no affected model/message call begins after that check fails. Known provider evidence remains saved before later lease checks.

## Cycle 13 — Investigate uncertain automation outcomes

Managers can record an immutable investigation for an uncertain checkout workflow, customer-requested Telegram refresh or merchant notification. Staff can inspect current evidence and earlier phase reviews in Workflows, scoped to the selected customer or all customers. Acknowledgment never changes execution state, grants permission or initiates another provider call. Exact replay returns the saved review receipt while a separate read projects current outcomes, including late acceptance or failure.

Review identity includes the server-derived preparation, reasoning or delivery phase. A rollback regression first reproduced an earlier reasoning acknowledgment hiding a later delivery interruption; the phase-bound receipt and history now keep the new uncertainty actionable. Historical acceptance requires the exact saved model result, required card set, task, contact and delivery evidence. Older accepted records without captured contact evidence remain explicitly unverified; no historical source data was rewritten. Refresh attempts remain unreported because that queue does not persist an attempt counter.

Verified locally on 2026-10-29: repeated installation and three SQL rollback regressions passed. Real HTTP checks covered staff/customer/anonymous boundaries, strict input, wrong source kinds, same-origin rules and denial of acknowledgment for known outcomes. Twelve existing activity records projected seven proven acceptances, two older unverified acceptances and three skips without new reviews or provider calls. Two actual database sessions verified compatible source/evidence lock ordering against recovery settlement; both transactions rolled back and source/evidence hashes stayed unchanged. This demonstrates lock ordering, not a committed uncertain-send race. Actual Manager UI inspection showed Alex's accepted merchant confirmation and separate skipped promotion. Positive acknowledgment, phase progression and immutable replay are verified through rollback SQL and mounted UI tests; no ambiguous real send was induced.

The release suite passed 1,077 tests with 108 environment-dependent skips, plus production build and typecheck. A mounted regression reproduced and repaired a development StrictMode remount dropping the first snapshot until the next poll; the replacement read now queues immediately without overlap. Canonical skip labels explain missing contacts and purchase-time messaging exclusions. Astra reviewed the SQL, API and UI integration. Live Telegram feedback remains pending a fresh customer interaction; expired controls do not count as verification.

## Live phone feedback follow-through — 2026-10-29

The user's earlier Jordan taps hit controls that had expired at 04:54 Pacific and created no vote or refresh. A single fresh Jordan promotion was accepted with three new cards. The user then saved Not for me on Utility Trouser and requested updated picks. Two callback receipts, one exact-product vote and one accepted refresh were recorded. The refresh has one ready model result and a fully proven accepted introduction plus Modern Bomber, Utility Short and Quilted Vest cards; Utility Trouser is absent. The source request is `58976fb0-41f1-4f69-835c-71a1b576f5f8`, task `d3050ae1-fecb-4dfc-baf2-680d8e79ee25`, model receipt `2da62182-c29e-4ec7-b1ce-47ba4dbb84b5` and Telegram receipt `757f7976-4bd3-4cda-8dfe-72b7871d232f`.

Hashed before/after checks proved unchanged customers, saved profiles, products, inventory, orders, consents and commerce receipts. Only Jordan's brain advanced once for feedback; the new initial set and explicit refresh added two model receipts, two Telegram introductions and six product cards. This is real phone-to-ranking-to-provider verification, separate from the offline fixture tests. The configured API key powered those two live model results; no credits were purchased or billing configuration changed.

## Cycle 14 — Merchant catalog values govern the next recommendation

The authenticated local Zapier adapter now accepts price, sale status and normalized ranking-tag updates for existing product IDs. Immutable event receipts, per-product source revisions, source-time ordering and saved canonical fingerprints distinguish applied changes, accepted no-ops, stale events and conflicts. Reads never initialize state. A real change advances existing customer-agent brains once, so earlier task/model/card authority fails closed; catalog ingest initiates no provider work. Stock, artwork, descriptive product metadata and new-product imports remain separate work.

The global Catalog workspace shows current values, exact mapping IDs, revisions and the latest twenty source receipts, with Manager-only setup templates. Existing customer storefront refreshes now update the catalog alongside personal context while preserving an open checkout's original confirmation and amount. The server still rejects changed-price purchase authority. A separate one-hour session defect was observed in the actual dashboard: an expired cookie left the Manager role displayed. The provider now uses server expiry, focus/visibility checks and scoped authentication failures to require explicit role reselection. Permission denials leave the session intact, and old requests or queued expiry callbacks cannot clear a newer session. Mounted regressions reproduced both expiry behavior and the stale-callback race before repair.

Verified locally on 2026-10-29: disabled ingest rejected mutations while staff history remained readable. Two concurrent submissions of one fictional hoodie event returned the same receipt, moved its price from $74 to $100, and changed Alex's leading recommendation from Heavyweight Hoodie to Utility Short. A newer accepted no-op advanced only source revision; stale, revision-conflicting and future events recorded outcomes without product or brain changes. A new explicit restore event returned every product to its original values, leaving the hoodie source at revision three. Each existing agent advanced exactly twice for the change and restoration. Hashed customers, profiles, votes, inventory, orders, consents, commerce receipts and provider/queue counts were unchanged across this catalog verification.

The installer ran repeatedly without rebasing source state. Catalog, recommendation-feedback and durable-workflow rollback regressions passed. Five actual PostgreSQL transactions proved both checkout/catalog lock orders and customer-insert fencing, then rolled back all changes; this demonstrates lock ordering rather than a committed checkout race. SQL tests cover stale task/model/card authorization, changed-price consent, direct receipt immutability, exact product-delete cascades and rejection of unrelated nested deletion. No live reset or ambiguous provider action was induced. The separate live phone verification above includes its real model/message effects; catalog tests added none.

Final Node 24 verification passed 1,113 tests with 108 environment-dependent skips, production build and typecheck. The actual Catalog view showed changed/restored values and a source-revision-three mapping template. Narrow-screen tables have a named keyboard-focusable scroll region. Astra independently reviewed the finished integration and lock harness with no remaining material blocker. Session expiry is covered by mounted tests; a second real one-hour expiry after the repair has not yet been observed.

## Cycle 15 — Manual experiences continue beyond the browser

Conversations and Workflows now submit one shared persisted customer-experience command. Staff enqueue a customer and an idempotency key; the existing supervised worker drains a fifth queue with captured customer context, contact identity, a fifteen-minute deadline, stable task/model/message keys and fenced checkpoints. The previous foreground promotion route explicitly returns `NOT_CONFIGURED`, while historical manual runs remain intact. Browser reload and lost submission recovery restore saved commands; active or uncertain work cannot be bypassed with a fresh request. Managed task inspectors are read-only.

Safe task preparation resumes after interruption. An exact saved ready model result can continue under the original deadline and unchanged current context without another model call. Once delivery starts, only full introduction and canonical initial-card evidence establishes acceptance; partial or unknown effects remain under investigation without resend. Historical proof survives later expiry or revocation. Phase-scoped C13 investigations now include manual experiences, and proven promotions count once using actual required-card acceptance timestamps.

Verified locally on 2026-10-29: repeated installation and three guarded rollback SQL regressions passed. Two real PostgreSQL sessions proved one-owner claims, recovery after a rolled-back claim, source/review lock compatibility and acknowledgment waiting for provider evidence. The concurrency harness used a committed, explicitly ineligible disposable fixture for cross-session visibility, rolled back all claim/review changes and removed the exact fixture afterward; it invoked no provider. Mounted/deferred tests cover browser closure during enqueue, reload, unknown responses, stale polls, safe preparation failure, and interruptions around task/model checkpoints.

The actual Workflows UI persisted Alex's existing promotional opt-out as one skipped command. Reload, closing the tab and reopening Conversations showed the same command (`6e89e387-e073-49ae-8f13-0a9e536f6262`); HTTP replay returned that same identity. Live HTTP checks covered staff/customer/anonymous boundaries, exact origin, strict bodies/queries, list/detail and the retired route. The supervised worker was restarted and the new queue returned HTTP 200. Hashes of customers, profiles, products, inventory, orders, consents, commerce receipts, model receipts, Telegram introductions and cards remained unchanged. No new model/message call, live reset or billing change occurred.

Final Node 24 verification passed 1,144 tests with 108 environment-dependent skips, production build and typecheck. Independent Astra review found no remaining actionable blocker after repairing the safe-failure UI dead end. Positive provider execution/recovery is covered by controlled service and database evidence in this cycle; no new live Telegram success or real ambiguous send was induced.

## Cycle 16 — Merchant stock movements preserve purchase consumption

The local authenticated stock adapter accepts signed movements for existing product/location mappings. Every canonical quantity change, including checkout, advances the same inventory revision. An adjustment requires that revision and adds to current stock; it never replaces stock from an absolute snapshot. Immutable receipts preserve exact event replay and record stale-revision, future-time, negative-stock and overflow conflicts. Successful movements invalidate old recommendation authority without initiating provider work. Catalog exposes current availability and Manager mapping templates. See [stock integration setup](18_ZAPIER_STOCK_ADJUSTMENTS.md).

Verified locally on 2026-10-29: a real canonical checkout inside the rollback regression consumed one unit and caused an older stock revision to conflict; the next valid adjustment preserved that consumption. Repeat installation, private permissions, immutable receipts and source cleanup passed. Eight real PostgreSQL rollback transactions covered both checkout/adjustment orders, duplicate events and a reproduced profile-edit lock-upgrade deadlock. The repaired stock and catalog ingesters take the customer-table fence before row locks. Live HTTP accepted fictional movements, returned exact historical replays, rejected invalid requests and recorded conflicts; explicit compensating movements restored original quantities. PR60 is merged. This proves the local adapter, not a cloud Zap or absolute inventory reconciliation.

## Cycle 17 — Current availability with recoverable checkout

Customer product cards now show online/store availability from a customer-bound canonical read, without exposing quantities or merchant receipts. Unknown or unavailable stock blocks new checkout entry. Refresh preserves an open confirmation's item, amount and checkbox. A submitted request with an uncertain outcome remains reachable in the open storefront session using its original item, approval and request keys, even if the product disappears from current recommendations or catalog. Store stock does not promise pickup; server policy and current stock still govern fulfillment. See [storefront availability](19_STOREFRONT_AVAILABILITY.md).

Live browser and HTTP checks exercised a disposable product at zero stock, restocked it and returned it to zero. New checkout eligibility changed correctly while an existing confirmation retained its approved amount. Session/query boundaries and boolean-only responses passed. Mounted regressions cover lost responses, changed prices, missing products, unknown availability, stale customer responses and same-key recovery. The fixture was removed without placing an order. PR61 is merged; durable recovery across a closed/reloaded storefront is outside this slice.

## Cycle 18 — Find shortages without losing source context

Catalog links directly to its stock view. Product-name/mapping-ID search, location filtering and an out-of-stock filter operate on the loaded snapshot, with matching, loaded and total counts shown separately. Polling preserves filters and the exact Manager mapping selection; receipt history remains visible. Missing source data stays distinct from zero stock. PR63 is merged.

The final coordinated smoke test applied one stable merchant restock event to a disposable product: the storefront enabled new checkout and the product left the shortage list. The matching removal event restored both sold-out behaviors. The exact product, inventory and source-receipt fixture rows were removed, with no order or provider action. Narrow-screen browser checks passed at 375 pixels. Combined main, including reply-linked context PR62, passed 1,220 Node 24 tests with 108 environment-dependent skips, production build and typecheck. Independent reviews cleared the changes; 148 built client assets contained none of the three configured server credentials. GitHub CI remained blocked before job startup by account billing; normal merges used the user's explicit authorization. Hosted deployment and real merchant integration remain unverified.

## Reply-linked context — reviewed evidence becomes saved knowledge

Operators can open an incoming reply beside current customer context, choose specific profile or note changes, review the exact before/after difference and apply it. The server derives the customer and current contact from the immutable reply, checks both reply and context revisions, and atomically stores one private application receipt with the context update. A second key cannot apply the same source again. Consent, messaging preferences and reply review status remain separate. Managers inspect the evidence and saved receipt without applying changes.

The page retains an unknown command's original body/key across role, customer and reply selection. Recovery is disabled during a context read to prevent an invalidated read leaving the panel permanently loading; a deferred-request regression reproduced the defect before repair. Explicit refresh and renewed review are required after a conflict. Legacy long notes remain visible and unchanged unless the Operator explicitly replaces them within the input limit. Staff history remains readable when reply intake is disabled, while fresh writes stay gated.

Verified locally on 2026-10-29 against a separate loopback server: real HTTP denied anonymous/Manager writes, foreign origins, unauthorized fields, no-op changes and stale source/context revisions. Two concurrent exact submissions added the observation from Alex's existing “Olive layers for Alex.” turn once, producing receipt `b36d5578-24fc-4242-9271-6f7237157d66` and context revision four to five. Changed replay and a new key were denied. The actual Operator UI showed the immutable reply, current context and saved before/after receipt. Hashed customer fields, other profiles/brains, source review, inventory, orders, consent, feedback and provider records stayed unchanged; only Alex's context/brain and one application receipt advanced. No model or message provider was invoked for this feature verification.

The guarded installer ran twice and its rollback regression passed, including resolved source evidence, first-profile insertion, normalized replay, feature/contact/consent withdrawal, long-note preservation, exact cleanup cascades and private audit boundaries. Concurrency review also reproduced a catalog/profile table-lock upgrade deadlock in two rollback transactions. Both the parent and Astra chats independently reached that issue; the shared exclusive-table catalog repair passed a two-transaction rollback verification. The parent discarded its alternative fail-fast policy to keep one shared implementation.

Integrated verification through PR61 passed 1,216 Node 24 tests with 108 environment-dependent skips, production build and typecheck. Reply-context, durable-experience and stock rollback regressions passed serially against the combined schema. Actual Operator and Manager views showed the saved receipt; Manager had no edit fields. With intake disabled, the real inbox and receipt stayed readable, exact replay returned the original receipt and a fresh write returned 503. Astra independently reviewed and rechecked the two repaired integration findings with no remaining material blocker.

## Review loop

For each cycle: inspect the owning source, agree the smallest additive contract, implement in owned paths, run meaningful negative and interruption tests, inspect the actual UI, obtain an independent Astra review, repair concrete findings, and commit/push/merge the verified slice. Keep the existing demonstration working between cycles.

Hosting, production identity/channel onboarding, merchant/carrier integrations and real payment processing require their own verified rollout. A completed local slice does not establish those capabilities.

## Bar for a merchant pilot

The product should close one useful loop for a real merchant before expanding the number of agents or channels:

1. Import a merchant's catalog, stock, customer choices and order events through authenticated Zapier integrations. Authenticate requests, deduplicate deliveries, show source timestamps and reconcile missed events.
2. Authenticate staff and customers without local persona switching. Derive organization and role on the server, test tenant isolation, and keep an audit trail of every permission or policy change.
3. Route messages through verified customer-owned contacts. Support opt-out, contact changes, retention limits and deletion; do not turn a support contact into marketing permission.
4. Complete one support action and one sales action through approved merchant tools. Persist the proposal, decision, current price/stock checks, execution receipt and customer-visible result.
5. Measure outcomes against a baseline: successful resolutions, time to resolution, operator workload, recommendation choice rate, opt-outs and per-outcome model/message cost. Attribute metrics to actual receipts; separate fixture benchmarks from merchant outcomes.
6. Operate through failures: queue-age/error alerts, safe retry controls, dead-letter review, provider timeouts, backup/restore drills and a reproducible rollback. Test the supported hosted topology independently of the local launcher.

The distinguishing behavior is observable in the loop: a support event changes what the customer should receive, sales uses their actual current context, and a human's successful resolution can become a narrowly reviewed reusable procedure. More dashboard pages or model calls do not prove that behavior.

## Cycle 19 — worker liveness and queue visibility

Workflows now shows persisted local worker heartbeats, the latest finite client
observed dispatch result, and five canonical queue summaries. Reporting indicates
process liveness; dispatch handling does not establish successful fulfillment.
Staff can inspect queued/running/expired-lease/needs-attention counts and the
oldest waiting timestamp. Failed reads preserve an explicitly historical view.

A boot UUID and increasing heartbeat sequence protect one current observation per
process. Current exact replay preserves timestamps; changed or older sequences
conflict, and stopped processes cannot revive. Independent fifteen-second
heartbeats continue during a blocked dispatch. Dispatch snapshots use a separate
sequence, safe codes, and server observation timestamps. No queue control is added.

Verified locally on 2026-10-29 with Node 24: 1,231 tests passed, 108 environment
skips; typecheck and production build passed. The guarded SQL installer ran twice
and rollback regressions passed. Live HTTP verified staff/customer/anonymous and
strict-query boundaries. The actual supervised worker reported, was briefly
paused to show Heartbeat overdue and zero active processes in the browser, then
resumed. Operator and Manager views and the contained 375px queue table were
checked. Orders (11), model receipts (24), and workflow jobs (8) stayed unchanged.
No provider call was initiated by verification. Per-queue polling progress remains
deferred; only the latest client dispatch observation is shown. GitHub CI remains
unable to start because of the account billing limit.

## Cycle 21 — bounded stock validation diagnostics

Catalog now shows the latest 20 authenticated stock-ingress validation problems.
Each observation contains only a server UUID/time and fixed validation metadata.
A confirmed append adds X-Ambassadors-Diagnostic-Id to the original HTTP 400;
failed or ambiguous recording preserves that error without a correlation promise.
The private append serializes insertion and pruning. Unauthenticated requests and
domain errors are excluded; no stock operation is wrapped by diagnostic logging.
This is bounded, best-effort troubleshooting evidence, not complete traffic history.

Verified locally on 2026-10-29 with Node 24: 1,244 tests passed and 108 environment
skips, typecheck and production build passed. Guarded SQL installed twice and
rollback retention/order/ACL regressions passed. Twenty-seven malformed requests,
including 24 concurrent submissions, produced correlated 400 responses and at most
20 retained records. Invalid authentication created none. Staff/customer/anonymous
and strict-query access checks passed, and injected private canary text stayed out
of diagnostic storage and responses. Inventory/source revision hashes and stock
receipt, order, and model counts stayed unchanged. Operator and Manager browser views showed the retained records; at 375px the
page and diagnostic identifiers fit the viewport. All temporary diagnostic UUIDs
were removed after verification. No provider calls were initiated.

## Cycle 20 — saved storefront order outcomes after reload

Both regular and goodwill checkouts retain only customer, product and order
correlation keys in tab-scoped session storage before submitting an order. Approval
tokens, profile details, prices and response bodies are never persisted there.
After reload, the customer can check the saved outcome without submitting another
purchase or generating another approval. An unconfirmed request blocks a new
purchase of that product across both checkout paths; unavailable or corrupt
storage also blocks submission. A missing outcome is not treated as failure.

The authenticated read verifies the immutable order-attempt receipt against the
canonical order, run and action receipt in one database snapshot. It shows the
original recorded state separately from current fulfillment, including an order
that an operator completed after its original response required human assistance.
Price changes and removed catalog products do not prevent reading saved proof.
Independent Sol review caught malformed POST results that could clear the journal;
strict result bindings and negative regressions now retain recovery metadata.

Integrated verification on 2026-10-29 passed 1,292 Node 24 tests with 108 environment
skips, production build and typecheck. Guarded rollback SQL covered later commits,
human fulfillment, partial/foreign proof, receipt bindings, private ACLs and zero
read effects. All 11 existing orders matched canonical state. Actual local HTTP
verified recorded and absent outcomes, strict queries and customer boundaries;
browser checks found no storefront errors or overflow at 375px. Mounted UI tests
verified lost response, full remount, product removal, cross-path blocking,
customer-switch races and storage failures. Orders (11), model receipts (24) and
workflow jobs (8) remained unchanged; no provider was called.

This recovers recorded outcomes within the same browser tab. It does not resume a
genuinely unrecorded command, restore lost approval authority, or safely declare an
unconfirmed request abandoned. Hosted customer identity and merchant checkout
remain separate rollout work. GitHub CI is still blocked from starting by billing.

## Cycle 22 — safely close an unrecorded checkout

The storefront can explicitly close a saved request whose outcome remains unknown.
Closure reuses the original three-field journal and target order key. The server
serializes closure with canonical checkout under the existing order lock: a known
order returns its verified outcome; an unrecorded target receives a permanent,
customer-scoped closure receipt. Every fresh canonical adapter checks that fence.
Foreign customer closures do not reserve a global key. Existing committed replay
remains first, and fresh non-READ-COMMITTED commerce fails closed.

Only verified closure or known outcome retires matching regular and goodwill
attempts. Old in-memory consent and confirmation are cleared; unrelated product
confirmations and receipts survive deferred responses. Unknown close results keep
the product blocked. Closing does not revoke consent or start another purchase.

Verified locally on 2026-10-29 with Node 24: 1,322 tests passed, 108 environment
skips; typecheck and production build passed. A disposable database ran fresh
bootstrap and reinstall through the shared atomic two-owner installer, five real
two-connection races, foreign-key collision isolation, agent/retry/recovery fences,
privacy, ACL, exact replay and unchanged dashboard metrics. The corrected timestamp
race proves the closure is newer than the waiting statement and checkedAt follows
it. The disposable database was removed.

Primary live HTTP checked one controlled closure, exact replay and GET recovery,
known-order preservation, and authorization/body/query failures. Inventory and
consent hashes, business counts and dashboard metrics stayed unchanged. One
controlled validation closure and its matching append-only event remain as honest
local evidence; their UUIDs are recorded privately, and audit protection remains
enabled. No purchase, consent or provider call was initiated by those checks.
The live browser check covered storefront rendering and the 375px confirmation
baseline. Closure/reload/fresh-confirmation behavior was verified with mounted
UI tests, not an invented browser journal. GitHub CI remains billing-blocked.
## Cycle 23 — shared customer feedback in support recovery

Actual shipment-delay matches now use the existing customer recommendation
snapshot, including saved feedback. A rejected item is excluded from fresh
matching and cannot be proposed through the normal operator path. Likes affect
the existing deterministic score and explanation; clearing a choice restores its
eligibility. The same-color, online-stock, budget, purchased-item and discounted
quote checks remain. Existing approved offers and separate customer consent are
not reinterpreted or revoked. No model, schema, endpoint or DTO was added.

Four new regressions failed before the change. Afterward the integrated Node 24
suite passed 1,327 tests with 108 environment skips, plus build and typecheck.
Tests use the real context snapshot and ranker with persisted-feedback RPC fixtures,
including rejection before the proposal mutation. Read-only local HTTP checked
two existing cases and three matches; these cases had no saved votes, so this
smoke does not independently establish live-vote exclusion. The actual support
card showed its reason and discounted quote. At 375px, the app body and recovery
panel fit (375px and 339px); the pre-existing 599px document-level width remains a
separate layout investigation. No customer choices, proposals, orders, consent,
inventory or provider state were changed by verification.

## Cycle 24 — evidence-based workflow suggestions

Workflow suggestions no longer infer a global follow-up pause from individual
messaging preferences or unattributed delivery failures. Per-customer opt-outs
continue to be enforced by the send policy. Managers retain explicit pause and
activation controls; enable suggestions still require completed purchases and an
audience permitting that message type. Current preference counts remain facts,
not evidence that an otherwise eligible audience should lose follow-ups.

The read-only local workspace check used the existing three proactive and one
transactional-only customers: both staff roles saw zero global pause proposals,
while customer and anonymous access remained denied. No workflow mutation, SQL,
model or provider call was initiated by verification.

Node 24 validation passed 1,339 tests with 108 environment-dependent skips,
typecheck and production build. Both actual staff views show no unsupported pause
proposal; Manager retains two manual pause controls and Operator has none.
Workflow copy now describes purchases/preferences/explicit feedback instead of
claiming that messaging outcomes prove an optimization. Existing UI checks passed
after the wording update. No SQL, schema, contract or provider changes were needed.
## Cycle 25 — accurate service-timing labels

Intelligence and playbook review now identify the existing duration as a rounded
resolution RPC estimate in minutes, explicitly excluding human work. The
organization-wide aggregate is no longer presented as time spent on the first
request. Existing escalation and reuse counts remain. This changes only display
wording and removes one comparison row; stored values, DTOs, SQL and controls are
unchanged. Fourteen existing focused UI checks, typecheck and diff check passed.

## Cycle 26 — durable customer order status and receipts

The storefront now lists the customer's latest 20 Ambassadors order requests,
including requests awaiting assistance, with current saved state and verified
completed receipts. It survives reload independently of the checkout recovery
journal. Canonical historical totals and receipts stay separate from current
catalog labels and merchant-reported purchase history. The view is read-only and
never creates approvals, retries, orders, events or provider calls.

The signed customer API validates every selected order through the existing saved
outcome proof in one coherent database snapshot. A corrupt selected row fails the
whole read; unavailable storage is distinct from verified empty history. No order
key, token, case notes or foreign customer data is projected. Counts are explicit
about the bounded newest-20 view. Customer changes and deferred polls cannot
install stale data.

Verified locally on 2026-10-29 with Node 24: 1,375 tests passed, 108 environment
skips, plus typecheck and production build. Guarded SQL installed twice and rollback
regressions passed for empty/merchant-only history, pending-to-completed proof,
foreign/withdrawn identity, corrupt selected rows, 23-order retention/order, private
ACLs and exact zero read effects. Live HTTP matched all 11 existing orders across
four customers: nine completed receipts and two pending requests, with strict query
and ownership checks. Whole business hashes and metrics stayed unchanged; no SQL
fixture customers remained. A fresh browser tab showed Maya's pending request and
two receipts, preserved the same IDs/states after reload, and switched to Jordan's
distinct history. The page and identifiers fit at 375px. Pending-to-completed state
changes were verified in rollback SQL and mounted UI tests, not fabricated as a
live browser transaction. The retained C22 validation closure/event stayed intact.

## Cycle 27 — discover replies across all customers

Operators and Managers can open a separate all-customer reply queue from the
relationship dashboard or selected customer's inbox. It reads the existing full
organization list, defaults to unresolved (open plus reviewed), and shows exact
per-status counts and resolved history from each successful snapshot. Failed
reads preserve an explicitly historical view, rather than inventing empty counts.
Queue rows open the existing exact customer/reply detail. Normal navigation selects
the clicked customer before client routing; role changes cannot complete stale
navigation. Existing review, response, context and investigation permissions stay
in the customer-specific detail. No backend, API, DTO or SQL changed, and disabling
intake does not gate the saved-history read.

Node 24 validation passed 1,384 tests with 108 environment skips, typecheck and
production build. Focused tests cover multi-customer/status snapshots, reviewed
replies remaining unresolved, exact links, role/StrictMode/deferred response fences,
load/error/history, visibility/non-overlap polling and status refresh. Live staff
API counts matched the union of customer-filtered reads, with customer/anonymous
access denied. Both staff views showed one open and one resolved existing reply;
there were no reviewed replies and only one reply-owning customer in live data.
Cross-customer rows and reviewed counts therefore use mounted fixtures. The actual
browser navigated from a Maya-selected queue to Alex's exact reply and retained
resolved history. The queue fit at 375px. No synthetic primary replies, review,
context, phone, provider, database or process mutations were performed.

## Cycle 28 — campaign previews respect explicit feedback

Fresh local campaign previews now use the authenticated staff principal to read
the customer's saved product feedback. Exact rejected items stay out; likes use
the shared maximum twelve-point transform and saved explanation. Existing
campaign candidate eligibility stays unchanged. Local feedback failures block
persistence rather than silently returning baseline recommendations. Supabase
authentication keeps its existing behavior because this feedback store is local.

Rejecting every candidate yields a valid empty saved preview with a visible
no-matches state. Historical reads retain the original ranking, including an
empty snapshot. A later feedback change takes effect on the next explicit
preview; draft snapshots, sent campaigns, launch and purchase authorization are
not silently rewritten.

Nine failing regressions reproduced the omissions before repair. Thirty focused
Node 24 tests and typecheck passed afterward, covering the actual campaign
service, real ranker and feedback validation, staff/customer boundaries,
malformed or foreign snapshots, unavailable local storage, hosted compatibility
and empty historical readback. Focused verification used no SQL or provider calls.

Integrated with the merged all-customer queue, verification passed 1,393 Node 24
tests with 108 environment skips, production build and typecheck. The worker
runtime fixture required loopback access; the sandbox-only attempt was denied
before that fixture could bind. Independent Astra source review found no material
blocker. GitHub CI remained blocked before startup by account billing.

The merged live app then saved one fresh preview for existing fictional Alex.
Its ten ranked items and canonical generation timestamp survived a full reload.
That snapshot is intentionally retained; the campaign remains draft. Orders
(11), model receipts (24) and workflow jobs (8) stayed unchanged. Current live
feedback was empty, so exclusion and positive scoring are established by the
regressions rather than claimed as a live-vote test. The browser also exposed a
hardcoded three-customer instruction beside four customers; it now says to
preview every customer.

External A2A feedback is covered separately in C29 below, preserving delegated
privacy, bounded explanations and historical terminal replay.

## Cycle 29 — external agents respect saved feedback

Fresh local A2A proposals use a service-only, customer-scoped feedback read and
check current exact rejections at canonical checkpoint settlement. Public proposal
reasons describe the candidate without exposing liked-item names, raw votes or
feedback revisions. Existing budget, stock, delegation and lease checks remain;
hosted behavior and historical terminal replay are unchanged. Positive weights
are generation-snapshot inputs, not a claim of latest-revision settlement.

Verification passed 1,410 Node 24 tests with 109 environment skips, build and
typecheck. A separate actual HTTP/PostgREST/SQL/official-SDK test passed, plus
canonical two-connection races and a removed-guard counterexample for an old
REPEATABLE READ snapshot. Disposable databases were removed. Independent Sol and
Astra reviews cleared the exact feature commit. The guarded local install used
one transaction; protected counts/fingerprints and retained evidence stayed
unchanged. Service-only permissions and scoped reads passed. PR76 is merged.

## Cycle 30 — repeatable named campaigns

Staff can name a campaign, explicitly select one to ten customers, and queue the
audience atomically through the existing durable customer-experience worker.
Internal names organize the work without becoming message or model instructions.
Immutable creation receipts preserve the original customer-to-command mapping;
current member outcomes use verified command/provider evidence. Policy skips stay
visible. No model/provider call occurs in the creation HTTP action, while eligible
work proceeds independently of the browser. Legacy Fall Edit behavior is intact.

The client retains the exact launch and initiating actor across reloads and
unknown responses. A real mounted client/POST/cookie regression reproduced a
duplicate parent after another tab changed the shared session. The repaired
expected-actor precondition rejects the mismatch before transport inspection or
RPC work, retains the journal and supports original-role recovery. Storage and
malformed-proof failures stay blocked. Member rows have no resend controls.

Final combined verification passed 1,443 Node 24 tests with 109 environment skips,
production build and typecheck. A guarded disposable database passed rollback
regressions and five actual two-connection races: equivalent replay, overlapping
audiences, late active/deleted-member rollback and canonical worker lock ordering.
Restrictive history, foreign audience, reinstall and canonical reset checks also
passed; the database was removed. Independent Astra reviews cleared the exact
implementation and actor repair. The unchanged local SQL installed twice with
service-only permissions and no initial business-data changes.

In the actual browser, a two-tab role mismatch created no campaign; restoring the
original role recovered the same saved request. Two explicit Alex-only campaigns
then persisted as skipped for his order-updates-only preference. Their IDs and
outcomes survived reload, both staff views and the final 375px layout (document
and body 375px, panels 339px). Exactly two parents, memberships and new skipped
commands are intentionally retained. Both commands have zero attempts and no
task, model or delivery references. Orders (11), model receipts (24), workflow
jobs (8), feedback/profile data and the Fall Edit preview stayed unchanged.

Seven additional audit events are accounted for: four campaign/command events and
three earlier canonical task invalidations observed when the role landing opened
Conversations. The previous 393 event rows retain their original fingerprint;
these new events and the C22 evidence remain intact. No catalog fingerprint was
captured for this browser proof, so no catalog hash comparison is claimed.
Positive queued-worker behavior uses canonical SQL and controlled worker tests;
this cycle did not initiate a new live phone delivery. Desktop/mobile screenshots
were saved, temporary viewports/tabs removed and the original Manager role restored.

## Cycle 31 — explain recommendation sources and ranking freshness

Fresh first-party explanations distinguish saved or confirmed-memory preferences
from affinities inferred from recorded purchase history. Internal source metadata
does not alter ranking scores, feedback factors, product order, eligibility or the
customer profile. Conversations shows successful client check times and explicit
pending/error states while retaining the last good snapshot. Historical task and
receipt explanations and external A2A public prose remain unchanged.

Combined Node 24 verification passed 1,461 tests with 109 environment skips,
production build, sequential typecheck and diff checks. Provenance coverage uses
real context, task and recovery paths with repository transports mocked, including
checkout/merchant history, positive/negative feedback, overlapping tags and absent
catalog entries. Long ASCII and emoji-bearing task explanations pass the actual
reasoning validator with an injected client and no provider request. The installed
Zod validator counts code points; an initial UTF-16 review concern did not reproduce
as an input rejection, so no extra production truncation was added. Astra cleared
the exact combined implementation at e8c3027.

On the original local runtime at that commit, Alex's context matched the captured
baseline exactly for profile, revisions, history and all ten recommendations after
removing explanation strings. Only prose changed, with purchase sources present.
The actual Manager Conversations view showed explicit source labels, successful
client check times and dated snapshots for other customers; the old current label
was absent. The 1280px page had no horizontal overflow. A screenshot was saved and
the temporary tab closed, retaining Manager/Alex. No workflow, model or message was
started. GitHub CI job 123768497144 never started because of the account billing or
spending restriction; the local checks above are the executed verification. No
hosted deployment is claimed.

## Cycle 32 — actor-bound recovery for individual experiences

Manual experience submissions now carry the initiating staff actor as a required
consistency precondition. The authenticated session still supplies authority and
the SQL actor. A cookie-only role change in another tab is rejected before
transport inspection or enqueue. The existing persona/customer request journal
retains its exact key on actor mismatch and on every failed recovery attempt;
only a verified successful replay settles an uncertain original submission.

A mounted-control regression using actual routes and local issued cookies
reproduced two terminal commands from one lost Operator response retried under a
Manager cookie. With the fence, the second attempt returns 403 without another
enqueue. Returning to Operator replays the original command. Additional cases
cover fresh mismatch, role navigation/full remount, same-actor replay and a
temporary definitive recovery failure. Independent review found a stale second
tab could adopt another tab's key through its fresh-request button, then discard
it after a definitive failure. A new regression reproduced that deletion; adopted
keys now count as recovery without adding a storage listener or abstraction.
RPC/provider-status transports are mocked; no real messages are involved.
Final combined Node 24 verification passed 1,469 tests
with 109 environment skips, production build, sequential typecheck and diff check.
No SQL change is required.

Actual HTTP against the original local runtime denied the other staff actor with
403 and missing expected actor with 400. Two matching-actor replays returned the
exact previously retained skipped command. Full command, audit-event, order,
model-receipt and workflow-job table fingerprints stayed unchanged. No new
command, model or message was created. The proof passed again on final source
a491320. Astra cleared that exact implementation after the adopted-key repair.
GitHub CI job 123773943414 never started due to the account billing/spending
restriction, independently of the passing local checks. Hosted deployment is
outside this verification.

## Cycle 33 — follow through from customer reply context

After a verified context application, Operators can explicitly start the existing
durable customer experience from the reply inbox. The separate action uses
current authorized context, not a promise to replay a historical profile patch;
customer-confirmed preferences retain precedence and messaging policy still
governs sending. Managers inspect the immutable context receipt without this new
entry point. No endpoint, SQL, storage journal or experience controller is added.

The panel verifies both customer and reply identity for read and mutation
receipts. Context loading, errors, unknown outcomes and conflicts block the new
entry point. A lost committed save can recover its receipt by explicit read;
the stale write error then clears so the follow-up is usable without another
context mutation. Mounted tests prove no automatic enqueue, exact request scope,
shared active/unknown guards, Manager inspection, late customer reads/writes and
the existing experience journal surviving a full remount. A removed-error-clear
negative control reproduced the otherwise disabled action after receipt recovery.

Node 24 verification passed 1,484 tests with 109 environment skips, production
build, typecheck and diff check. Astra cleared exact implementation 60bd4af.

Actual read-only inspection used Alex's retained context receipt and existing
experience history. Operator showed the separate action and promotional opt-out
outcome; Manager showed the receipt without the new control. The 1280px desktop
and 375px mobile layouts had no horizontal overflow (mobile follow-up width
297px). Screenshots were saved; viewport, Manager/Alex selection and temporary
tab cleanup were restored. Counts and full fingerprints of eleven relevant
tables stayed unchanged: customers, profiles, context receipts, incoming replies,
support responses/evidence, experience commands, audit events, orders, model
receipts and workflow jobs. No live workflow or provider action was started.

GitHub CI job 123778542110 never started because of the account billing/spending
restriction. The local checks above executed successfully; no hosted deployment
is claimed.

## Cycle 34 — preview the effective customer preferences

The selected Operator preview now applies active customer-confirmed styles and
colors before purchase affinity and explicit feedback, using the same pure
preference/ranking composition as fresh task execution. Each field shows its
source; an explicit empty choice stays empty. Other cards and Manager views
remain labeled as profile edits. Generic context/storefront ranking and external
A2A remain unchanged. Saved experience cards retain their receipt/version proof.

The new local Operator endpoint uses a service-only STABLE SQL reader that reads
profile and applicable memory in one statement. It neither initializes an agent
nor scrubs expired memory, emits events or creates tasks. Missing memory falls
back per field; invalid reads fail closed. The preview is observed evidence, not
send or purchase authority. Legacy brain/task/analysis inspection is now an
explicit customer/persona-scoped action rather than a background page effect;
closing or changing scope stops its polls and late chains. A small execution
read reorder takes the profile after the brain snapshot, keeping fresh preference
computation consistent with the revision used by canonical settlement.

The profile technical/olive versus confirmed classic/navy fixture now previews
the execution order B/C/D instead of profile A/B/C, with identical scores/factors.
Canonical disposable SQL passed twice, including actual READ ONLY absent-agent
and expired-memory calls, scope/role/consent selection, safe projection, reinstall
and unchanged state fingerprints. The dedicated database was removed. This is
single-statement observation evidence, not a concurrent execution guarantee.

Independent review reproduced an inspector-close regression with the real
delivery component: closing released a busy flag while an explicit send was
still pending. Guards now follow actual request completion across close or
in-page scope changes, while late receipt UI stays fenced. A mounted held-send
test failed before repair and passes afterward; no broader reload or global
legacy-send durability claim is made.

The first actual HTTP check exposed Next.js's internal localhost normalization:
an extra textual URL-origin equality rejected a valid configured 127.0.0.1 Host.
The reader now uses the existing loopback/origin guard; normalized local requests
are covered, and public URLs with forged loopback Hosts remain denied.

Integrated Node 24 verification passed 1,553 tests with 109 environment skips,
production build, sequential typecheck and diff check. Astra cleared the frozen
backend/contract patch. The guarded local reader installed twice with the same
function identity/definition; seventeen relevant table counts and fingerprints
stayed unchanged. Actual primary READ ONLY execution and service-only grants
passed. Astra cleared combined UI and held-send repair, then the final origin
repair at 1887d84.

Actual HTTP returned the Operator preview with bounded private projection and
denied Manager/customer/anonymous access, extra query, foreign Origin and missing
customer. Alex's existing profile fallback exactly matched generic context
ranking; no live confirmation or memory grant was added to manufacture an
override. Confirmed-memory parity is covered by the service/canonical SQL fixtures.
Actual Manager/Operator and Alex/Jordan browsing kept the inspector closed and
showed the correct selected source fields. Desktop 1280px and mobile 375px had no
horizontal overflow; the mobile selected card was 339px. Screenshots were saved,
the viewport and Manager/Alex restored, and the temporary tab closed.

All seventeen relevant table counts and fingerprints remained unchanged across
the HTTP and browser proof, including agent, consent, memory, task, mutation and
provider evidence tables. No provider call, memory grant or new live customer
workflow was initiated. This verifies the local implementation, not a hosted
rollout or a new live Telegram delivery.

## Cycle 35 — customer-controlled recommendations in Telegram

Give a verified linked customer a direct Pause recommendations control on the
first product card. The one-way choice preserves order updates, never enables
messages for a customer who chose none, and leaves re-enabling to the storefront.
Its source-bound receipt must survive duplicate presses and acknowledgement loss
without overriding a later storefront choice. The preference control has its own
30-day lifetime; ordinary shopping controls retain their current short expiry.

Acceptance: exact accepted-card and private-contact proof, stale/revoked contact
denial, unchanged consent/profile/memory/purchases, one canonical preference
event, concurrent presses, storefront ordering, independent expiry bounds, safe
component limits and no generic shopping authority. Combined Node 24 verification
passed 1,611 tests with 109 environment-dependent skips, production build and
typecheck. Two older selection-race fixtures had expired at midnight UTC during
the first run; their session expiry now follows the test clock, with no change
to production session validation.

Canonical disposable verification passed reinstall, real service-only access,
read-only source resolution, all three preference outcomes and replay after
re-enable. Four two-connection checks demonstrated blocking and committed results
for same-handle presses, both storefront orderings and contact revision change.
Older-snapshot isolation is rejected. Registration checks independently cover
30-day pause and one-hour ordinary bounds, source/contact/layout restrictions;
the installer rejects Unix-socket targets. A rollback-only canonical reset proves
customer-owned private receipts clear through their customer foreign key.
No primary data reset, provider call or live phone delivery was used.
Independent Astra source review cleared the implementation, including the
dedicated permission-decreasing dispatch and unchanged generic shopping guards.
The guarded storage installed twice in the existing loopback runtime. Counts and
full fingerprints of 23 customer, catalog, order, task, contact and provider
evidence tables stayed unchanged. A primary READ ONLY service-role check rejected
a nonexistent source, confirmed anon/authenticated cannot execute either RPC,
and confirmed service-role receipt UPDATE/DELETE are denied. The new receipt
table remains empty. Existing delivered cards are unchanged; this cycle did not
send a new Telegram card or verify a phone interaction with the new control.

PR #83 merged normally as 3396589. The original local checkout matches that
revision and its health endpoint returned 200. All 23 table fingerprints also
stayed unchanged through source synchronization. GitHub CI job 123811548182 did
not start because of the account payment/spending restriction; no billing or
repository-protection setting was changed. No hosted rollout is verified.

## Cycle 36 — shipment support independent of promotional offers

An Operator's first recorded shipment delay should create one factual order
update, including for a customer who permits order updates only. Personalized
discounted alternatives remain a separate manager-approved proactive workflow.
The accepted notice should support a correctly attributed customer reply and
human response through the existing inbox. The implementation is installed in
the local runtime.

The approved design uses an atomic new-case trigger with no historical backfill,
an immutable original report fact, an explicit transactional job kind, a plain
sender and separately persisted delivery evidence. Current consent, contact/bot
binding and messaging choices govern fresh effects. Retries preserve known
acceptance, block unknown resends and cannot create another notice from report
replay. Verification will use mocked providers and disposable canonical storage;
no new live delay report or phone delivery is needed.

Combined Node 24 verification passed 1,671 tests with 109 environment-dependent
skips, production build, sequential typecheck and diff check. Independent Astra
reviews cleared the frozen TypeScript/UI and final SQL integration.

Canonical disposable verification passed seven real blocking two-connection
races, concurrent/new/existing report behavior, atomic event-failure rollback,
source immutability and NULL-version denial, reinstall without backfill, later
real offer proposal/approval versions, current policy/contact/bot boundaries,
late accepted evidence and exact reply/operator-response threading after wrapper
cancellation. Canonical reset clears the new private evidence. A negative control
reproduced the original guard rejecting its own newly reserved send; the fixed
same-attempt guard sequence then passed. No agent task, model receipt or provider
call was created by this verification, and the disposable database was removed.

For local rollout, worker claims/effects were paused after an atomic no-active-job
check, then the original checkout selected reviewed source 40dcc43. The canonical
checkout bundle and affected workflow/reply/investigation SQL installed twice,
and the original worker configuration was restored. Counts and fingerprints of
29 relevant tables stayed unchanged, normalizing only the two newly added job
columns (both NULL on all historical rows). Canonical commerce function bodies
also stayed unchanged. No historical delay job or delivery receipt was created;
primary READ ONLY checks confirmed both new RPCs are service-only.

Actual Operator/Manager browsing verified the report explanation, disabled empty
report and read-only Manager controls against retained data. Desktop was 1280px
with a 946px report panel. Mobile exposed an existing hidden table label outside
its scroll containing block: document width 599px at a 375px viewport. A single
position:relative containment property repaired it; document/body are now 375px
and the report panel is 339px. Production build and sequential typecheck passed
again after that CSS-only change at f2698e2. Desktop/mobile screenshots were
saved, Manager/Alex and the viewport restored, and the temporary tab closed.

All 29 normalized table fingerprints remained unchanged through browser checks.
No new live delay report, Telegram delivery, model request, purchase or customer
grant was initiated. Positive delay delivery and reply behavior is established
by the canonical disposable and controlled transport checks; no phone interaction
or hosted rollout is claimed for this cycle.

PR #84 merged normally as 4ffdd95. The original checkout returned to main at that
revision, the temporary proof branch was ancestry-checked and removed, and local
health returned 200. The 29 normalized table fingerprints stayed unchanged after
that final synchronization. GitHub CI job 123824001550 did not start because of
the account payment/spending restriction; local verification above executed.

## Cycle 37 — offer only supported recovery order sources

Blended customer history includes merchant purchase-fact UUIDs as well as
canonical checkout orders. The recovery panel previously offered both, although
the server correctly requires canonical order/action-receipt/run evidence. This
could make the default choice fail only after an Operator submitted a delay.

Filter selection, rendering and submission consistently to explicit checkout
history and legacy source-omitted records. Imported merchant history stays in
customer context and cannot authorize recovery offers. No server authority or
wire contract change is needed. The shared filter now governs initial/retained
selection, rendered choices, disabled state and the mutation guard. Unknown
source values fail closed; legacy source-omitted checkout history is preserved.
Merchant-only history shows no report form, while retained cases stay readable.

Mounted regressions reproduced the unfiltered picker/submission behavior before
the change. Green checks cover a merchant-first history with canonical default
and submission, forged select values, source changes/removal during refresh,
merchant-only history in both staff roles and existing legacy/scoping behavior.
The focused UI suite passed 15 tests. Combined Node 24 verification passed 1,677
tests with 109 environment-dependent skips, production build and sequential
typecheck. No server, SQL, destination, messaging policy or provider path changed.

PR #85 merged normally as c5ef57d, and the original main checkout/health matched.
Actual Operator browsing selected Alex's canonical Utility Overshirt order by
default and listed only that order and the Quilted Vest. Both displayed IDs were
verified against completed orders with matching canonical action receipts. The
merchant Utility Trouser fact was absent from the picker. Manager/Alex and the
viewport were restored, the temporary tab closed and a screenshot saved. All 29
normalized table fingerprints remained unchanged; no report/send was initiated.
GitHub CI job 123826807422 did not start due to the account payment/spending
restriction; local checks above ran successfully.

## Cycle 38 — merchant-reported shipment delays through Zapier

Add a separate delay-event adapter for an already imported merchant order. It
derives customer/item authority from the immutable purchase fact, persists one
logical delay and one transactional notification decision, and supports accepted
message replies in the existing operator inbox. It creates no canonical order,
run, action receipt, inventory movement, consent, discount or recovery case.

The approved first slice uses one delay per purchase fact and a fixed 24-hour
deadline from the original delay timestamp. Replays and new duplicate event IDs
cannot renew it. Unknown purchase facts can retry after purchase ingestion;
future/before-purchase conflicts and valid stale history remain explicit.
Existing purchase receipt shapes and two-notification limits stay unchanged.
Combined Node 24 verification passed 1,764 tests with 109 environment-dependent
skips, production build, sequential typecheck and diff check. Independent Astra
reviews approved the frozen TypeScript/UI and complete SQL integration.

Canonical disposable verification passed eight blocking two-connection races,
missing-fact retry, event/deadline immutability, atomic rollback, stale and policy
decisions, original-owner late acceptance, unknown-outcome protection, accepted
reply/operator threading, list bounds, private grants and canonical reset.
A true upgrade started with exact pre-C38 SQL from c5ef57d and an old-format
confirmation reservation/acceptance: the new install preserved its hash,
evidence, delivery proof, exact purchase replay and actual incoming reply source.
Reinstall creates no historical delay. The disposable database was removed;
no primary data or provider was used by these checks.

Guarded local rollout selected source 8d22282 while worker effects were paused
after atomic checks of both durable queues. Affected SQL installed twice. All 35
table counts/fingerprints stayed unchanged, normalizing only the new nullable
merchant notification source_delay_id column (NULL on every historical row).
Canonical commerce definitions and exact historical acceptance/reference/reply
projections also stayed unchanged: three accepted merchant notifications still
prove acceptance, and two old confirmation reply sources remain valid.

The new RPC is service-only. Its unknown-fact path returned NULL inside an actual
READ ONLY transaction. Only the previously absent capability flag was appended
to the private environment file, preserving mode 0600 and all other content.
Next dev loaded it without a launcher restart or credential extraction. Actual
HTTP denied missing Bearer (403), extra customer input (400) and browser Origin
(403); an authenticated unique unknown order returned 409 with retryable
PURCHASE_FACT_REQUIRED. No accepted event, delay or notification was created.
The original worker configuration was restored after the data checks.

Actual staff browsing showed the enabled capability, separate shipment section,
original accepted confirmation and skipped promotional follow-up. Manager setup
contained exactly eventId/kind/externalOrderId/occurredAt; Operators saw the data
without setup controls. Desktop document/body widths were 1280px; mobile remained
375px with both collapsed and expanded setup (shipment/sample width 263px).
Screenshots were saved. Manager/Alex and the viewport were restored and the
temporary tab closed. All 35 normalized fingerprints and historical proof stayed
unchanged through API and UI checks. No positive primary delay, live Telegram
delivery, model request, cloud Zap, public tunnel or hosted rollout was initiated.

PR #86 merged normally as 3545769, and the original checkout returned to that
main revision with health 200. GitHub CI job 123844662773 did not start because
of the account payment/spending restriction; local checks above executed.

After separate explicit human approval, the actual local adapter accepted one
delay for Alex's existing Utility Trouser merchant fact, using stable event
`c38-alex-shipment-delay-20261029-v1`. The existing worker recorded one accepted
Telegram delivery, message 87, on attempt one. Exact-body HTTP replay returned
the same event receipt and made no second reservation or accepted delivery.
Counts increased by exactly one logical delay, delay event, notification,
reservation, accepted evidence and ingest event. All 23 other protected table
fingerprints and every historical row in the six affected tables were preserved.
No order, product, preference, consent, recommendation or model state changed.
The exact approved text was verified from the unchanged immutable source and
deterministic sender; Telegram stores acceptance and message ID, not echoed text
or a read receipt. This was one local endpoint/provider check, not a cloud Zap
or hosted rollout.

## Cycle 39 — fresh recommendations after shopping controls expire

Separate a customer's request for a new edit from the expired shopping session.
The first card for a verified linked customer replaces its short refresh control
with a 30-day request-only control. Admission captures current context and a new
fixed 15-minute processing window; intake never runs a model or sends cards.
Existing shopping/feedback controls and shared-demo behavior remain unchanged.

One immutable consumed handle identifies one request across later context changes
and repeated callback delivery. A customer can have one unresolved new-origin
request across handles, while a blocked unused handle remains available later.
Legacy short refresh requests keep their separate revision-based deduplication.
This is a bounded admission rule for this path, not an account spending limit.

Managers can explicitly release an uncertain new-origin request without retrying
or sending. The disposition preserves the original uncertainty, fences future
processing and frees the admission slot. Late accepted evidence remains visible.
It does not renew the consumed button or issue replacement cards. A customer with
no unused control can reply to an accepted message for operator review and an
explicit new experience. Staff history shows origin, deadline and disposition.

Node 24 verification passed 1,853 tests with 109 environment-dependent skips,
production build, sequential typecheck and diff check. The complete suite ran
with two workers after the initial unrestricted runner stalled. Independent
Astra review approved the UI, TypeScript and combined persistence design. Its
one release-isolation finding was repaired with a READ COMMITTED guard after
historical receipt replay and independently source-reviewed.

Canonical disposable verification passed ten two-connection races and a separate
old-snapshot check that commits accepted proof in another connection before
denying fresh release. Exact committed manager replay still works under that
older isolation. A true pre-C39 upgrade used the shopping/feedback SQL from
3545769, preserved old command fields and exact callback JSON, and allowed legacy
and fresh-origin requests with the same source and context revisions to coexist.
Real task/reasoning/accepted-child proof established late acceptance after
disposition, expiry and policy withdrawal without new task/model work. Reinstall,
private grants, source expiry, registration limits and canonical reset rollback
passed. The disposable database was removed; these checks used zero providers.

Guarded primary rollout selected source ab6a185 with effects paused after checking
all durable queues were terminal. The shopping and feedback installers ran twice.
All 40 protected table counts/fingerprints stayed unchanged, normalizing only the
new legacy-origin/source-handle columns. Existing merchant and refresh acceptance
proof and canonical commerce definitions were unchanged. New consumed-handle and
disposition tables stayed empty; existing commands remained legacy-origin. All
three new RPCs are service-only. The original worker setting was restored, with
no environment edit or process restart.

Actual Manager and Operator browsing preserved Jordan's earlier accepted refresh,
source product, request ID and original 15-minute deadline. The accepted legacy
record offered no release action. Mounted tests establish the Manager-only new
uncertain-request review and disposition behavior. Desktop document/body widths
were 1280px with a 946px history panel; mobile stayed 375px with a 339px history
panel and expanded record. Screenshots were saved. Manager/Alex and the viewport
were restored, and the temporary tab closed. All 40 snapshots and acceptance
projections stayed unchanged through these checks. No new card set, promotional
message, model call, preference, consent or purchase was created by the rollout.

## Cycle 40 — global handoff for blocked customer requests

Investigations now has a separate blocked-request filter and full scoped count.
It finds fresh requests still holding the admission slot even when uncertainty
was already acknowledged or a processing failure is confirmed. Older unrelated
activity cannot bury them behind the general 50-row history limit. A live lease
remains visible while release is disabled. Existing review counts and raw worker
queue facts retain their meaning.

Global detail shows the fixed deadline, current release eligibility and immutable
Manager disposition. The Manager action binds the inspected source customer and
version, including when another customer is selected in the sidebar. It reuses
the C39 endpoint and exact customer-history idempotency key. Release remains
separate from phase acknowledgment, does not renew the original button or send,
and retains late provider proof. A historical mutation receipt never replaces a
newer canonical source outcome in the UI.

Node 24 checks passed 1,876 tests with 109 environment-dependent skips, production
build, sequential typecheck and diff check. Independent Astra review approved backend, UI and canonical
evidence after repairing a late-response journal race: a failed original response
could otherwise restore uncertainty after a remounted recovery had confirmed the
release. The mounted regression passes; a Vite pretransform restoring only the
old catch reproduced the exact failure without reverting shared source.

Canonical disposable verification upgraded the investigation SQL from exact
6e3cbe2, preserving original projection fields, acknowledgment replay, business
hashes and raw health. Fifty-five older unrelated rows occupied All activity's
50-row snapshot while all five blocked matches remained discoverable. Unknown,
acknowledged, confirmed-failed and live-lease cases passed, as did actual failed
request release/replay, separate uncertainty counts and late accepted proof before
wrapper reconciliation with disposition retained. Two real lock waits cover both
acknowledgment/release orders. Read-only service access, private grants, corrupt
receipt rejection and immutable reinstall passed. The disposable database was
removed and no provider was called.

Guarded primary rollout selected source 5ac393f with worker effects paused, then
installed the investigation SQL twice and restored the original setting. All 43
table counts/fingerprints, C39 request/release authority definitions, canonical
commerce functions and historical merchant/refresh acceptance projections stayed
unchanged. No release, acknowledgment, model, message or purchase was created.

Actual Manager browsing showed selected-customer activity nine and all-customer
activity seventeen, with zero blocked requests in the retained dataset. Both
staff roles could read the new blocked filter. Positive Manager release and
cross-customer recovery states are covered by mounted and canonical tests, rather
than newly fabricated primary failures. Desktop stayed 1280px with a 946px panel.
The initial four-filter mobile row overflowed to 388px; the scoped wrapping repair
in 1c36211 restored document/body to 375px, panel to 339px and filter group to
303px. A production build passed after that CSS-only change. Screenshots were
saved, Manager/Alex and the viewport restored, and the temporary tab closed.
All 43 snapshots and acceptance projections remained unchanged afterward.

PR #88 merged normally as 6303511; the original checkout returned to exact main
with health 200. The temporary proof branch was ancestry-checked and removed.
GitHub CI job 123867935400 did not start because of the account payment/spending
restriction; the local checks above executed. Untracked creative output and
.DS_Store were preserved alongside the private environment file.

## Cycle 41 — independent workflow queue progress

The worker previously awaited a single HTTP dispatch globally. A recommendation
could hold every unrelated queue until its response or 110-second client timeout;
idle work also added two seconds before the next queue. A real isolated spawned
worker reproduced missing later customer-reply and merchant requests while a
recommendation response remained held open.

One serial loop now services each enabled queue independently, with its own
dispatch controller and interruptible idle/error cooldown. Completed work can
continue immediately. Shared observations advance in completion order. Signal
handlers precede startup heartbeat, stopping gates every loop/timer, all active
requests and cooldowns are aborted/joined, and an in-flight heartbeat is joined
before a fresh bounded final stopped observation. Unexpected loop failure stops
siblings and retains unsuccessful exit for existing supervision.

The dispatch parser, timeout, local authorization, launcher, queue RPCs and
business policy are unchanged. Four or five client-observed requests can be in
flight; a timed-out server invocation can continue, so this is not a model budget
or provider-concurrency cap. Work within each individual queue remains serial.

Node 24 verification passed 1,885 tests with 109 environment-dependent skips,
production build, sequential typecheck, worker syntax and diff checks. Ten real
HTTP runtime tests cover progress after a held recommendation, all reply-flag
combinations, per-queue serialization/cooldowns, completion-order heartbeat
snapshots, startup/idle/active shutdown and a held periodic heartbeat before
final stop. The old serial source failed the targeted missing-progress assertion;
the new source passed. Two dispatch-classification tests and the existing queue
selector test also passed. Tests use sanitized environments, fake credentials,
ephemeral loopback servers and joined/killed child cleanup, with no primary
business queue or provider. Independent Astra source and runtime-evidence review
found no remaining blocker.

Guarded rollout selected source 2684382 with all five queues terminal and effects
paused. Only the verified idle workflow worker received SIGTERM. Its existing
launcher restarted it with the private configuration already held in memory;
neither process environment was read or copied. The old PID exited, the old boot
recorded stopped, and a different PID/boot reported under the same launcher and
working directory. App health returned 200. A later heartbeat contained completed
idle dispatch observations, with one active process and all five queues empty.

The original effect setting was restored after all 43 protected snapshots,
canonical commerce/request/release definitions and historical acceptance
projections stayed unchanged. No SQL migration, environment edit, launcher/Next/
Telegram restart, provider message, model call, purchase or new business action
was used by the rollout. Runtime loaded-source and idle-supervision evidence is
separate from the isolated held-request concurrency tests above.

PR #89 merged normally as 37a6dfd. Original and managed checkouts returned to
merged main; the temporary proof branch was ancestry-checked and removed without
another worker restart. The new boot remained reporting and app health returned
200. GitHub CI job 123875021289 did not start because of the account payment/
spending restriction; local verification above executed.

## Cycle 42 — transactional notices progress inside mixed families

Canonical purchase and merchant work now have disjoint transactional and
recommendation claim lanes. Confirmations and factual shipment-delay notices use
transactional lanes; personalized follow-ups and canonical approved recovery
offers use recommendation lanes. The worker replaces the two generic family
loops with four fixed lane URLs, giving six loops or seven with replies enabled.
Existing job IDs, receipt keys, source authority and generic interfaces remain.

Every mutation-bearing claim scan is lane-scoped, including canonical contact
cleanup and both recovery scans, while exact generic wrappers retain the former
all-lane behavior and default lease. Processors reject wrong/changed workflow
classifications before effects and pin source/customer/contact identity across
guard/checkpoint responses. A valid rule-revision refresh remains current policy,
not immutable provenance; Astra identified that distinction and the one-field
binding repair has a reproduced red/green confirmation regression.

Observation identities add the four explicit lanes while raw health remains five
logical queue rows. UI labels distinguish order updates from recommendations and
explain the aggregate counts. Last dispatch remains one completion observation.
Client-request bounds are not provider-concurrency or spending limits, and work
within one lane/shared transport can still affect latency.

Node 24 verification passed 1,926 tests with 109 environment-dependent skips,
production build, sequential typecheck, worker syntax and diff checks. Real HTTP
tests held both recommendation lanes and required later same-family transactional
requests, with all flag combinations, exact six/seven lane URLs and C41 lifecycle
behavior preserved. Controlled UI tests cover nine dispatch identities and five
unchanged raw rows. The old generic routes and strict auth/query boundaries pass.

Canonical disposable verification installed the three owning SQL files from
exact pre-C42 revision 37a6dfd before two upgrades, preserving all existing rows,
active lease DTOs, source replays and accepted evidence. Seven workflow kinds and
twenty opposite-state snapshots pass in both directions, including queued,
unbound, expired and ambiguous work. Ten actual two-connection races cover held
opposite lanes and generic/lane/same-lane duplicate prevention. Genuine delay and
approved-offer proof reconciles before withdrawn policy; unknown reservations
retain their original keys/evidence. Nine heartbeat identities preserve five raw
rows. Private grants, service-role claims, reinstall and reset rollback pass; the
disposable database was removed, with zero providers. Independent Astra review
approved the final source, focused tests and canonical evidence.

Guarded rollout selected compatible source bf28bff with effects paused and all
five logical queues terminal. The three SQL owners installed twice without
changing any of the 43 protected snapshots or historical acceptance projections.
All four generic/lane claim interfaces are service-only; the two generic defaults
and distinct signatures remain. Four rollback-only service-role lane calls
returned empty results. The old generic worker stayed compatible until the SQL
and heartbeat allowlist were ready.

Only the verified idle workflow worker received SIGTERM. The existing launcher
replaced it under the same parent and working directory, without reading either
process environment. The old boot stopped and the new boot reported completed
idle dispatches with one active process and exactly five empty logical queues.
Bounded existing server-log status lines showed HTTP 200 for all four new lane
selectors. App health returned 200. The original effect setting was restored
after an independent data/authority/proof comparison passed.

Actual Manager and Operator views displayed the live Checkout · recommendations
identity and the five unchanged aggregate rows. Desktop document/body stayed
1280px with a 946px health panel; mobile remained 375px with a 339px panel and a
contained horizontal queue-table scroll region. Screenshots were saved, then
Manager/Alex and the viewport restored and the temporary tab closed. All 43 data
snapshots and acceptance projections remained unchanged. No primary provider,
model, purchase or other business action was initiated by these checks.

## Cycle 43 — completed observations for each dispatch lane

The worker now retains the latest completed client observation for every dispatch
identity in its current process. An idle lane no longer hides another lane's
error before a heartbeat is saved. A held first request remains unobserved, and a
new process starts with an empty list. No additional queue processing or provider
action is introduced.

The existing Workflows health panel shows the selected process's own status and
server-observed completion times separately from aggregate active processes.
Five raw queue rows remain unchanged. Legacy workers have explicitly labeled
single-observation visibility. Failed reads retain historical data with current
visibility marked unavailable.

The compatible SQL-first upgrade preserves the original five-argument heartbeat
and old health response. Modern observations use distinct v2 RPCs, immutable
per-process format, bounded closed identities, global sequence fences, row locks,
and timestamps that exact replay cannot refresh. Process history retention is
unchanged; the bound applies to the latest entries within each process.

Verification: Node 24 full suite passed 1,943 tests with 109 environment skips;
production build, sequential typecheck, syntax and diff checks passed. The later
added real HTTP-child retention/restart case passed in the focused 27-test run.
UI coverage includes error plus idle, legacy/empty/restart visibility, exact TTL
boundary, stopped newest process with another active, and historical failed reads.
The canonical disposable verifier installed pinned pre-C43 health from 2616402,
then upgraded twice, preserving legacy replay/JSON and all business rows. It
verified existing-lane error replacement, unchanged other-lane timestamps, exact
replay, strict malformed/retroactive/mode rejection, three real held-row races,
nine identities with five raw queues, service-only ACLs, no default overloads,
reinstall and reset rollback. The disposable database was dropped. Astra approved
immutable source 74c6b107, tests 529e0ddc and verifier 156e588d after two verifier
evidence gaps were repaired and rerun.

Local rollout installed SQL twice while claims were paused and the old worker
continued reporting through v1. The compatible API/UI recognized that legacy
process. Only the verified supervised workflow worker was then stopped; its
existing launcher replaced PID 8516 with 54062 under parent 19420. New process
boot d6e866d5-5938-49d2-a28f-2684a7bb3a8b reports seven coherent per-dispatch entries
and one active process. The original enabled configuration was restored. All 43
protected business table counts/fingerprints, core commerce/request authority,
and historical delivery projections stayed unchanged. No new customer message,
provider/model action, purchase or hosted rollout was performed.

Actual Manager and Operator Workflows views showed the observations. Desktop
body/document widths were 1280px with a 946px panel; phone widths were 375px with
a 339px panel, seven wrapped rows and no page overflow. Screenshots were saved.
Manager/Alex and the default viewport were restored; the owned tab was closed.

## Cycle 44 — workflow suggestions remember Manager review

A Manager can keep an enable suggestion paused for its exact rule revision. The
saved immutable decision suppresses that suggestion through polling and reloads;
it changes no rule, revision or queued job, and later explicit activation remains
available. A later revision can produce another suggestion. The existing Apply
contract stays unchanged.

The receipt captures organization-wide aggregate evidence after the rule lock:
completed canonical purchases in 24 hours and, separately, current consent/message
preferences permitting the category. These populations need not overlap, and the
counts establish neither contact readiness nor measured workflow performance.
History shows up to 20 saved receipts. Exact requested-revision matching remains
independent of that limit, preventing older reviewed suggestions from resurfacing
when the rule read and decision read observe different moments.

The fixed-action Manager endpoint derives all authority, proposal identity and
evidence server-side. Exact mutation replay precedes current conditions; new
work uses READ COMMITTED and the activation rule lock. Unique decisions, immutable
storage, atomic receipt/event persistence and stable UI retry keys preserve lost
response recovery. Refresh/role fences and locally confirmed receipts protect
against stale reads and late rejected requests. Primary rollout installs only
new SQL capabilities before the compatible API/UI; no live decision or customer
message is needed to verify the existing local data stays unchanged.

Verification: Node 24 full suite passed 1,980 tests with 109 environment skips.
Production build, sequential typecheck, JavaScript syntax and diff checks passed.
The 19 mounted UI tests cover same-key recovery, remount/readback, old polls,
late rejection/success, role changes, independent workflows/later revisions and
invalid receipts. A small final copy-only patch passed these same 19 tests.
Astra approved source 9897bce4, tests 07380fab, verifier fae2dca3, and copy 1a0a0f78.

The independently rerun canonical disposable verifier installed pre-C44 baseline
21be3dc and upgraded twice around a genuine existing purchase receipt. Four real
lock-wait races cover concurrent decisions, activation in both orders, and a
purchase crossing the 24-hour evidence boundary during the rule lock wait.
It also checks disjoint evidence populations, exact requested revision matching
beyond 20 history entries, replay after evidence decay/activation, atomic audit
rollback, service-only ACLs, READ ONLY projection, full protected row preservation,
reinstall and reset rollback. The disposable database was dropped; providers and
models were not called.

Primary local SQL installed only the new capability twice before selecting the
compatible API/UI. All 92 preexisting table fingerprints (excluding active worker
heartbeat rows) and all existing function definitions remained unchanged. The new
decision table stayed empty. Actual authenticated Manager and Operator workspace
GETs returned the new empty matching/history projection; both existing workflow
rules retained their revisions and active state. No process was restarted: worker
PID 54062, parent 19420 and boot d6e866d5-5938-49d2-a28f-2684a7bb3a8b stayed fresh
with seven observations, five idle queues and the original enabled configuration.

Actual Manager and Operator browser views rendered the review/history section;
read-only refresh worked. Existing active rules correctly produced no suggestion,
so no primary review or policy action was fabricated for the screenshot. Desktop
document/body widths were 1280px; phone widths stayed 375px with a 339px section.
Screenshots were saved. Manager/Alex and the default viewport were restored, and
the owned tab was closed. Private configuration and retained files were preserved.
No live decision, purchase, provider/model call, customer message or hosted rollout
was performed.

## Cycle 45 — attributed proposal activation with exact-intent recovery

Applying a workflow suggestion now has a separate Manager command and immutable
activation receipt. The receipt records the source proposal, before/after rule
revision, Manager and fresh aggregate evidence. Manual rule controls and C44
keep-paused decisions retain their existing contracts; a kept-paused suggestion
cannot be activated through the attributed proposal path.

Every valid domain result is terminal and saved under its exact request key,
including RULE_CHANGED, KEPT_PAUSED and INSUFFICIENT_EVIDENCE refusals. This fences
a delayed original request that reaches storage after its retry was refused.
A later explicit intent can use a new key, while the original still replays its
saved refusal. Existing mutation receipts provide command storage; the new private
activation table supplies source-revision uniqueness and historical attribution.
A successful new command changes the rule once and saves receipt/event atomically;
the action itself enqueues no job and invokes no provider.

Pending intent recovery persists before submission, survives disappearing cards
and reloads, and requires exact-key command proof. Enabled settings or another
activation receipt cannot resolve a different intent. Null reads and HTTP failures
stay unknown. Recovery controls remain outside proposal cards; verified terminal
outcomes permit clearing only their matching pending request. Capacity/storage
failure blocks replacement requests rather than evicting unresolved ones.
Historical receipts never overwrite current settings. Enabling applies current
policy that existing guards can consult for already queued work as well as later
purchases; no future-only effect is promised.

Verification: Node 24 clean full rerun passed 2,039 tests with 109 environment
skips in 37.64 seconds. Production build, sequential typecheck, JavaScript syntax
and diff checks passed. Focused UI coverage contains 30 activation and 19 C44 cases;
58 focused backend tests passed. A final intent-specific refusal-copy correction
passed the same 30 activation UI tests. Astra approved source 449e34fd, tests
fc6a4548, SQL 6d20de5d, verifier d83aef7b, harness e6ecd1e6 and copy a84d300c.

The initial full run stalled inside the preexisting boot-test mocked SQL child,
before the unchanged workflow-job installer. After checking the owned process
chain and fixture path, only that mocked child was stopped. The runner completed
with 2,038 passes and the one expected interrupted boot-order failure. The fixture
launcher now has a 30-second forced timeout and explicit spawn error/signal/status
diagnostics. Its 8 isolated tests passed; the subsequent clean full suite passed.
This bounds failure reporting and does not claim to fix the unreproduced stdin
stall. App and real worker processes were untouched.

The independently rerun canonical disposable verifier pinned baseline 5d92ef3,
preserved old function definitions and C44 wire/results, and passed seven actual
held-lock races. It verifies uncommitted outcomes stay unknown, a saved refusal
fences late same-key requests even after new evidence or another key's activation,
source matching outside the latest-20 history, READ ONLY outcome/projection reads,
atomic command/audit rollback, service-only ACLs, protected business rows, reinstall
and reset rollback. The disposable database was dropped; controlled tests made
zero provider or application-model calls.

Primary rollout installed only the additive SQL twice before API/UI selection.
All 93 preexisting table fingerprints (excluding active heartbeat rows) and every
existing function definition remained unchanged; the new activation table stayed
empty. Actual Manager and Operator workspace reads returned empty activation
matching/history projections with unchanged active rule revisions. Both roles'
exact-key outcome reads returned command:null and created no mutation receipt.
Worker PID 54062, parent 19420 and boot d6e866d5-5938-49d2-a28f-2684a7bb3a8b stayed
fresh and enabled, with seven idle observations and five empty queue aggregates.
No process restart or actual activation was performed.

Actual Manager and Operator browser views displayed activation history and the
read-only refresh remained available. Existing active rules correctly produced
no pending suggestion or activation record. Desktop document/body widths were
1280px; phone widths stayed 375px with a 339px section. Screenshots were saved.
Manager/Alex/default viewport were restored and the owned tab closed. Private
configuration and retained files were preserved. No customer message, purchase,
new application-model request or hosted rollout was initiated for this upgrade.

## Cycle 46 — legitimate empty edits do not become delivery uncertainty

Valid feedback, budget, stock and purchase exclusions can leave no eligible
recommendations. A current explicit empty canonical proposals checkpoint now
finishes skipped/NO_RECOMMENDATIONS before model setup, reservation or delivery.
The finish RPC validates that outcome atomically after accepted-proof precedence,
customer locking and a fresh policy/task read. Prior started work or evidence
cannot be downgraded from uncertainty; missing/malformed proposals are not empty.
Historical uncertain commands are not rewritten or retried.

The storefront explains a verified empty personal edit and retains Saved choices,
Clear and Explore all pieces. Loading, failed, stale, mismatched and wrong-customer
reads do not display that explanation. Refresh history labels only the exact saved
skipped/NO_RECOMMENDATIONS combination. A new press on an already-used request
control can explain the saved empty result through the existing acknowledgment;
exact callback replay and consumed-handle authority remain unchanged. No vote or
eligibility rule is automatically cleared, and no extra message is sent.

Verification: Node 24 full suite passed 2,086 tests with 109 environment skips.
Production build, sequential typecheck, verifier syntax and diff checks passed.
Focused backend checks passed 175 tests; focused UI passed 33. Astra approved
frozen source 1e26f937, tests bdb44b4b and verifier 24ce4908. The original UI worker
hit model capacity; the replacement completed the scoped UI slice without
changing the hook or wire contracts.

The independently rerun disposable verifier pinned d72ac8e and confirmed that
only the finish function definition changed. Upgrade/reinstall preserved every
existing row. Its fixture records one eligible product's exclusion, verifies no
eligible item remains, and supplies an explicit empty payload through canonical
task RPCs; it is a SQL contract test, not execution of the JavaScript ranker.
Worker/UI tests cover the corresponding task and persisted feedback revision
flows. Two actual customer-lock waits cover consent withdrawal and canonical task
cancellation. Malformed arrays/bindings, prior flags/steps/references/reservations,
accepted-proof precedence (with synthetic accepted receipts), stale isolation,
legacy feedback regression, ACLs and reset rollback passed. Stale legacy fixture
assumptions were aligned with current deadline immutability and reset ownership.
The disposable database was dropped, with zero provider/application-model calls.

Primary rollout installed the reviewed SQL twice before selecting a8d4e18.
All 94 table fingerprints and every other existing function definition remained
unchanged; the reviewed finish hash was pinned and preserved after runtime reads.
No rows were backfilled or reclassified. Worker PID 54062, parent 19420 and boot
d6e866d5-5938-49d2-a28f-2684a7bb3a8b remained fresh/enabled with seven idle dispatch
observations and five empty queue aggregates. No process was restarted.

Actual browser regression used Alex's existing nonempty edit: nine picks remained,
Explore all pieces displayed 30, and returning restored nine without an empty
explanation. Desktop document/body widths were 1280px; phone widths stayed 375px.
Screenshots were saved. Manager and Operator read/refreshed the existing empty
request history without a false empty-edit label. The positive empty-state UI
cases remain controlled mounted tests; no primary votes, Clear, fresh request or
synthetic empty command was submitted to manufacture a screenshot. Manager/Alex
and the default viewport were restored and both owned tabs closed. Private
configuration and retained files were preserved. No customer message, purchase,
new application-model request or hosted rollout was initiated.
