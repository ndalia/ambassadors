# Hosted bounded models and Telegram

## C54 contract and scope

The invited Dew Edit workspace gains actual bounded relationship model planning
and a working Telegram channel. Preserve all existing customers, purchases,
receipts, grants, objectives, deadlines and local scenario behavior. This does
not enable payments, external-agent delegation, merchant onboarding or new
unbounded model tools.

Relationship generation keeps C49's pinned model, four-turn objective budget,
input/output/cost ceilings, count-before-generation, source/epoch/fence checks,
usage accounting and unknown-outcome handling. Manager mode approval remains
separate. No model output can authorize messaging, discounts or purchases.
Reuse the established direct OpenAI integration and existing key choice.

Hosted brand Telegram cards contain deterministic canonical products, prices,
eligibility and saved-context explanations. Their actions open the customer's
owned storefront for explicit purchase consent. They do not invoke the legacy
personal-agent model/reasoning or expose customer-private memory. Transactional
order updates refer to saved receipts. Acceptance by Telegram is distinguished
from delivery or reading.

## Worker transport

Use separate `relationship` and `telegram` queues at these fixed targets:

| Queue | HTTPS origin/path | Scoped server credential | Function limit |
| --- | --- | --- | --- |
| relationship | `https://ambassadors-mvp.vercel.app/api/internal/relationship-agent/run` | `CRON_SECRET` | 30 seconds |
| telegram | `https://ambassadors-mvp.vercel.app/api/internal/telegram/run` | `AMBASSADORS_HOSTED_TELEGRAM_WORKER_TOKEN` | 60 seconds |

Supabase Cron enqueues an asynchronous `pg_net` GET after commit. Managed
Supabase does not allow projects to revoke the queue's PUBLIC grants. The first
bearer/Vault design failed closed and remains disabled. No provider key or
reusable worker bearer may enter the network queue or Vault. Provider keys and
manual worker bearers stay in encrypted, Production-only Vercel server variables.

Scheduled calls carry a random single-use wake token and dispatch ID. A private
service-only ledger stores its hash, queue, configuration version and 120-second
deadline. The server atomically consumes this capability before doing work.
Only one claimant may invoke the existing bounded processor; replay does no
work. Disable or a configuration change fences unconsumed capabilities. The
fixed endpoint determines the queue. Callers cannot choose a customer, action,
budget, grant or model input. Existing domain checks and durable effect markers
remain authoritative, outside database transactions.

Database LOGIN roles can read and race a queued wake or tamper with network
work, causing early execution of that authorized check or denial of service.
They cannot reuse it or acquire provider credentials. This bounded wake
authority, rather than queue confidentiality, is C54's transport boundary.
Browser sessions, Origin/Cookie headers and arbitrary targets cannot grant
worker authority. The single-use ledger denies browser/API access.

The original private service-only dispatcher RPCs are
`ambassadors_hosted_http_scheduler_configure(p_queue text,p_enabled boolean,p_secret_id uuid,p_key text)`,
`ambassadors_hosted_http_scheduler_tick(p_queue text)`, and
`ambassadors_hosted_http_scheduler_status(p_queue text)`. Queue values are exactly
`relationship` and `telegram`. Bearer configuration stays disabled. The additive
single-use dispatcher has persisted idempotency receipts;
one pending dispatch per queue has a finite deadline and a durable request ID.
Its additive RPCs are
`ambassadors_hosted_http_scheduler_configure_v2(p_queue text,p_enabled boolean,p_key text)`
and `ambassadors_hosted_http_scheduler_consume(p_queue text,p_dispatch uuid,p_token text)`.
The existing tick/status names now operate on this transport; the original
configure RPC recovers historical receipts and rejects fresh bearer setup.
Status stores finite outcomes and HTTP metadata, never credentials, raw response
bodies or provider errors. HTTP acceptance does not establish model success;
the canonical planning/delivery receipts establish those outcomes.

Definitions default off. Enabling relationship HTTP mode atomically replaces
only the two existing Ambassadors deterministic SQL schedules. Telegram has its
own schedule. Rotation/disable preserve domain ledgers; a started
request may finish under the existing source, consent, grant and budget gates.
Missing `pg_net` responses after crash/expiry become unknown, without automatic
replacement of a possibly completed provider call.

Do not relax the original bearer's readiness check or change managed extension
ownership/ACLs to force it through. The additive transport returns only finite,
secret-free dispatch status.

## Telegram identity and delivery

Owned `/api/v1/portal/telegram/*` adapters reuse the existing connection DTOs and
issue/proof/same-browser-confirm/purpose/revoke policy. Hosted browser binding
cookies use `Secure`, `HttpOnly`, `SameSite=Strict` and the hosted API path.
Only verified `customer_linked` contacts may receive hosted messages; old shared
demo contacts are excluded. Contact, purpose and consent are rechecked before
every provider effect. A stale successful capability read cannot enable actions
after the server returns `NOT_CONFIGURED`.

Public `POST /api/telegram/webhook` validates a distinct Telegram secret header,
the selected HTTPS host/proxy boundary and a bounded JSON update. It persists
update ID plus payload fingerprint before acknowledging. Duplicate identical
updates acknowledge the original receipt; conflicting IDs are rejected. Parsing
or acknowledgement never invokes a model or sends a message. A private worker
claims inbox work with leases and fences; uncertain effect outcomes remain
visible and do not receive blind automatic resends.

Preserve local `getUpdates` behavior while categorically excluding it from
hosted mode. Configure the webhook only after inspecting the bot's current
webhook; preserve pending updates. Do not clear or relink existing contacts as a
shortcut for verification. Complete the existing proof flow using the intended
customer account and test chat.

Reuse the staff customer-experience and workflow status DTOs. Hosted experience
processing uses a private shared-context snapshot/outbox rather than impersonating
a private personal agent. Provider parts are reserved before I/O and settled
with accepted/failed/unknown receipts. Exact replay must not duplicate accepted
messages; unknown remains uncertain. Photo URLs are restricted to this origin's
known original product assets. Local multipart photo handling stays compatible.

Customer-visible workflow status uses safe queued/processing/accepted/unconfirmed
labels and excludes raw internal reasons, lease details and contact diagnostics.
Staff traces remain available. Restore only implemented channel controls;
personal-agent lab and external-agent adapters remain disabled.

Threaded replies to recorded hosted messages enter the existing staff inbox.
Operators can review them and apply explicitly reviewed facts to shared customer
context using the existing version and idempotency checks. Outbound operator
reply composition remains unavailable in hosted mode.

## Release evidence required

Verify isolated SQL migrations, ACLs and LOGIN canaries, duplicate webhook
payloads, concurrent claims, lost responses, stale consent/contact/source, pause,
unknown effects, message replay, Manager permissions and existing local behavior.
Complete typecheck, relevant/full tests, production build and exact-head CI.

On the hosted origin, verify customer-owned Telegram link and same-browser
confirmation, a bounded model count/generation with recorded usage and selected
canonical evidence, a personalized recommendation accepted by Telegram, and a
fresh customer purchase followed by a receipt-linked transactional update.
Observe independent workers across refresh/redeployment and verify no duplicate
model generation or message. Preserve per-run evidence and distinguish live
provider results from mocked/isolated checks. Do not reset retained activity.

Implementation and live rollout verification are in progress.

Primary references: [Supabase scheduling](https://supabase.com/docs/guides/functions/schedule-functions),
[pg_net](https://supabase.com/docs/guides/database/extensions/pg_net),
[managed queue privileges](https://supabase.com/kb/troubleshooting/revoking-access-to-pg_net-objects-has-no-effect),
[queued header visibility](https://supabase.com/kb/troubleshooting/database-roles-can-read-request-headers-queued-by-pg_net),
[Vault](https://supabase.com/docs/guides/database/vault),
[Telegram webhooks](https://core.telegram.org/bots/api#setwebhook), and
[Vercel function duration](https://vercel.com/docs/functions/configuring-functions/duration).
