# Provider-free roadmap HTTP rehearsal

`scripts/verify-roadmap-http.mjs` is the functional HTTP proof for the US SMS/Zapier pilot slice. It starts the current `.next` production build, a loopback PostgREST 16 binary, and the local REST prefix adapter against a newly generated `ambassadors_roadmap_http_*` database.

Use Node 24 and an isolated PostgreSQL instance on `127.0.0.1:54329` with the existing `anon`, `authenticated` and `service_role` fixture roles. It connects as the current OS user. Set `AMBASSADORS_POSTGREST_BIN` to an installed PostgREST executable; on this Mac the default is `/private/tmp/ambassadors-postgrest/postgrest`. The runner installs no binary or cluster roles. Run it after a production build:

```sh
PATH=/opt/homebrew/opt/node@24/bin:$PATH npm run build
PATH=/opt/homebrew/opt/node@24/bin:$PATH node scripts/verify-roadmap-http.mjs
```

The runner refuses an existing database name, installs every managed migration in an explicit transaction, creates fictional Auth users/sessions with future `not_after` values, seeds the existing Dew Edit skincare scenario, and drops only its own database and child processes in `finally`. It adapts only the skincare seed's exact database/port guard to its newly owned target; the shared demo database is untouched. Next receives a preprocessed, minimal sanitized environment so `.env.local` values are not applied; PostgREST receives only explicit fixture settings with loopback `SUPABASE_URL`, random fixture JWT/session/Zapier values, and live provider flags/credentials disabled.

The proof covers:

- two identical POSTs to `/api/integrations/mock/order-events`: the original `recorded` receipt is returned idempotently, one persisted merchant fact/event remains, and the purchase-fact/notification IDs are unchanged;
- during the mock order-event phase, unchanged `orders`, `demo_consents`, and
  inventory fingerprint; two merchant notifications both `skipped`, zero
  `accepted`, and zero SMS outbox rows;
- a 403 unauthenticated staff page request, an operator fixture session, all 12
  Dew Edit profiles traversed in pages of two, and empty cases/playbooks pages
  before the separate governed purchase rehearsal;
- ten parallel HTTP purchase requests using one fictional customer's fresh
  consent and one key: one simulated order/run/case, with another customer denied;
- persisted case claim, handoff, note and triage; exact saved replay, stale-version
  rejection and customer denial from the internal audit;
- bounded run summary and two event pages traversing exact microsecond ties,
  staff evidence visibility and customer/foreign-customer privacy checks;
- live messaging/model flags and credentials disabled, the mock Zapier ingress
  enabled with a random fixture token, and zero SMS outbox rows. This is
  configuration/database evidence; the harness does not independently count
  outbound network calls.

The runner writes a secret-free summary to `output/release/roadmap-http-rehearsal.json` (ignored by git). It does not claim a 30-minute soak, hosted delivery, Twilio delivery, or browser-width proof. Use the existing local demo/CUA flow separately for visual checks.

## Isolated restart and restore mode

Pass `--restart-drill` to create a new temporary PostgreSQL 17 cluster on a free
loopback port instead of using port 54329. The runner checks for `initdb`,
`pg_ctl`, `psql`, `pg_dump` and `pg_restore` before creating the cluster; set
`AMBASSADORS_POSTGRES_BIN_DIR` when those tools are outside PATH. It creates only
the fixture roles inside its own cluster. No existing database server is stopped.

After the HTTP story it immediately stops and restarts the owned cluster,
verifies staff API recovery and exact mock-order replay, creates a custom-format
backup, and restores it into a separate owned database. It compares core fixture
counts and the persisted merchant idempotency receipt. The summary records
restart/restore durations and the limited assertions actually checked. This is
a fictional local recovery drill, not a hosted staging rollback, a production
backup guarantee or a measured recovery objective.

Cleanup stops only the cluster under the newly created temporary path. If that
stop fails, files are retained and the runner fails rather than deleting a
possibly running cluster. Missing tools and host shared-memory limits fail the
drill. The current Mac's SysV segment limit prevented a second cluster from
initializing. The isolated drill passed in [Linux CI run
41752817137](https://github.com/ndalia/ambassadors/actions/runs/41752817137) for
PR head `626a60c` (tested PR merge `fed6d7b7ed7ec3ce2838f0868e1e3eb7c1711c19`).
The retained fictional fixture report records 936 ms for restart/API recovery
and 759 ms for restore. These measurements are for that small CI fixture only,
not a production recovery objective. The release manifest records 2,727 passing
unit/UI checks, 120 optional skips and 36 passing required database checks with
zero skips for that commit.

Global SIGINT/SIGTERM handling also covers setup and migrations. The companion
`scripts/verify-roadmap-interruption.mjs` launches its own rehearsal child,
interrupts it immediately after that child announces its newly created database,
and verifies the child's exact database and temporary directory were removed.
It never selects an arbitrary database by a broad prefix. CI runs this fault
check against its disposable port 54329 fixture server and retains the summary.
