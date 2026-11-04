# Provider-free roadmap HTTP rehearsal

`scripts/verify-roadmap-http.mjs` is the functional HTTP proof for the US SMS/Zapier pilot slice. It starts the current `.next` production build, a loopback PostgREST 16 binary, and the local REST prefix adapter against a newly generated `ambassadors_roadmap_http_*` database.

Use Node 24 and an isolated PostgreSQL instance on `127.0.0.1:54329` with the existing `anon`, `authenticated` and `service_role` fixture roles. It connects as the current OS user. Set `AMBASSADORS_POSTGREST_BIN` to an installed PostgREST executable; on this Mac the default is `/private/tmp/ambassadors-postgrest/postgrest`. The runner installs no binary or cluster roles. Run it after a production build:

```sh
PATH=/opt/homebrew/opt/node@24/bin:$PATH npm run build
PATH=/opt/homebrew/opt/node@24/bin:$PATH node scripts/verify-roadmap-http.mjs
```

The runner refuses an existing database name, installs every managed migration in an explicit transaction, creates fictional Auth users/sessions with future `not_after` values, seeds `scripts/seed.sql`, and drops only its own database and child processes in `finally`. It passes Next a preprocessed, minimal sanitized environment so `.env.local` values are not applied; PostgREST also receives only explicit fixture settings with loopback `SUPABASE_URL`, random fixture JWT/session/Zapier values, and provider flags/credentials disabled.

The proof covers:

- two identical POSTs to `/api/integrations/mock/order-events`: the original `recorded` receipt is returned idempotently, one persisted merchant fact/event remains, and the purchase-fact/notification IDs are unchanged;
- unchanged `orders`, `demo_consents`, and inventory fingerprint; two merchant notifications both `skipped`, zero `accepted`, and zero SMS outbox rows;
- a 403 unauthenticated staff page request, an operator fixture session, customer count/cursor traversal (2 + 1 of 3), and empty cases/playbooks pages;
- no high-level provider flags or credentials and no provider calls in this rehearsal.

The runner writes a secret-free summary to `output/release/roadmap-http-rehearsal.json` (ignored by git). It does not claim a 30-minute soak, hosted delivery, Twilio delivery, or browser-width proof. Use the existing local demo/CUA flow separately for visual checks.
