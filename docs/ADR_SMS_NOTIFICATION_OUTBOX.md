# ADR: Managed SMS notification outbox

Status: accepted for the US SMS-first pilot, default-off runtime
Date: 2026-11-03

## Decision

Install the reviewed SMS persistence candidate as
`supabase/migrations/20261103233945_sms_notification_outbox.sql`. The filename
was generated with the official Supabase CLI. The managed copy preserves the
candidate's schema, RPCs, ACLs, RLS, immutable provenance, idempotency, STOP
suppression, callback deduplication, unknown-outcome quarantine, and bounded
retention. The managed copy removes the candidate's outer `BEGIN`/`COMMIT`
wrapper because the migration runner owns transaction boundaries and adapts its
DDL for safe replay: schemas, tables, and indexes use `IF NOT EXISTS`, functions
use `CREATE OR REPLACE`, the four policies are conditionally created, and the
immutable outbox trigger is dropped and recreated with the exact candidate
definition. The historical candidate remains unchanged. These are install-time
idempotency adaptations only; they do not change any SMS authority or runtime
behavior.

This migration is persistence only. It does not register a Twilio sender,
provider callback, scheduler, worker, phone number, or customer-facing route.
The server runtime and SMS route remain default-off and must revalidate the
current authenticated customer session, task version, contact attestation, and
explicit `demo_notification` consent.

## Scope and authority

The schema is deliberately bounded to Northline's three fictional pilot
personas: Maya, Jordan, and Priya. `demo_notification` is the only consent
purpose. This is a pilot boundary, not marketing authority and not a 10,000-
recipient enrollment. Existing recommendation, purchase, and memory consent do
not grant SMS permission. SMS acceptance or delivery never completes a business
task or creates an order.

All SMS tables live in `ambassadors_sms_private`, which must remain outside
Supabase Data API/GraphQL exposed schemas. Every SMS function is `SECURITY
INVOKER` with an empty search path; PUBLIC, `anon`, and `authenticated` lose
schema/table/function access, while only `service_role` receives the bounded
backend privileges. RLS remains enabled as defense in depth.

## Reset and reinstall invariant

The canonical reset continues to operate only on the existing fictional
Northline tenant and its allowlisted public relations. SMS tables are private
and are not added to the public relation allowlist. Their foreign keys point to
canonical customers/tasks; the existing `TRUNCATE ... CASCADE` in
`scripts/seed.sql` therefore removes any SMS contact, consent, outbox, or
callback rows before the same fictional seed is inserted. The reset does not
drop the private schema or change roles. Reinstalling the managed migration on a
fresh database creates empty SMS tables and no provider activity.

## Verification

On 2026-11-03, all current managed migrations plus this migration were installed
in a fresh `ambassadors_sms_binding_test` database on `127.0.0.1:54329` using
fictional seed data. The existing rollback fixture passed 54 assertions. An
independent audit found 4/4 SMS tables with RLS, 0 `anon`/`authenticated` table
access, 0 `anon`/`authenticated` SMS function execution, 22/22 invoker
service-only functions, 0 residual SMS rows, and 0 residual audit events. The
database was dropped after verification. No hosted database, credentials, or
provider was accessed.

This proves local SQL/ACL/RLS behavior only. Hosted migration application,
Twilio signature validation, real delivery, A2UI rendering, sender registration,
and live-recipient smoke testing remain separate activation gates. The managed
migration gate also reapplied this migration after inserting committed fictional
rows in all four SMS tables; table snapshots and two consecutive
`ambassadors_sms_get_receipt` reads were byte-for-byte unchanged before and
after reinstall, followed by a successful canonical reset.
