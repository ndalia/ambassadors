# Hosted Dew Edit MVP

## Scope and release gate

The first hosted release is an invited, single-tenant Dew Edit workspace. Customer
and product records are fictional; purchases remain simulated and receipt-backed.
Staff sign in to the relationship workspace. Customers sign in to their own
storefront. The existing local apparel and skincare environments remain supported.

The user authorized replacing the hosted Northline sample with Dew Edit on
2026-11-01. Export the existing sample records to a restricted backup before
provisioning. Schema migrations never reset or seed tenant data. Provisioning is
an explicit, separately confirmed operation against the selected project ref.

Do not declare this release usable until the deployed origin passes sign-in,
refresh, sign-out, customer ownership, receipt-backed purchase, human approval,
reviewed procedure reuse and relationship-worker checks. A build or a locally
hosted Auth rehearsal alone is insufficient.

## Additive compatibility contract

- `GET /api/v1/auth/config` returns the standard result envelope containing
  `{mode: 'local-demo' | 'supabase', configured: boolean}`. It exposes no keys,
  account list, tokens or role selection. An invalid/unconfigured hosted mode
  fails closed rather than falling back to a local persona.
- Existing login/session/refresh/logout responses remain unchanged. Hosted
  authority comes from verified Auth sessions and active server-owned bindings.
- `/api/v1/portal/*` preserves the existing storefront DTOs under hosted cookies.
  Its customer is always derived from the authenticated customer principal.
  Any supplied customer ID must match; staff sessions cannot impersonate a
  customer through this adapter. The local `/api/portal/*` adapter remains local.
- Hosted customer bindings may refer to a canonical saved customer in the one
  supported tenant. Staff roles remain explicitly bound by the server. Customer
  private agent memory is excluded from staff relationship-brain projections.
- `AMBASSADORS_HOSTED_PILOT_ENABLED` is default off. Enabling it requires the
  managed compatibility schema and successful readiness checks. Original local
  SQL installers retain their loopback and database guards.
- The service-only readiness RPC returns `{version, ready, missing: string[]}`.
  Readiness checks database capabilities and permissions without model calls.
  Worker progress is reported separately from configured enablement.
- Hosted worker dispatch uses a fixed HTTPS origin and a separate scoped secret.
  Browser sessions and caller-supplied actor IDs cannot authorize dispatch.
  Persisted due times, leases, fencing, model budgets and exact replay survive
  process replacement. Provider I/O holds no database locks.
- The selected Vercel team uses Hobby, whose daily cron limit cannot supervise
  the relationship cadence. The initial deterministic observer and internal
  draft executor use separate Supabase Cron jobs through the same canonical SQL
  functions. Each processes one due item per minute in its own transaction,
  with private enablement and overlap guards. Model generation remains disabled;
  the existing authenticated HTTP dispatcher is retained for future model work.

Outbound messaging, external-agent purchase delegation, live merchant imports,
real payments and public self-registration remain disabled for this release.
The deterministic relationship observer is enabled before bounded model planning.
Any enabled model generation retains the existing per-objective budget and
unknown-outcome rules.

## Verification record

On 2026-11-01 the managed foundation and runtime were applied to the selected
`ambassadors-demo` project. Readiness passed with no missing functions or grants.
All five prior order and receipt fingerprints were unchanged by the migrations.
The separately authorized, backed-up tenant replacement then created 12 Dew Edit
customers, eight products and two clearly separated historical purchase receipts.
Fourteen pilot logins were provisioned without sending email; their generated
credentials remain in an owner-only manifest outside the repository.

Local release checks currently include the full test suite and production build,
six migration trials against fresh and upgraded databases, two provisioning
replay trials, and two scheduler trials. The migration fixture matches all 24
function bodies/configurations in the actual earlier hosted baseline. All 35
ported SQL sections preserve their existing policy definitions. Real pg_cron
operation and the public hosted browser journey still require target verification.

The hosted migration history predates the repository's current timestamp layout
and contains split original migrations. Apply reviewed compatibility artifacts
by name/hash; do not run an unreviewed `supabase db push` against this project.
The compatibility tests cover the actual 18-table baseline separately from a
complete fresh repository install. External A2A cutover remains excluded.

No public availability is claimed until the deployed-origin release gates pass.
