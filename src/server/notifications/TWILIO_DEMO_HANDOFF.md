# Twilio SMS → authenticated A2UI demo: backend handoff

## Current status

The bounded first-party service/HTTP boundary and reproducible fixture command
are now documented in `LOCAL_DEMO_HANDOFF.md`. The checked-in notification POST
has no provider binding and returns 503 before I/O. Repository, outbox and
provider factories remain default-off; production requires both explicit server
opt-in and trusted bindings. Webhook handlers remain test-only/unregistered.
No SDK is installed, no dispatcher/timer is registered and no provider connection
or real SMS send occurred. The fixture command creates a first-party task through
the existing service, produces its A2UI surface and replays a same-task mock
notification via the real RPC repository mapping. It is not app-auth or SQL proof.
The SMS proposal remains outside managed migration discovery; earlier local SQL
verification is separately recorded in `SMS_LOCAL_VERIFICATION.md` and
`SMS_CLOSURE_VERIFICATION.md`. No schema is applied by this composition.

The process and repository env-file inspection found no configured Twilio
account/auth token/API key/API secret/Messaging Service/sender/recipient values.
Only presence flags were inspected/reported; no value was printed. The `twilio`
package is not installed. Integrator ownership of package files is preserved.
The SDK constructor and validator are explicit injected dependencies, with no
permissive signature-validation or HTTP fallback. SDK/provider/storage behavior
is mocked in the original 67 focused tests; the later capability-gated suite
passes **78 tests**, without verifying a real Twilio account or sending SMS.

## Trial delivery testing does not satisfy the personalized SMS demo

Current official Twilio trial docs describe a **30-day trial with 100 SMS units**,
verified recipients and shared Twilio-owned trial numbers. SMS content is limited
to Twilio's predefined templates; the required custom persona/body and A2UI task
link are unavailable. A template-only delivery smoke test may later confirm only
that a permitted trial message reached a verified recipient. It must be reported
as **TRIAL DELIVERY TEST**, never as the personalized custom-link acceptance
journey. No such trial test has been run or authorized here.
[Trial account restrictions](https://www.twilio.com/docs/usage/trials),
[SMS trial/API restrictions](https://www.twilio.com/docs/usage/trials/try-out-sms).

The custom-link adapter does not substitute a trial template or drop the link.
`assertCustomSmsCapability` verifies active `Full` account metadata via the
injected official SDK Accounts fetch, including the parent account when present.
Trial, unknown, inactive, mismatched or unavailable metadata fails closed with
`NOT_CONFIGURED`; no caller-supplied account tier or cached flag can bypass it.
Outbox dispatch checks before claiming a row, and the provider repeats the check
immediately before message creation. Missing capability verification also blocks
dispatch. Account responses can contain secrets; the gate reads only SID, owner
SID, type and status, and neither logs nor stores the response.
[Accounts resource](https://www.twilio.com/docs/iam/api/account).

This verifies only the account-tier prerequisite. Sender/service readiness,
consent, recipient scope, SDK interoperability and explicit send/cost approval
remain separate gates. A `Full` response is not proof of demo completion. If the
second check fails after durable sending authorization, conservative unknown-state
handling prevents a blind resend; no SMS or business success is fabricated.
All capability tests use mocked metadata, including unreadable secret-field
getters. No account/API metadata or credential was fetched from a real provider.
An upgrade or number purchase is not authorized by this requirement.

## Intended demo and authority

SMS is a delivery channel. Viraj's authenticated web experience renders the
existing restricted official A2UI v0.9.1 surface. The SMS contains a fictional
persona name and a task link; it contains no price, memory, consent/grant ID,
bearer, signed action handle, purchase authority or private history. A candidate
link is `https://<approved-app-origin>/customers/maya?taskId=<first-party-task-uuid>`.
Viraj must confirm routing/rendering; the website/renderer is not changed or
verified by this milestone. Merely knowing or forwarding that URL grants nothing.

Use a **first-party customer-agent task** from `agent_tasks`, not an A2A transport
operation ID. There is no automatic cross-namespace mapping or SMS authority
added to the separately verified memory/A2A queue. Do not copy one ID into the
other namespace. The earlier A2A cancel CAS gap remains separately blocked.

A small demonstrable path after activation approvals:

1. The authenticated customer already has a consented recommendation task at
   version 1 (`running` / `profile_loaded`), prepared through existing backend
   task endpoints. A separate current SMS consent covers the verified contact.
2. Enqueue one notification, manually dispatch the approved attempt, and record
   the provider acceptance SID. The fixed copy says: `Northline demo: Maya,
   review your personalized recommendation task: <link> Reply STOP to opt out.`
3. The recipient logs in as the matching customer. Viraj fetches the current
   task and formal A2UI surface. The backend offers the existing `resume_task`
   and `cancel_task` actions with task/version/surface/component binding.
4. A valid `resume_task` at version 1 creates the version-2 `proposals_ready`
   checkpoint and persisted task receipt/event. A forged, foreign or stale new
   action is denied; exact replay uses the existing canonical receipt logic.
5. Correlate SMS notification ID → first-party task ID → current version →
   `agent_tasks.receipt_json.id` / mutation receipt / redacted event receipt ID.
   Record delivery callbacks separately. Carrier delivery is not task completion.

A simulated purchase remains a separate explicit customer consent plus existing
server-priced, stock-checked order flow; SMS delivery and A2UI recommendation
preparation cannot authorize a purchase. No new purchase action is introduced.
No formal-renderer, authenticated hosted or real SMS journey has passed yet.

## Candidate API contract for Viraj and integrator

These new paths are proposals, **not registered endpoints** or changes to frozen
`src/contracts` / `docs/03_API_CONTRACTS.md`:

| Candidate endpoint | Input | Behavior/output |
|---|---|---|
| `POST /api/v1/customer-agent/tasks/:id/notifications/sms` | `{ idempotencyKey }` | Derive customer/session and task server-side; enqueue only after current profile + explicit SMS consent/contact checks. Return `Result<SmsReceipt>` / HTTP 202 only after durable enqueue. Never accept To/From/body/role/price from the caller. |
| `GET /api/v1/notifications/:id` | — | Current owner only; persisted redacted receipt, no contact/body/provider secret. Durable lookup is pending. |
| Internal manual `POST /api/v1/notifications/:id/dispatch` | `{ idempotencyKey }` | Not a public UI capability. Approved demo invocation only; one atomic due claim, final consent/CAS authorization, at most one SDK call, persisted settlement. No scheduler. |
| `POST /api/v1/notifications/twilio/status?notificationId=<uuid>&attemptId=<uuid>` | Twilio form body + signature | Verify provider before store access; bind exact attempt/account/SID; atomically deduplicate and record delivery evidence. Empty HTTP 200 only after durable handling. |
| `POST /api/v1/notifications/twilio/inbound` | Twilio form body + signature | Match approved account/service/receiving number. STOP suppresses contact/pending sends; return empty TwiML. START/HELP/text do not grant consent or run customer actions. |

`SmsReceipt` is `{ id, taskId, channel:'sms', state }`, with state bounded to
`ready|claimed|sending|retry|accepted|delivered|failed|suppressed|unknown|delivery_conflict`.
IDs identify actual durable rows when a store is implemented; no fallback store
or fabricated production receipt exists. Typed errors use existing
`UNAUTHORIZED`, `CONSENT_REQUIRED`, `INVALID_INPUT`, `CONFLICT`, `NOT_CONFIGURED`
and sanitized `INTERNAL_ERROR`. Future HTTP adapters must map invalid signature
to 403, malformed input to 400, and failed persistence to non-2xx; never
acknowledge a failed callback write. They must also apply current auth,
same-origin mutation checks, no-store responses and existing body limits.

Existing, already implemented formal A2UI APIs remain unchanged:

- `GET /api/v1/customer-agent/tasks/:id` loads the current owner-scoped task.
- `GET /api/v1/customer-agent/tasks/:id/surface` returns the official v0.9.1
  `createSurface` / `updateComponents` envelope and expected version.
- `POST /api/v1/customer-agent/tasks/:id/actions` takes the existing
  `{ idempotencyKey, message: A2UIActionMessage }`. Use only the current
  server-produced `resume_task` or `cancel_task` event and exact surface,
  component, task and expected-version binding. Fetch again after the action.

SMS links must not auto-submit actions, create a session, mint consent, or let
GET requests mutate task state. A link preview crawler has no action authority.

## Delivery, retries and callbacks

The SDK binding makes one `messages.create` call with verified recipient,
configured Messaging Service, fixed server copy, attempt-bound StatusCallback,
and validity period limited by the notification's consent-bound expiry.
SDK automatic retries are explicitly disabled. The official SDK must be added
and its real constructor/validator binding tested by the integrator before
claiming provider interoperability. These are ordinary Messaging API calls;
this integration is not a new A2UI, A2A or MCP protocol implementation.
[Twilio Message resource](https://www.twilio.com/docs/messaging/api/message-resource),
[official Node SDK](https://github.com/twilio/twilio-node).

A durable claim and `beginSend` CAS must be saved before HTTP. Enqueue keys are
unique within org/customer; same fingerprint replays and changed fingerprints
conflict. Dispatch keys need the same durable scope. Only definitive HTTP 429 /
code 20429 schedules a bounded manual backoff, at most three attempts and within
TTL. Network/timeout/5xx/invalid response is `unknown`; a lost settlement result
leaves `sending`. Neither state can auto-reclaim or resend. Reconcile a verified
SID/callback or request explicit human review, rather than promising exactly-once
external delivery. This policy follows Twilio's statement that 429 requests are
not processed and are safe to retry after backoff.
[Twilio 20429](https://www.twilio.com/docs/api/errors/20429).

Callback validation calls official `validateRequest` with the configured exact
HTTPS URL (including query) and **all** form parameters before selecting fields.
It never trusts forwarded Host headers. Duplicate parameters/oversized bodies
are refused; future ordinary fields are included in signature validation.
Invalid signatures/account/service scope cause no storage mutation. No custom
cryptographic validator is implemented. Mock-validator tests do not prove
cryptographic interoperability.
[Twilio security](https://www.twilio.com/docs/usage/security).

Delivery states never regress on delayed callbacks; duplicate fingerprints must
be idempotent, and contradictory terminal states retain conflict evidence.
The callback store must handle a signed callback arriving before HTTP acceptance
is saved by binding its pre-persisted attempt ID, account and Message SID. It
must reject a second/foreign SID and never complete a business task based on
carrier status. Twilio warns callbacks can arrive out of order.
[Status tracking](https://www.twilio.com/docs/messaging/guides/track-outbound-message-status).

Verified STOP revokes only SMS consent and suppresses unsent attempts. A pending
network send may already be in flight; checks cannot retract external work
atomically. START never restores application consent automatically. Twilio's
Advanced Opt-Out handles its own confirmation messages; this app sends no
additional reply. Code 21610 suppresses the contact rather than retrying it.
[Advanced Opt-Out](https://www.twilio.com/docs/messaging/tutorials/advanced-opt-out).

No phone, SMS body, inbound free text, auth/signature value or private memory is
logged. The stored outbox intent references contact/consent IDs rather than
copying phone/body. Redacted event evidence contains notification/attempt/task
IDs, versions, bounded statuses and numeric error codes. Provider SIDs are
internal delivery identifiers, not authorization tokens.

## Initial storage design, superseded by the unapplied SQL/repository candidate

Existing `agent_messages` is an A2A exchange journal; the dashboard counts it as
A2A volume. It has no SMS consent, verified contact, unique notification key,
claim revision, attempt lease, callback dedupe or provider SID binding. Reusing it
would mix protocols and miscount metrics. Base profile, recommendation-memory
and purchase consents do not grant SMS permission.

The smallest durable design needs reviewed SMS contact/consent records, an outbox
and callback receipts, with these constraints:

- A protected `sms_contacts` mapping binds org/customer to verified E.164 contact,
  sender/account/service scope and revision. Keep contact data out of events.
- `sms_consents` records explicit customer confirmation, the specific
  `demo_notification` purpose/contact, expiry, revocation and receipt evidence.
  A fresh opt-in flow must be reviewed; caller-declared phone ownership is not
  verification. Provider STOP can only remove channel authority.
- `sms_outbox` binds immutable org/customer/task/version/contact revision/consent,
  fingerprint/key, TTL, state, queue revision, attempt ID/count and provider SID.
  Unique org/customer/key prevents duplicate enqueue; no sending/unknown reclaim.
- Append-only `sms_callback_receipts` deduplicates signed status fingerprints and
  inbound message SIDs, under the exact account/service/attempt scope. Apply
  status reduction and trace events atomically with the outbox update.

Implement the exact `SmsOutboxStore` / `SmsWebhookStore` contracts with locked,
service-only invoker RPCs: enqueue/replay, due claim, final authorization/CAS,
suppress, settle, callback binding/dedupe/status and STOP suppression. Deny
anon/authenticated direct access and bound every query by org/customer. Store
traces atomically; no `SECURITY DEFINER` permission workaround. The live final
send check must revalidate base/SMS consent, contact verification/revision,
opt-out, current task/version and TTL. Do not authorize a send because an old
outbox row exists. The later candidate now defines these objects as source, but no migration, grant,
table or SQL function has been applied. That proposal still needs integrator
review and separate isolated execution approval.

## Gates before any real demo send

1. Confirm recipient E.164 number, ownership/verified-contact evidence, fictional
   customer mapping and explicit SMS purpose/expiry. A verified trial recipient
   supports template-only trial testing; it does not enable the custom-link demo.
2. Confirm a capability-verified active non-trial account (and parent when
   applicable), approved SMS-capable sender/Messaging Service, provider opt-out
   configuration and inbound receiving-number scope.
   Provision no number or paid resource without explicit approval.
3. Confirm the exact one-demo-send scope: recipient, fixed copy/link, send count,
   retry limit and quoted maximum cost. No cost or send approval is inferred.
4. Integrator approves/adds a pinned official SDK and new API/storage contracts;
   implement and verify durable consent/outbox/CAS/callback behavior in an
   explicitly authorized isolated target. No credential values belong in chat,
   source, test fixtures, logs or browser bundles.
5. Viraj confirms the HTTPS link route, real authenticated formal A2UI renderer
   and current action handling. Approve callback URL registration and runtime
   wiring separately. Then verify one real accepted/delivered SMS and one
   authenticated versioned action with matching persisted receipts/events.

The current turn does not send SMS, create credentials, buy/configure resources,
connect a database/provider, alter UI/shared contracts, activate timers, push,
merge or deploy. Earlier rollback-scoped queue verification remains separate
valid evidence; these notification mocks do not replace it.

## Official SDK package follow-up: blocked, no registry bypass

The current configured npm path was checked with
`npm view twilio version --fetch-retries=0 --fetch-timeout=10000 --ignore-scripts`.
It failed with `ENOTFOUND packagefeedproxy.microsoft.io`; the request URL was
`https://packagefeedproxy.microsoft.io/npm/twilio`. `npm cache ls twilio` was
empty, and `require.resolve('twilio')` confirmed no installed package. No alternate
registry, direct package download, credential setup or network-control bypass
was attempted. No package version or integrity was guessed.

`AGENTS.md` and `docs/08_INTEGRATION.md:29` reserve dependencies and lockfile for
the integrator. After access is restored, the integrator should install an
approved exact `twilio` version and regenerate `package-lock.json` using that
configured registry, then add this concrete binding in backend-owned source:

```ts
import twilio from 'twilio';
import type { TwilioSdk } from './twilio';
const sdk: TwilioSdk = {
  createClient: (accountSid, authToken, options) => twilio(accountSid, authToken, options),
  validateRequest: twilio.validateRequest,
};
```

Keep construction behind the existing explicit test/default-off gates; no
credential value should be read during module import or ordinary build. Run
real SDK signature test vectors (including extra form parameters, URL/query
changes and tampering) and SDK request mapping through a mocked HTTP client.
No live credential or SMS send is needed for that follow-up. Until then the
current `TwilioSdk` injection is a tested call contract, **not an executable
installed official signature verifier or verified provider binding**.
