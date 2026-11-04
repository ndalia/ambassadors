# Service plan and costs — US SMS-first pilot

Updated 2026-11-04 (public Zapier task tiers and SMS prices rechecked). Recommendation, not evidence that accounts are subscribed or connected. Prices USD before tax; confirm billing cadence, quota and checkout price before purchase. Assumptions: one business, 10,000 customer profiles, one developer, simulated orders, Zapier merchant ingress, and SMS linking to authenticated A2UI web cards. Customer count does not determine traffic or capacity.

The user selected the existing **Dew Edit** skincare workspace for this pilot.
Its catalog and customer data remain fictional. The user selected the storefront
as the proposed public site, with a separate try-it experience as an alternative.
The existing [hosted storefront](https://ambassadors-mvp.vercel.app/shop/maya)
and requires the current customer's sign-in; a public `/try` demonstration is
being prepared without customer data or provider calls. Neither is evidence of
a verified registered sending entity or approved live SMS registration.
Monthly traffic is unknown, so both 1,000- and 10,000-update/SMS budgets below
remain planning scenarios.

## Current account check

On 2026-11-03, a read-only SDK lookup of the project-configured Twilio account returned `type: Trial`, `status: active`. The SMS provider adapter requires an active Full account for this custom-link flow. Upgrade the existing account when activating live SMS; no billing change or message send was performed. Sender registration, Messaging Service and recipient consent remain separate setup gates.

On 2026-11-04, a read-only Supabase `get_organization` result identified
organization `supply` (`vrynkbkymcdydsbuazwv`) as `plan: free`, `tier: tier_free`.
The active Ambassadors Supabase project is `swvvnbnatmxuzfptufkc`; another
active `supply` project is in the same organization, and no separate Ambassadors
staging project is present. A later read-only Vercel CLI lookup verified the
linked team as active **Hobby**. Use Pro for the commercial pilot; Vercel limits
Hobby to personal/non-commercial use. No billing
changes were made. The existing two-Ambassadors-Micro illustration remains
about $35/month; if the other active project also uses a Micro, three active
Micro projects would be about $45/month for the organization, conditional on
actual compute. Live use requires upgrading the free Supabase organization;
these figures are not an invoice or a claim that any upgrade was made.
[Vercel Hobby plan](https://vercel.com/docs/plans/hobby).

The repository is private and owned by a personal GitHub account. A read-only
branch-protection API check returned HTTP 403 with GitHub's explicit upgrade-to-Pro
message. Enforced private-branch release checks therefore remain an account-plan
gate; no visibility or protection setting was changed.

## Recommended stack

| Service | Decision | Published starting price / planning allowance | What it does |
| --- | --- | --- | --- |
| Vercel Pro | Keep the existing hosting platform | $20/month starting price, usage overages and additional paid developer seats extra | Next.js app/API and preview deployments. Staff using Ambassadors are not Vercel developer seats. |
| GitHub Pro | Needed to enforce required CI on this private personal repository | $4/month | Protected branches and required review/check controls; Actions usage beyond included compute is extra. |
| Supabase Pro | Use for the production pilot, separate staging DB | $25/month organization plan, $10 monthly compute credit; Micro about $10/project/month | Database, Auth and persisted queues. Production + staging Micro projects total about $35/month before overages. This is a cost example, not a compute sizing result. |
| Twilio Programmable Messaging | Required for live SMS | $0.0083 per US outbound/inbound SMS segment plus carrier fees; local number $1.15/month or toll-free $2.15/month | Send a short notification and HTTPS link to customer task cards; signed delivery callbacks and opt-out handling. Use a paid account and approved registered sender. |
| Zapier Professional | Use for merchant integration as requested | 2,000 tasks: $73.50 monthly or $49/month with annual commitment; 20,000 tasks: $283.50 monthly or $189/month with annual commitment | Webhook-based customer/catalog/order/stock events. Keep commercial authorization, deduplication and durable execution inside Ambassadors. The advertised $19.99 annual rate starts at 750 tasks. |
| Background execution | Reuse the existing Supabase/Vercel scheduler initially; separate worker host only when measured needs require it | Reserve an extra $25–60/month if a continuous worker host is needed; estimate | Existing scheduled dispatch already handles bounded hosted work. SMS bulk execution still needs implementation and throughput verification. Render is a candidate for continuous Node workers; its Pro workspace is $25/month plus compute. |
| Monitoring | Required capability; paid vendor optional initially | Reserve $0–30/month initially; estimate | Error alerts, uptime, queue age and worker freshness with an accountable owner. Configure redaction before external error reporting. |
| Resend transactional email + domain | Reuse existing SMTP if available; otherwise choose Resend Pro for larger onboarding batches | Pro $20/month for 50,000 emails; domain renewal roughly $2–5/month equivalent (allowance) | Custom Supabase Auth SMTP for invitations/password resets. Free Resend is 3,000/month and 100/day, so it cannot onboard 10,000 people in one batch. Marketing email is outside this pilot. |
| OpenAI API | Optional bounded planning | Reserve $10–30/month initially, with application budgets; estimate | Optional explanations/planning. Existing deterministic ranking and policy checks remain primary. A ChatGPT subscription is not the API usage budget. |

Sources checked: [Vercel pricing](https://vercel.com/pricing), [Supabase pricing](https://supabase.com/pricing), [Supabase compute billing](https://supabase.com/docs/guides/platform/manage-your-usage/compute), [Twilio US SMS pricing](https://www.twilio.com/en-us/sms/pricing/us), [Twilio registration fees](https://help.twilio.com/articles/1260803965530-What-pricing-and-fees-are-associated-with-the-A2P-10DLC-service), [Zapier pricing](https://zapier.com/pricing), [Render pricing](https://render.com/pricing), [Resend pricing](https://resend.com/pricing.md), [Supabase Cron](https://supabase.com/docs/guides/cron).
GitHub sources: [plan features](https://docs.github.com/en/get-started/learning-about-github/githubs-plans), [Pro price](https://docs.github.com/en/get-started/learning-about-github/faq-about-changes-to-githubs-plans).

## Monthly budget examples

For the current **local mock-order rehearsal**, no new paid subscription is
needed. Keep live providers disabled. Defer Zapier until a merchant is connected
and use existing SMTP or Resend Free while invitations stay within its limits.

The examples below include Vercel $20, GitHub $4, Supabase $45 (the conditional
three-Micro organization example) and a $2.15 toll-free number: **$71.15/month
before Zapier and messaging**. Subtract $10 if the other organization's project
does not require that compute. They exclude email, domain, monitoring, continuous
worker hosting, tax and overages; these may add to the operating budget.

| Monthly traffic | Zapier tasks assumed | Month-to-month total | Total using annual Zapier monthly equivalent |
| --- | ---: | ---: | ---: |
| 1,000 order updates + 1,000 one-segment SMS | 2,000 | $156.45–157.95 | $131.95–133.45 |
| 10,000 order updates + 10,000 one-segment SMS | 20,000 | $472.65–487.65 | $378.15–393.15 |

The annual Zapier commitments above are **$588 upfront/year** for 2,000 tasks
and **$2,268 upfront/year** for 20,000 tasks. The public USD selector was checked
with both billing choices; no plan was purchased. Confirm the actual Zap and
checkout before committing. Each example assumes a standard merchant trigger
and one POST step per update; extra events, steps and retries can increase usage.
Start with monthly billing for the real pilot; consider an annual commitment
after actual task usage and the merchant workflow are established.
[Zapier pricing](https://zapier.com/pricing),
[standard-step task rates](https://zapier.com/pricing/rates).

The completed Linux component run used two logical CPUs and about 7.75 GiB host RAM, with observed PostgreSQL CPU approaching one core. It does not validate Supabase Micro sizing or map that host to a cloud invoice. Keep the Micro figures below as a small-pilot budget example and measure hosted compute before the 10,000-customer workload.

Twilio publishes example outbound carrier surcharges of $0.0035 (AT&T), $0.0045 (T-Mobile) and $0.005 (Verizon). Using those examples gives $0.0118–0.0133 per outbound segment. Actual carrier mix and fee schedule may differ.

| Example traffic | Twilio base only | Base + example carrier surcharge |
| --- | --- | --- |
| 1 message to each of 10,000 customers, one segment each | $83 | $118–133 |
| Same one-message campaign, two segments each | $166 | $236–266 |
| 4 messages/customer/month, 10,000 customers, one segment each | $332 | $472–532 |
| Same four messages, two segments each | $664 | $944–1,064 |

These examples exclude inbound replies, number rental, campaign fees, failed-message fees, tax and any Zapier task overage. A long URL, Unicode character or long copy can increase segments. Calculate the actual encoded body before approving a campaign; provider acceptance does not prove delivery.
For planning, allow two segments when task links include longer customer IDs.
The one-segment copy test covers the three short seeded IDs and a short origin;
it is not a guarantee for arbitrary customer names/IDs, Unicode or production URLs.

For a low-volume standard brand, Twilio's current help article lists $4.50 one-time brand registration and $15 campaign vetting. Its overview advertises campaign recurring fees of $1.50–10/month; other brand types and review options differ. Budget **$20–70 one-time setup** as an allowance and verify the selected brand/use-case quote. A 10,000-recipient campaign may need throttling over multiple days depending on approved carrier throughput; customer count does not grant throughput. [Registration overview](https://www.twilio.com/en-us/phone-numbers/a2p-10dlc), [registration guide](https://www.twilio.com/docs/messaging/compliance/a2p-10dlc/direct-standard-onboarding).

For a new US notification sender, my first choice is a **verified toll-free
number** if Dew Edit has the required registered business identity and does not
need a local area code. This is a recommendation, not a verification result.
Twilio lists $2.15/month rental and the same $0.0083 SMS base; the AT&T/T-Mobile
example surcharges above also apply to its toll-free table. Toll-free has its
own verification process; the 10DLC brand/campaign fee example above describes
the local-number alternative. Confirm the selected sender quote before paying.
[Toll-free pricing](https://www.twilio.com/en-us/sms/pricing/us),
[verification requirements](https://www.twilio.com/docs/messaging/compliance/toll-free/api-onboarding).

Registration still requires business evidence and an approved opt-in flow. Do
not purchase a number solely on the fictional workspace name. A registered
local 10DLC sender is the alternative when a local identity or existing approved
sender matters.

Leave optional per-message add-ons out of the initial quote. Twilio currently
lists Engagement Suite and Compliance Toolkit at $0.015 per outbound message
each; those are separate from the core messaging price. The pilot must still
meet its consent and opt-out requirements.
[Optional SMS feature pricing](https://www.twilio.com/en-us/sms/pricing/us).

Zapier's current rate page lists standard trigger and action steps at one task
per successful step; customer records are not the billing unit. Recommended
flow: merchant trigger → one authenticated Ambassadors webhook, about two tasks
per update under that published rate. Ambassadors then owns queueing, approvals,
outcomes and messaging. Mock orders use local fixtures without purchasing Zapier.
Do not assume the entry tier covers 10,000 updates.
[Task rates](https://zapier.com/pricing/rates).

## SMS → A2UI behavior

SMS is text plus an HTTPS link. The cards render in the mobile browser using the existing A2UI task surface. The link identifies a task; it grants no purchase or customer identity authority. Require the current customer's session, exact task version, current consent and idempotent actions. Keep order creation simulated for this release. A2UI itself requires no vendor subscription.

Before live activation: configure the paid Twilio account, Messaging Service, approved US sender/brand/campaign, consent capture and STOP behavior; verify signatures, delivery evidence and unknown-outcome handling; prove the SMS database migration and worker lifecycle on staging; then run a separately scoped real-recipient smoke check. Do not paste credentials into chat. This document makes no live-message-delivery claim.

## What to avoid buying now

No separate Zapier Agents, Twilio Flex/Segment, vector database, Redis queue, external workflow platform, payment processor or new storefront subscription is required for the agreed mock-order pilot. Reassess extra services only when a demonstrated requirement needs them. The application already has governed workflows and database-backed job state; duplicating that in Zaps would introduce another authority/retry system.

## Account setup order

1. Upgrade Vercel Hobby to Pro for commercial use, upgrade the free Supabase organization for live use, and add Ambassadors staging isolation.
2. Create/upgrade Twilio, register the business and sender, configure Messaging Service and Advanced Opt-Out. Registration approval is an external gate.
3. Connect Zapier Professional to the chosen merchant; use mock order fixtures until that source exists. Confirm expected monthly events and action count before selecting a task tier.
4. Verify existing scheduled dispatch, configure monitoring and Auth SMTP, and verify backups/restore. Add a separate worker host only if measured throughput/queue-age needs require it.
5. Run the isolated 10,000-customer acceptance workload before increasing the capacity claim.
