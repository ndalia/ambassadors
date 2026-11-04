# Bounded first-party task notification demo

The executable contract demo uses the existing customer-agent service to create
one first-party task, advances it to customer review using existing consent,
produces its A2UI v0.9.1 surface/action context, and enqueues/dispatches an SMS
intent through the real repository/outbox modules with an injected mock provider.
Replay produces no second mock send. No bearer, grant, purchase or credential is
issued. The transport fixture is not database persistence or customer-auth proof.

Run from the repository with the installed Node 24 runtime:

```sh
node scripts/verify-local-agent-demo.mjs --fixture
```

The command returns private paths to `demo-summary.md` and `demo-outcome.json`.
The JSON contains the same first-party task ID/version in the task receipt,
A2UI surface/action context and notification receipt. Mock acceptance is not
provider delivery, a purchase or business-task completion. A2A transport IDs are
not used as task authority. Queue/memory transport composition remains separately
test-only; the existing A2A grant-binding rollout remains default-off.

## Real backend composition boundary

`POST /api/v1/customer-agent/tasks/:id/notifications/sms` accepts exactly
`{ idempotencyKey }`. The configured handler uses `customerAgentRequest` for the
existing current customer session/role/same-origin checks, loads the owned
first-party task and current SMS contact/consent, probes provider capability, and
then calls the durable repository/outbox. Client identity, To/body, prices and
A2A transport IDs cannot grant authority. There is no HTTP dispatch route.

The endpoint is **default-off**. It returns typed `NOT_CONFIGURED` / HTTP 503
before auth/repository/provider I/O when server opt-in or its explicit trusted
provider/delivery/origin binding is absent. The checked-in POST composes the
pinned official Twilio binding only when the complete server-only configuration
is present; setting `AMBASSADORS_SMS_NOTIFICATIONS_ENABLED=true` alone is
insufficient. Tests inject a server fixture binding, including a production-mode
composition case, and never install credentials in the app.

With a binding, missing managed SMS RPCs fail through a read-only contact lookup
before enqueue; absent/revoked consent and foreign ownership are refused. The
complete managed SMS migration must be applied atomically and verified before
opt-in; this lookup is not an attestation of every function in a partial schema.
The managed migration was verified locally, but no hosted SQL was applied in this
source phase. Repository/outbox/provider factories still require explicit
constructor enablement; production additionally requires the server notification
flag. Production status and inbound webhook routes are registered but fail closed
until the managed migration and Twilio sender configuration are verified in the
target environment.

Existing task UI contracts remain:

- `GET /api/v1/customer-agent/tasks/:id`
- `GET /api/v1/customer-agent/tasks/:id/surface`
- `POST /api/v1/customer-agent/tasks/:id/actions` with a validated surface action,
  exact expectedVersion and idempotency key.

The customer storefront renders the linked A2UI v0.9.1 surface for a matching
authenticated hosted customer task. Browser and real-provider delivery checks
remain separate verification.

## Existing-session command, no login or refresh

A separate command uses only an explicitly supplied existing private cookie file
and an owned task. It defaults to GET-only replay checks, never issues/refreshes
credentials and never starts a server:

```sh
node scripts/verify-local-agent-demo.mjs --existing \
  --origin http://127.0.0.1:3008 \
  --task <existing-first-party-task-uuid> \
  --session-file <mode-600-existing-customer-cookie-file>
```

Only after the backend binding/schema are separately configured, append
`--enqueue --key <one-approved-idempotency-key>` to request one durable intent.
That command does not dispatch or send SMS. A known link without the current
customer session is insufficient. Cookie values and raw server errors are never
printed; targets are restricted to an explicitly supplied loopback origin.

The verification runner does not inspect local env files or read credential
values. No app listens on port 3008, so actual authenticated HTTP, DB and
provider behavior is **UNVERIFIED**. Running `--existing` without a session
correctly returns `BLOCKED / EXISTING_CUSTOMER_SESSION_REQUIRED` before I/O.
The missing prerequisite is an existing authenticated local app context: reachable
loopback origin, current owned task and privately supplied existing session.
No new credential is requested in chat or created by this runner.

## Packaging, trial and build gates

The existing managed migrations remain additive. The SMS persistence schema is
now the reviewed managed migration
`supabase/migrations/20261103233945_sms_notification_outbox.sql`; the retained
candidate under `supabase/proposed_migrations` is source/reference only. The SMS
endpoint does not require queue/grant candidates, and no additional provider or
worker schema is installed by this composition.

For real provider integration, the integrator must install a reviewed official
Twilio SDK, supply its server-only provider/delivery/origin binding, verify all
SMS RPC/ACL/retention and SDK signature behavior in an approved isolated target,
and obtain the recipient and exact send scope before any real send. Keep secrets
in private server configuration. No such action occurred here.

A free-trial template smoke test is separate: it requires an already-verified
recipient and explicit one-message authorization, and cannot carry the custom
A2UI link. The custom-link capability gate requires verified active Full account
metadata. The mock demo makes no claim about the user's trial or delivery quota.

The standard `npm run build` remains blocked by the previous Turbopack internal
port-bind denial. To clear it, the environment owner must authorize/run that
unchanged command for the exact commit in an environment where Turbopack's
internal loopback listener is permitted (or provide an approved exact-head CI
result). No server startup, alternate bundler, build retry or workaround is used.
No push/merge is justified until that required gate is cleared.
