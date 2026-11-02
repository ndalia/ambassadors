# Hosted Dew Edit MVP

## Scope and release gate

The first hosted release is an invited, single-tenant Dew Edit workspace. Customer
and product records are fictional; purchases remain simulated and receipt-backed.
Staff sign in to the relationship workspace. Customers sign in to their own
storefront. The existing local apparel and skincare environments remain supported.

Live invited workspace: **https://ambassadors-mvp.vercel.app**. It runs on the
`ambassadors-mvp` Vercel project and `ambassadors-demo` Supabase project
(`swvvnbnatmxuzfptufkc`). The owner supplies each invited person's account;
customers cannot select a role or another customer's identity.

The user authorized replacing the hosted Northline sample with Dew Edit on
2026-11-01. The prior records were saved to an owner-only local backup before
replacement. Schema migrations never reset or seed tenant data. Provisioning is
an explicit, separately confirmed operation against the selected project ref.

The deployed origin has passed sign-in, refresh, sign-out, customer ownership,
receipt-backed purchase, human approval, reviewed procedure reuse and natural
relationship-worker checks. These establish an invited fictional workspace,
not real merchant onboarding, payments, or production messaging.

## Additive compatibility contract

- `GET /api/v1/auth/config` returns the standard result envelope containing
  `{mode: 'local-demo' | 'supabase', configured: boolean}`. It exposes no keys,
  account list, tokens or role selection. An invalid/unconfigured hosted mode
  fails closed rather than falling back to a local persona.
- Existing login/session/refresh/logout responses remain unchanged. Hosted
  authority comes from verified Auth sessions and active server-owned bindings.
- `/api/v1/portal/*` preserves the existing storefront DTOs under hosted cookies.
  Its customer is always derived from the authenticated customer principal.
  Any supplied customer ID must match; staff sessions cannot impersonate a
  customer through this adapter. The local `/api/portal/*` adapter remains local.
- Hosted customer bindings may refer to a canonical saved customer in the one
  supported tenant. Staff roles remain explicitly bound by the server. Customer
  private agent memory is excluded from staff relationship-brain projections.
- `AMBASSADORS_HOSTED_PILOT_ENABLED` is default off. Enabling it requires the
  managed compatibility schema and successful readiness checks. Original local
  SQL installers retain their loopback and database guards.
- The service-only readiness RPC returns `{version, ready, missing: string[]}`.
  Readiness checks database capabilities and permissions without model calls.
  Worker progress is reported separately from configured enablement.
- Hosted worker dispatch uses a fixed HTTPS origin and a separate scoped secret.
  Browser sessions and caller-supplied actor IDs cannot authorize dispatch.
  Persisted due times, leases, fencing, model budgets and exact replay survive
  process replacement. Provider I/O holds no database locks.
- The selected Vercel team uses Hobby, whose daily cron limit cannot supervise
  the relationship cadence. The initial deterministic observer and internal
  draft executor use separate Supabase Cron jobs through the same canonical SQL
  functions. Each processes one due item per minute in its own transaction,
  with private enablement and overlap guards. Model generation remains disabled;
  the existing authenticated HTTP dispatcher is retained for future model work.

Outbound messaging, external-agent purchase delegation, live merchant imports,
real payments and public self-registration remain disabled for this release.
The deterministic relationship observer is enabled before bounded model planning.
Any enabled model generation retains the existing per-objective budget and
unknown-outcome rules.

## Verification record

On 2026-11-01 the managed foundation and runtime were applied to the selected
`ambassadors-demo` project. Readiness passed with no missing functions or grants.
All five prior order and receipt fingerprints were unchanged by the migrations.
The separately authorized, backed-up tenant replacement then created 12 Dew Edit
customers, eight products and two clearly separated historical purchase receipts.
Fourteen pilot logins were provisioned without sending email; their generated
credentials remain in an owner-only manifest outside the repository.

Local release checks include the full test suite and production build,
six migration trials against fresh and upgraded databases, two provisioning
replay trials, and two scheduler trials. The migration fixture matches all 24
function bodies/configurations in the actual earlier hosted baseline. All 35
ported SQL sections preserve their existing policy definitions.

The deployed HTTPS smoke passed 173 checks with real Supabase Auth: secure
cookies, server-derived identities and roles, customer ownership, CSRF, missing
purchase consent, refresh, sign-out, stale-session denial, audience ranking,
customer context and the canonical catalog/stock reads. It also confirmed the
specific server-side VIP denial when Jordan requested early-access purchase
authorization. It made no purchases, model calls or sends.

An actual Chrome journey on the public origin then recorded all twelve campaign
offers and completed the following actions through the interface, using separate
customer, Operator and Manager logins:

| Action | Saved evidence |
| --- | --- |
| Maya approves Cushion Lip Veil; Operator completes reserve fulfillment | Order `3155d006-8087-4f2b-9825-6c89f56dee83`, receipt `c16e6e97-e18f-4fb8-bc06-f439ff6fb927`, $24.00 |
| Operator records evidence; Manager approves the bounded procedure | Source case `a1ba395d-57e4-4bfa-808e-7014f5cc24dd`, playbook `67a8d06b-1141-4f1b-8691-81c0eef3b572`; initially inactive, then separately approved |
| Noor makes a fresh authorized purchase; approved procedure completes it without another case | Order `cf409e77-3b5b-403f-a36f-f4ff09f4ebe0`, receipt `0525612d-8ab6-4d89-b9d7-91cd7ff2f7fc`, $24.00; one recorded reuse |
| Operator reports Jordan's saved cleanser order delay; Manager approves the exact recovery offer; Jordan consents | Original order `42779a65-d3f1-4ffd-b4e5-01bd5b2f1fdb`; new order `d9f2c727-45c5-4a65-8649-071078a941f0`, receipt `7df371a7-235f-4f59-b1fd-aee7d17e825a`, $12.60 |

The three new receipts total **$60.60 simulated revenue**. The two provisioned
historical receipts total $62.00 and are separate. Offer association does not
establish incremental revenue. Jordan's purchase does not confirm resolution of
the original delivery issue. His new receipt remained visible after refresh.
Chrome's 375px customer viewport had no horizontal overflow or broken images.
Saved campaign offers retain their launch-time selections. Current personal edits
change after purchases, so later product overlap does not rewrite the original
offer or imply that each customer's next edit must always contain unique items.

Both private Supabase Cron jobs have successful real platform runs. Maya's
objective was started through the public UI; its evaluation count advanced on
natural fifteen-minute wakes while browser polling only read status. The
third evaluation ran at 3:16 PM PST after the new purchase, preserving the
waiting objective and saving a 3:31 PM next wake. The one-minute scheduler may
process a due objective on the following tick. The observer and internal draft
executor remain independent of the desktop and
Vercel request lifetime. No model or external messaging calls were made.

The separate fresh-seed HTTP story script did not complete on this workstation:
connection timeouts occurred before business writes, and an earlier attempt
found a verifier-only campaign URL mistake that was corrected and contract-tested.
The successful Chrome journey above is the hosted transaction evidence. Do not
describe the unfinished HTTP script as a passing run or reset the working
workspace merely to retry it.

The hosted migration history predates the repository's current timestamp layout
and contains split original migrations. Apply reviewed compatibility artifacts
by name/hash; do not run an unreviewed `supabase db push` against this project.
The compatibility tests cover the actual 18-table baseline separately from a
complete fresh repository install. External A2A cutover remains excluded.

## Hosted relationship-care verification — November 1, 2026

A later live Chrome run exercised the agent's internal action through the
independent cloud queues. Maya's original objective and deadline were preserved.
An Operator reported a fictional delay against her saved Cloud Comfort Cream
order; the evidence did not itself create an offer or move the next check.

- At 4:51 PM PST the scheduled observer made check nine and proposed delivery
  recovery using the saved order, issue revision and customer preferences. No
  explicit Check now command was used.
- A Manager reviewed the exact Daily Dew Essence quote and authorized one draft
  up to $28.80, for one item and at most 24 hours. Grant
  `d28e378b-2f20-442d-8e7d-b732b574b704` remained tied to that source and quote.
- At 4:52 PM the separate execution job prepared offer
  `5b58603e-62fa-4f39-9b5f-4721d0823460` and saved execution receipt
  `db7ea703-e38e-4e1c-a360-529e0b32515d` as `brand_agent`. The grant became consumed.
  All five existing orders and purchase receipts remained unchanged in count;
  the draft was still proposed and unavailable for purchase without approval.
- At 4:53 PM the observer made check ten and returned to waiting on the exact
  linked offer. It created no repeated proposal or draft.
- The Manager then separately approved the offer. Maya approved the exact new
  one-item purchase in her owned storefront. Order
  `3a7a8b6f-d3af-4bb5-a3f7-394669e2e3c2` and purchase receipt
  `73f408a2-460e-4a71-a906-db29016bc3f3` saved $28.80 at 4:55 PM; the receipt
  remained visible after refresh.

This adds one order to the initial hosted story above: four new orders total
$89.40 simulated order value, excluding the two historical receipts. A recovery
purchase does not resolve or replace the original delivery issue. Model calls,
customer messages and real payments stayed off throughout.

The follow-up also exposed three presentation problems: silent disabling during
session validation, an absent optional personal-agent revision labeled as an
unavailable brain, and recovery wording shown while a fresh request was still
being saved. The fixes preserve authentication, journal/replay behavior and
permission checks. Verification reports now retain each run separately and
record only sanitized request diagnostics on failure. One subsequent smoke
attempt stopped after 111 checks with an unclassified request failure; it is
retained as a failed attempt, not counted as a full passing run. New reports
distinguish transport failures from non-JSON HTTP responses without logging
credentials or raw response bodies.

## Access and operating handoff

- Open the live URL and sign in. Staff land in the workspace; customers are
  restricted to their own storefront. For presentation, use separate browser
  profiles for Operator, Manager and each customer; tabs in one profile share
  the same session. There is no hosted persona picker.
- The owner-only credential manifest is
  `/private/tmp/ambassadors-hosted-pilot-logins.json` on the owner's computer.
  It contains twelve fictional customer accounts plus Operator and Manager.
  Share only the individual account intended for each invitee through a private
  channel. Do not commit the manifest, paste it into a recording or publish it.
  The provisioning script is a controlled owner operation, not self-registration.
- Keep the current outcomes. The reset script is not part of normal usage.
  Exact provisioning replay preserves later activity; a fresh replacement is
  a separate destructive operation requiring its own backup and approval.
- The active Maya observer has a fixed thirty-day deadline and check budget.
  Staff can pause or stop it in her customer relationship panel. It proposes
  care work; Manager review and fresh customer consent still govern execution.
- Read `/api/health` for configuration/schema readiness. Inspect private cron
  run history and the customer relationship status for actual progress; healthy
  configuration alone is not proof that a worker has run.
- The hosted smoke command prints its unique report path under
  `output/hosted-compatibility/app-runs/`. Each run is preserved, including failed
  connection attempts; `app.json` is only the latest result. Keep the report for
  a passing run with its origin and time instead of treating the latest file as
  a permanent release certificate. Reports exclude credentials and request bodies.
- Use `docs/25_PRESENTER_SCRIPT.md` for narration. The existing backup recording
  under `output/dew-edit/final/dew-edit-demo.mp4` records the earlier local run;
  it is not evidence of a new hosted Telegram send. Hosted outbound messaging
  remains disabled.

## Remaining release boundaries

This is usable by invited people against the shared fictional workspace. Real
brand data onboarding, tenant isolation for multiple merchants, merchant payment
and fulfillment integrations, live messaging, cloud Zapier writes, external
personal-agent access and enabled model planning require separate rollout work.
The existing bounded planner and delegation code are not silently enabled by
hosting this release. The former Northline sample was backed up and replaced
only under the user's explicit authorization; local retained scenarios remain
separate.
