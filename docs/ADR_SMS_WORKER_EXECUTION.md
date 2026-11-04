# Durable bounded-pilot SMS worker

Status: implemented with provider-free local verification; hosted activation
remains gated. This follows the customer controls checkpoint without changing
its frozen customer HTTP contracts. Commit `c58bf39` is reviewed in PR 106.

The worker may execute only an already admitted `demo_notification` intent in
the existing three-customer, single-workspace SMS outbox. It does not grant
consent, create a task, admit a campaign, purchase anything or manufacture a
customer HTTP principal. SQL derives the owner from the persisted outbox row.

## Internal persistence contract

Service-role-only RPCs, all SECURITY INVOKER with an empty search path:

- `ambassadors_sms_worker_claim(p_org,p_account,p_service,p_key)` returns the
  existing `SmsClaim` or null. It selects at most one due row; no customer/task
  selector is accepted. A global `sms_worker_claim` mutation receipt makes the
  run key exact-replay safe across customers. The request fingerprint binds the
  configured account/service; a saved null is wrapped internally for replay.
  A turn may suppress one expired/ineligible/exhausted row instead of claiming
  work; it saves the same null result and returns idle. Idle therefore means
  no send attempt was selected, not that no maintenance state changed.
- `ambassadors_sms_worker_begin(p_org,p_id,p_revision,p_attempt,p_account,p_service)`
  returns `{kind:'send',phone}` or `{kind:'observed',receipt}`. It derives and
  locks the current owner, reuses the existing live task/contact/base-and-SMS
  consent checks, verifies provider scope and fences the attempt before HTTP.
  Only the matching current claimed attempt can receive the send envelope.
  Replays after begin/settlement, or after another fenced attempt took over,
  observe the current redacted receipt and never receive another send envelope.
  Live-check suppression also returns an observed suppressed receipt. This
  makes a lost HTTP acknowledgment safe to retry with the same global run key.
- `ambassadors_sms_worker_suppress(p_org,p_id,p_revision,p_attempt)` and
  `ambassadors_sms_worker_settle(p_org,p_id,p_revision,p_attempt,p_result,p_requested_at)`
  derive the owner and reuse the current CAS/idempotent settlement semantics.
  Their result is the existing redacted `SmsReceipt`.
- `ambassadors_sms_worker_reconcile(p_org,p_key)` classifies at most one sending row
  older than 120 seconds as `unknown`, preserving its attempt identity and
  emitting redacted evidence. It returns `{markedUnknown:0|1}` and never retries
  that row. `sending_started_at` is persisted before HTTP; pre-existing sending
  rows receive a conservative migration timestamp rather than being resent.
  A separate `sms_worker_reconcile` mutation receipt preserves the exact result
  for the run key, including zero, so retry cannot sweep a different stale row.

The worker schema adds a bounded due lookup/index where needed. Preserve the
existing customer-before-outbox lock order. Per-customer ordering must not skip
an older unresolved sending/unknown/conflict intent. Expired claimed work may
be recovered only before sending, with a new fenced attempt and the existing
three-attempt ceiling. An accepted/delivered/unknown/conflicted row is never
selected for a new send. Signed callbacks retain their existing reconciliation
authority, including callbacks that race with settlement or stale recovery.

## Worker and runtime

Internal TypeScript ports live in `src/server/notifications/worker-contracts.ts`;
reuse `SmsClaim`, `SmsReceipt` and `ProviderResult`. The store methods are
`claimNext(key)`, `beginSend(claim)`, `suppress(claim)`,
`settle(claim,result,retryAtMs)` and `reconcileStaleSending(key)`.

One `runOnce(key)` handles at most one due intent and one stale classification.
The same run key scopes claim and reconciliation as separate persisted actions.
The configured provider must assert custom-link capability before a new claim.
Recheck remaining expiry before begin/send, use the fixed existing notification
copy/link formatter, and keep phone/body/provider IDs internal. Only the known
20429 result is retry-safe; persist bounded exponential backoff with jitter and
the original intent/attempt fencing. A thrown/ambiguous provider result becomes
unknown. Never retry an ambiguous send in memory or in SQL.

Default composition is disabled. Production composition uses the official
Twilio provider, never a fake fallback. The local HTTP runner is a fixed-queue,
loopback-only POST with a distinct server-only worker token and strict key-only
body; it returns only idle/processed status and a redacted receipt. It accepts
no customer, task, destination, message body or provider result. Local CLI polling must preserve one
in-flight request, stop cleanly and avoid logging credentials or payloads.

The approved hosted extension reuses the existing single-use wake ledger with
the fixed `sms` queue and exact production `/api/internal/sms/run` target. It
requires the separate default-off `AMBASSADORS_HOSTED_SMS_ENABLED` flag and only
the `one_shot` scheduler transport. Preserve the 120-second deadline, hashed
one-use tokens, configuration-version fences, one pending wake per queue and
strict GET/no-query/no-body/no-cookie/no-Origin/no-Authorization boundary.
Consumed wake replay does no work. A valid consumed wake supplies its stable
dispatch ID as the worker run key; no browser principal is constructed. Provider
configuration/capability must fail closed before a new outbox claim. No provider
secret is stored in `pg_net` or the scheduler ledger. Existing relationship and
Telegram wake behavior remains unchanged. Offline SQL/HTTP verification must
pass before this hosted route is treated as implemented; enabling/deploying it
is a separate live-provider gate.

## Verification and remaining gates

Required disposable SQL and fake-provider tests cover competing workers,
duplicate run keys, claim expiry, withdrawal/STOP between claim and send,
changed task/contact/version, provider-scope mismatch, safe 429 backoff/ceiling,
ambiguous acceptance, crash after begin, late callbacks and no duplicate effect.
Built HTTP tests use a synthetic provider binding and owned databases only.
No live recipient, provider activation, hosted wake deployment or bulk marketing
authority follows from these tests. Real hosted scheduler operation and the
sender pilot remain explicit gates.
