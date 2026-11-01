# Dew Edit accelerator demo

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

The default URL is `http://127.0.0.1:3016/demo`. Its fixed database is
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

## Presenter setup

1. Open `/demo` as Operator, the customer storefront separately, and Telegram if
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

Browser, provider and recording checks must be reported separately from these
HTTP/database checks. A backup recording and real Telegram delivery are not
established by this verification record.

### Final implementation evaluation — October 31, 2026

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

Presentation checks still open: a configured live Telegram acceptance check and
an actual backup video of the three-minute walkthrough. Browser tools available
in this session supplied screenshots and interaction testing, but no recording
capability. These are not represented as completed release gates. Public hosted
access, real merchant onboarding and real payments remain separate milestones.

GitHub's Ubuntu check exposed two preexisting test portability assumptions:
`/private/tmp` and `/opt/homebrew/bin/python3`. The tests now use the operating
system temporary directory and `python3` from PATH. All eight affected tests
passed locally; the exact pushed head must also pass the Linux CI merge check.
