# Customer SMS consent and receipt controls

Status: local implementation; combined release verification and hosted activation pending.

The bounded pilot needs a customer-owned way to inspect a masked, separately
attested contact, grant one `demo_notification` intent, revoke that grant and
inspect delivery state. Relationship preferences and purchase approval do not
grant SMS consent. This slice does not add bulk marketing authority or dispatch.

The additive wire types live in `src/contracts/portal-sms.ts`:

- `GET /api/v1/customer-agent/sms/preferences` returns server configuration,
  at most one masked contact, its latest consent and one latest redacted receipt.
- `POST /api/v1/customer-agent/sms/consents` accepts a reviewed contact ID,
  60–3,600 seconds and an idempotency key. It preserves the existing SQL grant
  semantics: current profile consent, current attestation, no STOP suppression,
  at most one notification intent per grant, and expiry bounded by attestation.
- `POST /api/v1/customer-agent/sms/consents/:id/revoke` accepts an idempotency
  key. Revocation remains available after base profile consent is withdrawn or
  SMS provider configuration is disabled/incomplete.
- `GET /api/v1/customer-agent/sms/receipts/:id` returns the existing redacted
  receipt for its current authenticated owner.

The server derives the customer and organization from the current session;
caller-selected customer, actor, phone, sender, message content and provider
identifiers are rejected. Mutations require same-origin checks. All responses
are private/no-store. The existing three-customer, single-workspace pilot scope
and default-off server flag remain unchanged. Reads do not contact Twilio.

The preference response's `canGrant` is a current display hint; SQL rechecks
authority and consent on mutation. Grant eligibility must match the current
server account/Messaging Service without exposing those identifiers. Exact reviewed contact IDs fence grant
commands. Granting a replacement consent revokes the previous grant and cancels
its unsent work; the interface must explain this consequence. Each uncertain
mutation retry retains its original idempotency key.

The customer panel is separate from the formal A2UI renderer and existing
relationship-message preference. It never sends automatically. Provider
acceptance, delivery, task completion and purchase remain distinct states.
Disabled, incomplete, missing-contact and STOP/expiry states must be explicit.

Verification requires route/repository wire and authorization tests, private
SQL/ACL tests, current-owner HTTP proof and responsive customer UI checks.
No hosted migration, real sender registration or real-recipient delivery is
established by this contract.
