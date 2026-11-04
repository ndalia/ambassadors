# Release integrity and environment separation

Updated: 2026-11-03. This document describes the reproducible checks now in the
repository. A staging rollback/restore rehearsal and production capacity result
are still required; this document is not evidence those drills have happened.

## Supported runtime

Use Node.js 24 everywhere. `.nvmrc`, `.node-version`, package engines and CI agree
on the supported major; Vercel must use its Node.js 24 runtime. The hosting
provider controls patch updates, so exact local/hosted patch parity is not
claimed. Release evidence records the exact patch used for checks. Workers
started through npm and app/test/build commands fail early on another major.

```sh
nvm use
npm ci
npm run typecheck
npm test -- --reporter=default --reporter=json --outputFile=output/release/unit-tests.json
npm run test:integration
npm run build
npm run release:manifest
```

On this Mac, `PATH=/opt/homebrew/opt/node@24/bin:$PATH` can select the installed
runtime instead. `engine-strict` prevents installing with an unsupported engine.

## Disposable integration database

The required integration command uses only loopback PostgreSQL on port 54329 as
the current OS user, with `anon`, `authenticated` and `service_role` fixture roles.
It deliberately ignores hosted database URLs and provider secrets. The nine
selected suites create their own allowlisted databases, refuse a pre-existing
database, install repository migrations/fictional fixtures and clean up only
their own databases. They run serially because several share the same fixture
name. Do not run them concurrently with another copy of this command.

CI provisions a fresh PostgreSQL 17 service and fixture roles on every run. The image is pinned by digest from the [official Docker image metadata](https://github.com/docker-library/repo-info/blob/master/repos/postgres/remote/17.md); release evidence records that image reference.
Locally, use an isolated test PostgreSQL instance, not a production server. A
missing server/role or a failed SQL assertion fails the command; it cannot turn
the required gate into a successful skipped suite. These checks cover managed
migration install/upgrade, scheduler/wake behavior, mocked Telegram transport,
relationship lifecycle, bounded planner accounting, knowledge and governed
execution. They do not use real messaging or model providers.

The default suite still reports optional environment-dependent skips. Its JSON
report records those separately; the required integration report must contain
zero skipped/todo tests. Other optional protocol/live-provider checks are not
automatically enabled, and are not implied by this gate.

## Release evidence

CI retains test reports, the synthetic database capacity smoke results/query plans, and `output/release/manifest.json` for 30 days. The
manifest includes the exact Git commit, Node patch, production build ID,
lockfile hash, every migration hash, latest migration version, report hashes,
passing/skipped counts and CI run URL. Missing/failed test evidence or skipped
required integrations fails manifest generation. An uncommitted or untracked
source file marks the manifest non-releasable and exits unsuccessfully. Local
generated evidence is ignored by Git. Archive the manifest with a release if
retention beyond 30 days is needed.

For each deployment, retain its deployment ID/URL alongside this manifest and
verify its source commit and applied migration version match. The manifest alone
does not prove the hosting provider deployed that artifact or that database
migrations were applied. Configure `verify` as a required protected-branch check;
repository YAML cannot enforce the hosting account's branch-protection settings.

## Environment boundaries

| Environment | Hosting/database | Data and credentials |
| --- | --- | --- |
| Development | Local app plus isolated PostgreSQL | Fictional fixtures; local-only credentials |
| Staging | Separate Vercel project and Supabase project | Synthetic fixtures; separate worker/provider test credentials |
| Production | Separate Vercel project and Supabase project | Authorized customer data; production-only credentials; no demo seeds |

Never point a preview deployment at the production database or copy production
customer data to benchmark fixtures. Keep each project's origin, database keys,
worker tokens, webhook secrets and provider account settings separate. Confirm
the project identity before applying migrations. Creating paid projects or
enabling external sends remains a separate account/setup action.

## Release and rollback rehearsal

1. Record the current known-good deployment, source commit, database migration
   version, feature flags and scheduler configuration. Verify the backup/restore
   point before a schema change; record recovery objectives and the owner.
2. Run the checks above on the proposed exact commit. Deploy to staging using
   staging credentials, apply reviewed migrations there, and associate the
   deployment ID with the resulting manifest.
3. Rehearse the authenticated staff/customer story with fictional data: access
   isolation, one consented simulated purchase, duplicate-key replay, an operator
   resolution and separate Manager approval. Check receipts and audit events.
4. Pause staging job admission/schedulers, preserve accepted or unknown provider
   outcomes, and use Vercel's deployment rollback control to restore the recorded
   known-good deployment. Resume only after confirming the restored code is
   compatible with the current database schema. Do not reverse migrations or
   restore a database over new commercial/audit records to roll back application
   code. An incompatible schema needs a reviewed forward repair/restore plan.
5. Repeat the authenticated smoke story and verify job recovery creates no
   duplicate effects. Save the actual deployment IDs, timestamps, receipts and
   measured recovery time. Mark the rehearsal complete only after those checks.
6. Promote only the reviewed commit whose required checks passed. Retain the
   previous known-good deployment and record production's deployment ID and
   migration version. Verify current authentication and flags before admitting
   customer work.

Open gates: create/verify separate hosted staging and production projects,
configure required branch checks, associate actual hosted artifacts, rehearse
staging rollback and database restore, and run the roadmap's measured capacity
workload. No production readiness or recovery-time claim follows from local CI.
