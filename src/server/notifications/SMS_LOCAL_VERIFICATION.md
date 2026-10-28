# Isolated SMS SQL verification

Verified locally on October 27, 2026 against source commit
`fc904370092cee91e671f479d49963ff16bb6234`.

Result: **PASSED LOCAL SQL ONLY**. This is not hosted Auth, Twilio signature,
provider delivery, runtime activation or formal A2UI rendering proof.

## Approved immutable inputs

| Artifact | SHA-256 |
|---|---|
| SMS candidate | `49424cafc82bcdfa3f524365dee316ed9a0152415c798b592ee5c99cdca03058` |
| Local auth scaffold | `40f0c73577fa17ece0463878198702a630210725dbe63b9d53d2e7326410b3bf` |
| Insert-only fictional seed | `61191beb82060febe4e17f2b6d36c8e508d644db163a1e87eaff45e932bf22b7` |
| Rollback regression | `1005ee3ce61e7e354ccafcd39c9a32dee0e4642ad5adbd86d3ddc806e47fcbee` |

The exact HEAD, these four hashes and all 14 baseline migration hashes matched
before writes. The target `ambassadors_sms_outbox_test` was absent at
`127.0.0.1:54329`; it was created fresh under the existing `neha` role. Existing
`anon`, `authenticated` and `service_role` roles were reused, not altered or
created. The approved local auth scaffold, 14 baseline migrations, insert-only
seed and atomic SMS candidate all completed. No reset/drop/truncate was used.
The database remains available for inspection with seed/schema only.

## Actual checks and limits

The exact rollback-only regression passed **54 assertions**, including both
arrival orders of callback versus retry-safe/permanent rejection, persistent
conflict/no-resend, callback and settlement replay, ambiguity quarantine,
opt-out, task cancellation, retry fencing, expired phone/callback retention and
ACL checks. These are SQL boundary tests; the callback signature was not tested.

Independent read-only audits before and after found identical content hashes
for **all 31 public/auth/SMS tables**, identical function definitions/ACLs and
policies, four private RLS tables and 22 invoker service-only SMS functions.
PUBLIC/anon/authenticated have no SMS function execution; anon/authenticated
have no private schema/table access. Service table rights match the proposal:
SELECT/INSERT/UPDATE on contacts/consents/outbox; SELECT/INSERT/DELETE on callbacks.

Three customers, 30 products and 60 inventory rows remain unchanged. Audit event
count was zero before and after: rollback preserved that exact empty baseline.
No auth accounts/sessions, SMS fixture rows, mutation receipts, tasks, orders or
action receipts remain. No other target sessions were present at either audit.

Follow-up rollback-only contention, owned-session crash rollback, lease fencing
and provider-ID cleanup are verified in `SMS_CLOSURE_VERIFICATION.md`. Shared
committed-row races and durable crash recovery remain untested. Retention source locks
all demo customers in deterministic C order; the controlled two-session plan
remains in `SMS_PERSISTENCE_PROPOSAL.md`. The original regression tests phone/callback
cleanup; the follow-up separately exercises provider-ID cleanup. No timer
or always-on physical purge guarantee is established.

Sanitized local evidence:
`/private/tmp/ambassadors-sms-approved-db-cenjq1e5/verification-receipt.json`
SHA-256: `9097130976c1cd5c4b5ae6682d7076bc84051a5c08a4bca6df813dfca1ae90cc`.
That receipt includes the complete approved source hashes, setup stage ledger,
regression receipt and independent audit hashes. A private read-only audit
helper required an output-handling correction; no approved artifact changed and
no completed database write stage was retried.

Existing exact-source checks at the verified commit passed typecheck, 110 focused
tests (one SQL integration skipped), 496 full-suite tests (103 skipped), production
build, source plan and SDK patch applicability. The actual SQL regression above
was subsequently run through its approved gated runner.

## Backend handoff for Viraj

The concrete repository contracts are `registerVerifiedContact` (existing
manager attestation), customer `grantConsent`/`revokeConsent`, current scoped
`loadSmsContact`, outbox enqueue/claim/beginSend/settle and owner-only `getReceipt`.
They remain explicit test-only factories with no registered route or worker.
Callbacks require official-SDK verification before the webhook repository.
No client identity, price, business approval or task completion is inferred from
an SMS receipt.

Keep the authenticated browser A2UI demo separate from SMS delivery. The browser
must load the canonical task using the existing authenticated customer session;
links grant no authority. Formal rendering and browser integration are separate
UI-owner work. See `TWILIO_DEMO_HANDOFF.md` for the proposed route/copy boundary.
The custom-link SMS provider fails closed on Trial/unknown account capability;
the reported free-trial allowance does not enable personalized link delivery.
No recipient, real send, paid upgrade, number purchase, credential setup, hosted
change or runtime activation occurred or is implied by this verification.
