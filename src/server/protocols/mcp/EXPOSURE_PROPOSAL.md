# Proposed customer-agent exposure through MCP

Status: review only. This document does not register a resource, tool, scope,
credential or grant. Existing MCP clients still see the three commerce tools
and the consent-scoped profile resource. A separate approval is required before
implementing this proposal or extending the delegation contract.

## Smallest first exposure

Start with an owner-bound, read-only task resource:
`ambassadors://customer/tasks/{taskId}`, advertised as a resource template.
Return task ID, kind, state, version,
checkpoint step and timestamps only. Do not return proposals, customer profile,
memory values, confirmation receipt contents, message history or internal SQL
state. Unknown and foreign task IDs have the same not-found response.

A second, separately reviewed resource could expose customer-confirmed memories
at `ambassadors://customer/brain`. It must require explicit customer approval
for the memory purpose and external access, rather than inferring permission
from an existing profile or purchase delegation. Return only currently active
values and their content-free provenance. Expiry, correction or revocation must
invalidate server-retained response copies and derived proposals before another
read. The server cannot erase content already delivered to a client or model.

Keep memory writes and task mutations out of the first exposure. In particular,
an external agent cannot confirm its own inferred memory, grant retention
consent, approve a purchase, or extend its authority. A future task-advance or
cancel tool must call the canonical ownership/idempotency/version transition;
it must not duplicate that logic in the transport callback.

## Authorization contract to review

Existing grants do not authorize either proposed resource. The integrator must
define how a customer explicitly issues and revokes the additional, narrow
authority. Do not overload `allowPurchases`, accept a caller-declared customer,
or mint credentials as part of a resource read. Every request must revalidate
the existing authenticated grant, owner, tenant, expiry and revocation, plus
the approved capability. Memory access additionally requires fresh profile and
recommendation-memory consent. Use `Cache-Control: private, no-store` on HTTP
responses. MCP has no standard cache-control resource field; SDK cache hints
must not substitute for fresh authorization on every subsequent server read.

Persist only minimized access audit metadata: principal/grant identifier,
customer/tenant, capability, resource ID, timestamp and typed outcome. Do not
record bearer values, memory content, free-form client context or raw errors.

## Acceptance tests before registration

Use the official MCP client and an isolated local PostgreSQL target:

1. Both `resources/list` and `resources/templates/list` omit the proposed
   resources for every legacy grant.
2. A specifically authorized customer grant reads only its own allowed task
   fields; arbitrary or another customer's IDs reveal no data.
3. Expired/revoked grants fail on an already initialized client, including a
   replayed resource URI. Profile withdrawal also blocks memory reads.
4. Memory correction returns the current revision; replacement consent exposes
   no prior consent values. Expiry/revocation scrubs
   values and old derived task/receipt proposals before any replay.
5. Every read leaves budgets, inventory, orders, task versions and retention
   consent unchanged. Error output and audit rows contain no credentials.
6. An unchanged legacy client retains its current three-tool behavior and
   separate purchase-consent requirements.

MCP resource support does not imply implementation of the optional MCP Tasks
extension. Durable A2A tasks and first-party checkpoint APIs are separate from
that extension.
