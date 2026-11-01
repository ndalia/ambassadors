# Dew Edit workspace runbook

Dew Edit is a fictional creator-led skincare brand. Twelve synthetic customers
and eight original products demonstrate personalized growth, VIP care, support
recovery and reviewed workflow reuse. There are no real payments or claims of
measured retention lift.

## Start and preserve state

Prerequisites are the same as the original local demo: Node.js 24, PostgreSQL on
loopback port 54329, and PostgREST. Start from the repository root:

```sh
PATH=/opt/homebrew/opt/node@24/bin:$PATH npm run demo -- --scenario=skincare
```

The default URL is `http://127.0.0.1:3016/growth`. Its fixed database is
`ambassadors_skincare_demo`; the original `ambassadors_demo_20261028` is separate.
PostgREST and its prefix proxy use ports 55442 and 55443. Next.js uses
`.next-skincare`. Explicit local port environment overrides remain available.
Startup installs the existing domain capabilities before the skincare-specific
attributes and launch policy. It initializes the scenario once; subsequent
ordinary starts preserve activity and launch timestamps.

To prepare another presentation, first confirm the skincare activity can be
discarded, then run:

```sh
PATH=/opt/homebrew/opt/node@24/bin:$PATH npm run demo -- --scenario=skincare --reset-only
```

Clear browser storage for this origin afterward. Reset restores twelve customers,
eight products, the draft Dew Drop campaign, Jordan's historical completed order,
and fresh launch times. It does not reset the original apparel database.

## Prebuilt presentation server

For presentation or recording, build once and serve the compiled app without
route compilation delays:

```sh
AMBASSADORS_NEXT_DIST_DIR=.next-skincare-build \
PATH=/opt/homebrew/opt/node@24/bin:$PATH npm run build

AMBASSADORS_LOCAL_TELEGRAM_ENABLED=false \
AMBASSADORS_DURABLE_WORKFLOWS_ENABLED=false \
PATH=/opt/homebrew/opt/node@24/bin:$PATH \
npm run demo -- --scenario=skincare --production
```

The production launcher requires `.next-skincare-build/BUILD_ID` before opening
or changing the database. `--production --reset-only` can still reset the
explicitly selected isolated scenario without starting a server or requiring a
build. The apparel production mode uses `.next`; ordinary launches retain
`next dev --webpack`. Build again after changing source files.

This mode serves the same local fictional workspace on loopback. Its local
personas and simulated commerce do not establish a hosted merchant deployment.
The existing local A2A production-mode gate remains in force; protocol smoke
checks use the separately documented development or hosted configurations.

## Presenter setup

1. Open `/growth` as Operator, the customer storefront separately, and Telegram if
   live messaging is configured. Confirm the visible brand is Dew Edit.
2. Check the twelve-person audience and compare Maya, Jordan and Priya. Maya is
   VIP and eligible for Cushion Lip Veil before public release; the others receive
   alternatives based on their saved routine preferences, feedback and budget.
3. Preview and launch the named Dew Drop campaign. A preview is a saved offer
   snapshot; later customer context can change current recommendations.
4. Keep Maya's storefront ready for a single-item explicit approval. The lip drop
   has no online stock and sufficient reserve stock, creating the intended
   fulfillment exception.
5. Prepare the Operator inbox and Manager approvals in the staff workspace.
   Operator evidence and manager approval are separate persisted actions.
6. For Jordan's support example, use his existing canonical completed order.
   Record fictional delay evidence, propose an eligible exact recovery item, and
   approve its fixed quote as Manager. Do not claim an actual carrier integration.
7. For approved reuse, select the seeded second VIP Noor
   (`customer-00000000-0000-4000-8000-000000000004`) in a customer storefront.
   Fresh consent is still required. The same bounded reserve policy should now
   fulfill the purchase without another human case.

Do not spend presentation time setting up provider credentials. The core story
works without model or Telegram calls. A configured live Telegram message is
provider accepted when its receipt says accepted; that is not proof it was read.

## No-provider HTTP rehearsal

Use a fresh skincare seed. Start the app with provider delivery and the workflow
worker disabled:

```sh
AMBASSADORS_LOCAL_TELEGRAM_ENABLED=false \
AMBASSADORS_DURABLE_WORKFLOWS_ENABLED=false \
PATH=/opt/homebrew/opt/node@24/bin:$PATH \
npm run demo -- --scenario=skincare
```

Then run:

```sh
PATH=/opt/homebrew/opt/node@24/bin:$PATH \
node scripts/verify-skincare-demo.mjs --confirm-demo-mutations
```

The verifier permits only an exact loopback origin, checks the Dew Edit audience,
requires a fresh rehearsal, and refuses an enabled or active workflow worker.
It creates actual local consent, offer, order, case and approval records. It does
not reset the database or send messages. For another origin, set
`AMBASSADORS_DEMO_URL` to the exact loopback origin.

It checks distinct customer recommendations, campaign replay, locked VIP access,
missing consent, private customer boundaries, one-time credential delivery,
server pricing, duplicate orders, operator evidence, separate manager approval,
second-customer playbook reuse, correct recovery order, fixed approved quote,
customer-visible redemption, and receipt-derived revenue separated from seeded
history. A successful run prints only outcome counts and non-secret receipt IDs.

Reset and repeat the same rehearsal before declaring repeatability. Separately
verify the browser at 375, 768 and 1440 pixels, the Telegram path when configured,
and reload/restart persistence. Record a backup of the exact rehearsed story.

### Authenticated ingestion rehearsal

Enable `AMBASSADORS_ZAPIER_CUSTOMER_UPDATES_ENABLED` and
`AMBASSADORS_ZAPIER_CATALOG_UPDATES_ENABLED` with a dedicated random
`AMBASSADORS_ZAPIER_TOKEN` of at least 32 characters in the server environment.
Keep provider sends and workflow workers disabled. Supply that same credential
to the verifier through its environment, or a private file outside the repository:

```sh
AMBASSADORS_ZAPIER_CREDENTIAL_FILE=/absolute/private/credential-file \
PATH=/opt/homebrew/opt/node@24/bin:$PATH \
node scripts/verify-skincare-ingress.mjs --confirm-demo-mutations
```

The verifier uses Drew and the travel cleanser rather than the three main
presentation customers. It checks actual persisted beauty updates, changed
canonical ranking, authentication, unchanged exact replay, stale-source refusal,
changed-payload conflicts, and rejection of injected VIP/launch authority. It
restores the original fixture values through new source events, retaining the
source audit trail. It creates no orders or provider calls.

## Integration boundary

Customer preferences and product attributes are canonical domain data. Seeded
records and authenticated Zapier-shaped updates use those records; transports do
not determine launch eligibility, price, consent or workflow authority. Source
timestamps and receipts distinguish historical imports from current state.
See the additive skincare ADR in `docs/03_API_CONTRACTS.md` for wire types.

The presenter demo remains loopback-only. Cloud Zapier connectivity, hosted
identity/onboarding and real commerce are separate releases. Cohort examples
demonstrate shared personalization behavior, not a production load benchmark.

## Verification record

On October 31, 2026, two full HTTP/PostgREST/PostgreSQL rehearsals passed with an
isolated skincare reset between them. Each produced three new receipt-backed
orders, 6,060 cents of simulated revenue, one resolved fulfillment case and one
approved playbook reuse. Two seeded historical orders remained separately
counted. The fourth VIP Noor supplied the second-customer fresh-consent reuse.

A final source rehearsal also passed after the protocol and Telegram-photo
repairs. It additionally checked that Jordan's canonical customer-agent proposals
exclude his seeded purchase and match the campaign ranking, and that both drop
receipts link to matching saved pre-purchase campaign offers. This association is
not a claim of causation. The isolated scenario was then reset to zero new orders,
two historical orders and a draft campaign for presentation.

An ordinary launcher restart preserved all three second-rehearsal receipt IDs
and the same revenue total. The authenticated ingestion rehearsal also passed
against real local persistence, including duplicate/stale/conflict behavior and
restoration. A separate direct non-VIP order with forged consent was rejected.
These checks used disabled provider delivery and no active workflow worker; no
Telegram message or model request was made by these verifiers.

Browser, provider and recording checks are reported separately below. These
HTTP/database checks alone do not establish provider acceptance or a recording.

### Initial milestone evaluation — October 31, 2026

The final Node 24 suite passed 2,118 tests; 109 environment-dependent cases were
explicitly skipped. The isolated Webpack production build passed. Typecheck and
diff checks passed. Real local SQL tests separately covered VIP withdrawal after
consent, withdrawal before human completion, opening/public-release boundaries,
no side effects on rejection, malformed attributes and service-only permissions.

Actual browser checks covered the story and storefront at 375, 768 and 1440 pixels,
with no document overflow. An unchecked consent control prevented confirmation;
explicit consent completed a simulated $32 purchase with a saved receipt and
updated the next recommendations. A non-VIP storefront showed the locked drop
and public-release time. That extra browser activity was removed by the final
reset of the isolated skincare scenario.

Independent review found and resolved a fresh A2A purchase-history mismatch.
The final regression preserves committed historical replay. Original local
product images now use an allowlisted multipart Telegram upload; mocked Bot API
checks cover product cards and recovery messages without actual provider calls.
No remaining must-fix source findings were identified for this presenter scope.

Final HTTP rehearsal also verified Jordan's canonical customer-agent proposals
match campaign ranking and exclude prior purchases; both drop receipts reference
matching saved pre-purchase offers. The final seed has 12 customers, eight
products, four early-access-eligible VIPs, two historical orders, zero new demo
orders/revenue, and a draft campaign. Provider/model calls, worker dispatch and
integration ingress are disabled in the app left running for inspection.

At the initial merge, live Telegram acceptance and a backup video were still
open. Later verification is recorded below; the initial checks did not establish
either capability. Public hosted access, real merchant onboarding and real
payments remain separate milestones.

GitHub's Ubuntu check exposed two preexisting test portability assumptions:
`/private/tmp` and `/opt/homebrew/bin/python3`. The tests now use the operating
system temporary directory and `python3` from PATH. All eight affected tests
passed locally; the exact pushed head must also pass the Linux CI merge check.

## Bounded live Telegram verification — October 31, 2026

One explicitly authorized fictional Maya experience completed through the real
worker, existing OpenAI credential, and configured private demo Telegram contact.
All seven dispatch lanes were empty before submission. A stable intent was saved
before the single enqueue; recovery read that exact command without resubmission.

- Experience `f73936e5-88a6-462c-be2c-a2187caf772c`: accepted, attempt 1.
- Model receipt `ef829460-13ee-4314-b84b-ace7010ff924`: ready,
  `gpt-5.4-mini-2026-03-17`, 427 input tokens and 232 output tokens.
- Intro receipt `28316468-bd09-42d3-aa4e-b187a4d6497b`: provider message 88.
- Cushion Lip Veil photo receipt `83457a16-33aa-48f9-881f-4d562eb5c0bf`:
  provider message 89.
- Daily Dew Essence photo receipt `37d3dace-5064-4c72-991f-4a9af9e66f9e`:
  provider message 90.
- Everyday Lip Veil photo receipt `a331f86e-5dda-43fe-9ef7-add506f57d73`:
  provider message 91.

The parent and all three original product-photo uploads have accepted receipts
and matching saved contact bindings. Read-only Bot API checks verified the bot
and private demo chat before submission. This establishes provider acceptance,
not delivery, reading, or customer engagement. Provider processes were stopped
immediately after acceptance; no other customer experience or model call was
initiated for this verification.

The original outbound copy was checked for skincare relevance and contained no
Northline, apparel, medical, or implementation claims. Its intro referenced
Ambassadors as the storefront. A subsequent change uses Dew Edit in future
skincare intros and adds a server-verified VIP early-access line to eligible
launch cards. That copy change has mock coverage; the accepted messages above
were not regenerated or resent to claim fresh provider evidence.

Token-free details are retained at
`output/dew-edit/take1/live-telegram-verification.json`, with the immutable
request intent in `output/dew-edit/take1/live-telegram-intent.json`. These were
archived with the first take before later isolated resets; preserve both. They
are historical acceptance evidence, not fresh proof against the current retained
database, and their archived intent must not be reused to send again. The bounded verifier is:

```sh
PATH=/opt/homebrew/opt/postgresql@17/bin:/opt/homebrew/opt/node@24/bin:$PATH \
node scripts/verify-live-skincare-telegram.mjs --confirm-single-maya-experience
```

On the existing intent it performs exact-command readback, including when the
provider worker is stopped. A fresh intent requires enabled transport, an active
worker, and empty dispatch lanes; it can enqueue one Maya experience, generate
one explanation, and send one intro plus three product photos. An unresolved
submission never receives a replacement key or automatic retry. No credentials
or complete destination identifiers are written to its evidence files.

## Captioned backup recording

The completed browser-only recording is
`output/dew-edit/final/dew-edit-demo.mp4` (179.92 seconds, H.264, 1600×1012).
Its captions and sample/simulated disclosure are burned into a separate lower
band, so they remain visible without enabling subtitles and cover no product
controls. The original main-run viewport capture, SRT, scene timestamps, receipt
lineage and export validation remain beside it. The recording has no audio;
`docs/25_PRESENTER_SCRIPT.md` supplies the spoken walkthrough.

The 18–25 second segment is explicitly labeled as an earlier live Telegram
verification run. It uses five seconds of the archived accepted-status capture
plus a two-second hold, not a new send during the main recording. The standalone
`output/dew-edit/telegram-live-verification.mp4` preserves that seven-second proof.
All main-run purchases and human/manager decisions were performed through the
working production UI. The recording ends with three new orders, $60.60 of
simulated order value, one resolved case and one approved reuse; two historical
orders remain excluded. Both drop purchases have matching saved campaign offers.

To record again, use a freshly reset dedicated skincare scenario and the compiled
production launcher with provider calls, workers and integrations disabled. The
recorder refuses nonfresh completed orders, pending cases, or an active worker.
It uses a temporary recorder runtime rather than adding a production dependency:

```sh
npm install --prefix /private/tmp/ambassadors-recording-runtime \
  --no-audit --no-fund --ignore-scripts playwright@1.58.2
PATH=/opt/homebrew/opt/node@24/bin:$PATH \
node scripts/record-skincare-demo.mjs --confirm-recording-mutations
```

Playwright's Chromium and `ffmpeg` must be available. Optional
`AMBASSADORS_RECORDING_OUTPUT` selects the artifact directory. The archived
Telegram insertion is used only when `AMBASSADORS_TELEGRAM_PROOF_VIDEO` explicitly
points to the retained take1 original with its documented source timestamps.
Without that option, the recording shows the current engagement controls and
makes no claim of a new provider send. Review exported frames and decoder results
before using a newly generated video. No personal desktop is captured.

## Product-polish release verification — October 31, 2026

The follow-up suite passed 2,150 tests with 109 environment-dependent skips.
Typecheck and the isolated production build passed. The production UI recording
completed three saved orders, $60.60 in simulated order value, one resolved case
and one separately approved procedure reuse. Read-only receipt lineage confirmed
both drop purchases reference matching saved offers. Responsive checks at 375,
768 and 1440 pixels found no horizontal overflow. The video was decoded and its
exported frames reviewed, including the final receipt and outcome views.

Growth, the storefront and the exception inbox now present normal product work.
Presenter instructions live in `docs/25_PRESENTER_SCRIPT.md`; the final review is
`docs/26_MVP_EXPERIENCE_REVIEW.md`. Explicit sample and simulated-payment
disclosures remain. The operator approval read now aborts obsolete requests and
refreshes safely after remount or focus restoration, with five lifecycle
regressions. The launcher test harness no longer spawns a separate fake SQL
process for each call; repeated focused and full-suite runs passed without
increased timeouts or skipped checks.

The completed recording state is retained for inspection, rather than reset:
three new orders and two separately counted historical orders. All external
provider effects, workflow workers and integration ingress are disabled. The
earlier live Telegram database rows were cleared by deliberate isolated scenario
resets; their token-free immutable evidence and explicitly labeled historical
video clip were preserved. Re-running that original intent after reset cannot
create a replacement send.
