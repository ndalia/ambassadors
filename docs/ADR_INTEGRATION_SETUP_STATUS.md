# Read-only integration configuration status

Integrator-approved 2026-11-04. Add staff-only
`GET /api/v1/integrations/setup` and `/integrations` using the additive
`src/contracts/integration-setup.ts` contract. This first slice inspects pure
server configuration only. It does not query provider accounts or claim a
verified connection, sender registration, persisted delivery, or production
onboarding. Those remain explicitly `not_checked`.

Distinguish disabled flags, incomplete local constraints, hosted-unavailable
Zapier ingestion and complete server configuration. Reuse existing validation
rules, including exact loopback origin/database restrictions and fixed HTTPS
SMS callback requirements. Include all five known Zapier capabilities once;
only Managers receive relative endpoint templates. Never return credentials,
SIDs, phone numbers, private IDs, digests, message bodies or raw provider data.

The only action on this page is refreshing this read. Do not expose activation,
credential entry, real sends, mock-order writes or browser-originated calls to
private Zapier ingestion routes. Customer/foreign-tenant reads are denied.
Verify roles, secret canaries, invalid/hosted/local configuration, no provider
calls, refresh behavior, session changes and mobile layout. An aggregate of
persisted ingestion/delivery evidence requires a separate scoped read and is
not implied by configuration readiness.
