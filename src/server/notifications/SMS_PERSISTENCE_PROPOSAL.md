# SMS persistence candidate and isolated verification proposal

Status update: **APPROVED EXACT CANDIDATE VERIFIED IN AN ISOLATED LOCAL DATABASE**.
See `SMS_LOCAL_VERIFICATION.md` for the immutable inputs, 54 actual SQL assertions
and independent rollback/permission audits. The original proposal below records
the pre-execution plan; its unexecuted statements describe that earlier phase.
Hosted/provider/runtime and controlled concurrency gates remain open.

`repository.ts` implements the existing SMS outbox/webhook ports with real RPC
calls and strict response validation. It performs no constructor I/O and selects
no transport, credentials or connection by default. It is explicit opt-in and
test-process opt-in or explicitly server-enabled composition only. Each customer/manager repository operation resolves the
existing server session again and checks current tenant, role, actor and expiry;
mutations require the existing same-origin guard. The webhook repository is
only for the official-SDK-verified processor, under fixed account/service scope.
The later `LOCAL_DEMO_HANDOFF.md` documents a default-off first-party notification request route with no provider binding; no background registration exists.

## Source artifacts

| Artifact | Purpose |
|---|---|
| `supabase/proposed_migrations/sms_notification_outbox.sql` | Atomic BEGIN/COMMIT candidate: private storage, 13 public service-only RPCs and 9 private helpers |
| `src/server/notifications/repository.ts` | Concrete RPC/DTO mapping; no data in public tables or fixture fallback |
| `tests/server/sms-repository.test.ts` | Exact argument/response, auth, consent, sender and error contracts; each observed RPC argument set is also compared with its SQL signature |
| `tests/server/fixtures/sms-candidate-auth.sql` | Fresh-target local auth-table scaffold for existing 14 baseline migrations; requires existing roles and creates no global role |
| `tests/server/fixtures/sms-candidate-seed.sql` | Six guarded insert-only fictional base statements; no reset or temporary table |
| `tests/server/fixtures/sms-outbox-regression.sql` | Rollback-only SQL integration assertions; no schema application or reset |
| `scripts/verify-sms-candidate.mjs` | Read-only hash/ordering plan by default; gated existing-schema fixture execution only |
| `tests/server/sms-candidate-plan.test.ts` | No-I/O default/target gates and SQL/ACL/source invariants |
| `tests/server/sms-candidate-integration.test.ts` | Explicitly skipped unless separately approved local execution flags are supplied |
| `src/server/notifications/patches/official-twilio-sdk.patch` | Unapplied concrete official SDK binding, pending integrator-owned pinned dependency |

The Supabase CLI is unavailable, so this is a named candidate under
`proposed_migrations`, outside automatic migration discovery. No managed
migration filename was invented. After review, the integrator can promote it
through the approved migration workflow. No offline SQL/PLpgSQL compiler is
available; source checks do not establish successful SQL compilation.

## Private storage, permission matrix and platform change

All four tables live in **`ambassadors_sms_private`**, which must remain outside
Data/GraphQL exposed schemas. No Data API configuration is changed. Explicit
REVOKE/GRANT statements and RLS are part of the candidate transaction, independent
of automatic grant defaults. Every new helper/RPC explicitly loses PUBLIC,
`anon` and `authenticated` EXECUTE before only `service_role` receives it.
All functions are SECURITY INVOKER with empty search_path; there is no definer
permission workaround or new Postgres role.

| Object | `anon` / `authenticated` | `service_role` |
|---|---|---|
| Private schema | No usage | Usage |
| contacts, consents, outbox | No table access | SELECT/INSERT/UPDATE only |
| callbacks | No table access | SELECT/INSERT/DELETE for bounded retention; no UPDATE |
| 13 public SMS RPCs / 9 private helpers | No EXECUTE | EXECUTE |
| Existing audit events | No changed ACL | Existing append/event functions only; no event deletion |

RLS is enabled on every private table with backend-role policies. Service role
is trusted backend authority and can bypass RLS; org/customer checks in RPCs and
fresh application session resolution remain necessary. Do not expose this role
or the private schema to a browser. At the later apply gate, inspect actual
exposed-schema settings as well as function/table privileges.

This follows current official [API security guidance](https://supabase.com/docs/guides/api/securing-your-api)
and [RLS guidance](https://supabase.com/docs/guides/database/postgres/row-level-security).
The [2026-04-28 changelog](https://supabase.com/changelog/45329-breaking-change-tables-not-exposed-to-data-and-graphql-api-automatically)
announces the automatic table-exposure change reaching existing projects on
October 30, 2026. This candidate does not rely on automatic exposure or grants.

## Identity, consent and minimized data

The demo has one immutable registered contact per existing Northline customer.
An authenticated existing manager records an external verification attestation
ID for the configured Twilio account/service. The RPC records that attestation;
it does not perform phone verification or prove ownership. No registration
route is added. Production-grade verification and contact replacement are out
of this narrow demo candidate. An opted-out contact is not implicitly replaced
or re-enabled.

The actual E.164 phone exists only in the private contact row. It is not copied
into outbox intents, callback receipts, mutation responses or events. Existing
mutation helpers persist request fingerprints, so registration input is hashed
rather than stored as request JSON. SMS bodies and credentials are never stored.
Manager registration returns contact ID/customer/verification expiry, not phone.
The contact-load RPC can return phone only under current matching customer,
profile consent, SMS consent and the configured account/service scope.

SMS consent is distinct from recommendation memory and purchase consent. A
customer explicitly grants `demo_notification` consent for the verified contact,
at most one hour and within contact verification expiry. A new consent revokes
the old one and suppresses its unsent work. Each consent can create **one**
notification intent; changing enqueue keys cannot mint extra sends under it.
Consent revocation and verified STOP cancel ready/retry/claimed rows. Sending
or unknown external work is not falsely described as canceled. START/HELP does
not restore application consent. A provider 21610 result suppresses the channel.

Contact phone access expires at no more than 24 hours; callback receipts and
provider IDs have a 30-day retention bound. Access checks enforce TTL immediately.
The manual, keyed retention RPC physically nulls expired phone/provider IDs and
purges expired callback receipts in batches of at most 100. No scheduler is
installed. **Physical purge timing is unverified and depends on separately
approved maintenance invocation**; no always-on retention guarantee is claimed.
Non-content idempotency/audit tombstones remain. Existing audit events are never
removed by the SMS cleanup.

## RPC and transaction behavior

The repository calls only the `ambassadors_sms_*` functions in the candidate:

| RPC suffix | Authority / behavior |
|---|---|
| `register_contact` | Manager; scoped externally verified attestation and keyed replay; no replacement |
| `grant_consent`, `revoke_consent` | Current owning customer; distinct purpose/expiry and keyed mutation receipts |
| `load_contact`, `get_receipt` | Owning customer; private phone only in the current consented contact load; receipts redacted |
| `enqueue` | Canonical task/contact/consent/version, immutable TTL/binding, scoped key replay and one intent per consent |
| `claim` | Customer-scoped keyed claim; database time, due/TTL/attempt bounds, revision + new attempt UUID |
| `begin_send` | Final live profile/memory-task/SMS/contact/TTL check and attempt CAS; save sending BEFORE HTTP |
| `suppress` | Same fenced claimed attempt only; persist redacted suppression |
| `settle` | Same authorized attempt; typed bounded result, duplicate digest replay, no blind resend |
| `apply_status` | Verified provider path; fixed account/service/attempt/SID, database-derived callback fingerprint, monotonic status |
| `opt_out` | Verified inbound provider path; account/service/phone scope and inbound SID dedupe; SMS-only revocation |
| `scrub_expired` | Manual manager/backend retention, key replay and bounded batch; no timers |

Every customer mutation first serializes on an org/customer advisory lock. Live
checks follow existing customer-agent lock order: customer → agent → task →
SMS contact/consent. Existing agent transitions never acquire SMS locks. No lock
is held across JavaScript/HTTP; authorization is a point-in-time boundary, not a
claim that an in-flight external message can be retracted after revocation.

`revision` fences ownership of the current attempt; the attempt UUID also changes
on reclaim/retry. `begin_send` keeps that attempt generation so an early signed
callback and the HTTP result can reconcile. A new claim increments it. Null or
stale revision/attempt arguments cannot authorize a send. Claimed leases can be
reclaimed only before HTTP, with a new generation. Sending/unknown can never be
reclaimed for another send, including after deadline. Provider acceptance is
not treated as delivery or as a business-task completion.

Only typed definitive 20429 rejection can become due retry work, at most three
attempts. SQL clamps requested retry time with its own clock, backoff and TTL.
Network ambiguity stays unknown. A signed callback for the same pre-persisted
attempt can attach a first SID and resolve unknown, including when it arrives
before HTTP settlement. Duplicate callbacks add no duplicate event; delayed
states do not regress delivery. Conflicting terminal observations/SIDs retain
`delivery_conflict`, not a fabricated success. New canonical receipt/task state
is never inferred from message delivery. SMS SQL does not mutate `agent_tasks`,
orders, inventory, action receipts or the A2A exchange journal.

Retention acquires the complete fixed demo customer set (`jordan`, `maya`,
`priya`, ordered with C collation) before mutation replay or any batch selection.
Every batch size therefore takes the same lock order, independent of contact or
outbox UUIDs and which records have expired. This deliberately serializes
retention across the three demo customers; ordinary single-customer operations
retain their existing scope. No new global role, table or scheduler is added.

A definitive HTTP `retry_safe`/`rejected` result followed by a same-attempt signed
status now records `delivery_conflict`, just as callback-before-rejection does.
The callback remains auditable without replacing the stored provider status with
a fabricated acceptance/delivery. Retry/suppressed rows accept such evidence only
when they contain that definitive result; unsent suppressed work stays denied.
Conflict cannot be reclaimed, and settlement/callback replays cannot reopen it.

Events attribute manager attestations, customer consent and backend delivery work separately. They carry only customer/notification/task/attempt/reference IDs, revision,
bounded delivery/result kind and error code. Settlements and callback dedupe
write audit evidence in the same transaction. Actual audit consistency, lock
behavior and crash/restart recovery still need the real isolated execution gate.

## Review findings and prepared tests

Source review corrected: notification expiry exceeding consent expiry; null
fence acceptance; missing sender-service binding on contact/callback lookups;
provider result versus early callback conflicts; event helper argument count;
timing-only retry sleep; and incorrect customer attribution for manager/provider audit events. The SQL fixtures use explicit rollback-scoped
`not_before` transitions for deterministic due/not-due cases; production RPCs
have no injected clock. No broad schema or permission fix was applied.

The prepared SQL fixture covers enqueue replay/change conflict, one intent per
consent, owner/tenant refusal, single claim winner/replay, stale revision/attempt,
unknown quarantine and callback reconciliation, callback dedupe/order/conflict,
separate task status, STOP dedupe/cancellation, no auto-opt-in, safe retry and
new-attempt fencing, task cancellation before send, expired contact visibility,
bounded retention/replay, no phone in events/responses, no commerce effects,
function ACL/RLS checks and exact rollback baseline hashes. It remains **NOT RUN**.
True multi-session contention and crash/restart behavior require additional
controlled execution at the later gate; sequential fixture checks are not race
proof. Official SDK signature verification is also not exercised by direct SQL.

## Exact proposed local gate, NOT authorization to execute

Run the source-only plan now if needed:

```sh
node scripts/verify-sms-candidate.mjs --plan
```

It returns exact current SHA-256 values and this future target:
`postgresql://neha@127.0.0.1:54329/ambassadors_sms_outbox_test`.
Neither existing A2A audit database is an allowed SMS target. The runner rejects
both, alternate hosts/ports, URL parameters and absent approval flags before I/O.
Flags are mechanical guards and do not constitute human approval.

After a separate explicit approval of the exact candidate/hash/permissions:

1. Verify target absence/identity and existing local backend roles. Create a new
   isolated SMS target only if separately approved; never reset/reuse another DB.
2. Apply the SMS auth-table scaffold, the 14 existing baseline migrations in
   order and the guarded `sms-candidate-seed.sql`, with no global role change. Never
   run the resetting `scripts/seed.sql` on this target. Inspect
   baseline: three consented customers, 30 products, 60 inventory rows, zero
   mutable auth/tasks/SMS/business/audit data and no other sessions.
3. Compile/apply the exact SMS candidate atomically and inspect private exposure,
   all 22 function invoker/EXECUTE grants and all four table RLS/ACL sets. Stop on
   compile/permission errors and return the exact diagnostic; do not weaken ACLs.
4. Only then permit `--execute --approved-local-fixtures` with
   `AMBASSADORS_SMS_FIXTURES_APPROVED=true` and the exact
   `AMBASSADORS_SMS_TEST_DATABASE_URL`. The runner executes only the existing-schema
   rollback fixture; it cannot apply scaffold/candidate or seed/reset anything.
5. Independently verify rollback hashes, no leaked connections/rows, unchanged
   stock/customer/audit state; retain sanitized logs and exact source/head/hash.
   Add controlled multi-session contention/restart verification before activation.

No step above was executed in this source turn. No local/hosted database was
connected; prior local DB audit baselines and PR snapshots remain untouched.

## Prepared contention verification (not executed)

On the separately approved fresh local target only, create rollback-scoped
expired records whose contact and outbox UUID orders disagree across customers.
Use two owner-controlled sessions and distinct retention keys: A with limit 1,
B with limit 100. A first acquires the three SMS customer advisory locks in C
order and remains in its transaction. Start B's retention call with bounded
statement/lock timeouts; inspect `pg_locks`/`pg_stat_activity` read-only to confirm
B waits at the first customer lock before changing any row. Roll A back, require
B to finish without deadlock, then roll B back. Repeat with the session limits
swapped and fresh keys. Verify the same customer/stock/audit hashes and no leaked
SMS/receipt rows or sessions. Do not commit fixture records or change production
clocks. The source invariant checks the pre-lock order; it is not a substitute
for this two-session test, SQL compilation or crash/restart verification.

## SDK and minimal demo setup still needed

The SDK patch passes `git apply --check` but is not applied/compiled. It imports
only official `twilio` and maps its constructor/`validateRequest`; it reads no
credentials and creates no client at import. Integrator ownership of dependencies
is unchanged. The configured package feed previously failed DNS and has no
cached Twilio package; do not switch registries or hand-roll crypto. Integrator
must restore authorized package access, install an approved exact SDK version
and test the concrete binding and official signature vectors with mocked HTTP.

The user must later supply/confirm: recipient E.164 number and verification
support, fictional customer mapping, capability-verified active non-trial
Twilio account/parent and approved Messaging Service/sender, explicit SMS purpose/expiry, exact one-demo copy/link/count and cost
approval. Supply credentials only through secure server configuration, never
chat/source/logs. Viraj must confirm the authenticated HTTPS task route/formal
A2UI renderer. Database execution, callback registration, runtime activation and
one real send/action/receipt journey each need their remaining gates.

This proposal adds no UI, renderer, shared DTO/dependency change, phone purchase,
credential configuration, real SMS, provider/route registration, runtime timer,
SQL application, push, merge or deployment.


## Trial acceptance clarification

A Twilio trial can support only a separately approved template-delivery smoke
test, not this personalized body/link acceptance. The current trial is limited
to predefined SMS templates, shared Twilio-owned trial numbers and verified
recipients, with 100 SMS units over 30 days. See the updated
`TWILIO_DEMO_HANDOFF.md` and [official trial docs](https://www.twilio.com/docs/usage/trials).
The custom-link provider now fails closed unless SDK-fetched account and parent
metadata establish active `Full` status; unknown/missing capability also blocks
before outbox claim. That source check changes no SQL, permissions or runtime
registration. It is mocked in credential-free tests and does not authorize an
upgrade, number purchase, account configuration or send. Physical retention,
SQL compilation/execution and official SDK installation gates remain unchanged.
