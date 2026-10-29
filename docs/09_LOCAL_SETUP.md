# 09 — Local setup

## Tools
Node.js 24; npm; an isolated Supabase project for persisted database-backed scenarios. Without database configuration, the UI uses read-only fixtures.

## First boot

For the prepared local machine, use the one-command persisted demo:

```bash
PATH=/opt/homebrew/opt/node@24/bin:$PATH npm run demo
```

This requires the installed PostgreSQL service on `127.0.0.1:54329`, `psql` on PATH, and PostgREST (the prepared binary is detected at `/private/tmp/ambassadors-postgrest/postgrest`; otherwise use `AMBASSADORS_POSTGREST_BIN`). It creates and seeds only `ambassadors_demo_20261028` on first boot, then starts PostgREST, its URL-prefix adapter, and Next.js at `http://127.0.0.1:3000`. Set `AMBASSADORS_LOCAL_PGPORT` if your local PostgreSQL uses another port. No hosted credentials are required; generated session and service credentials remain in the startup process environment. Stop with Ctrl+C; database state is retained.

For a fresh storyline while the app is running:

```bash
PATH=/opt/homebrew/opt/node@24/bin:$PATH npm run demo -- --reset-only
```

Then click **Clear saved demo view** above the workspace. This removes only saved campaign/run links and keeps your selected persona. Reset removes only the fictional scenario data in this dedicated demo database. `--reset` resets before starting services.

For manual server configuration instead:

```bash
npm ci
cp .env.example .env.local
npm run dev -- --hostname 127.0.0.1 --port 3000
```
Open `http://127.0.0.1:3000` or `/landing.html`. For current backend behavior and required server-only settings, see [`src/server/README.md`](../src/server/README.md).

## Authentication mode
`AMBASSADORS_AUTH_MODE=local` with `AMBASSADORS_LOCAL_DEMO=true` enables loopback-only demo personas and the environment-configured agent demo token. For hosted login, set `AMBASSADORS_AUTH_MODE=supabase`, set `AMBASSADORS_APP_ORIGIN` to the exact app origin, and configure `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` in the server environment. Non-loopback hosted origins require HTTPS. Loopback HTTP may be used for local backend-only end-to-end tests in supabase mode against real Supabase Auth; that does not enable local personas. Keep the service-role key server-only; hosted users must have a server-side role binding. Hosted A2A/MCP uses customer-issued persisted delegations. There is no public signup or client-selected role.

## Database-backed demo
1. Create a **demo-only** Supabase project.
2. Apply all current SQL files under `supabase/migrations/` in filename order.
3. Populate the server-only `.env.local` settings from `src/server/README.md` and restart.
4. Export `AMBASSADORS_DEMO_DATABASE_URL` in the shell, then run `npm run seed -- --confirm-demo-reset`. This reset command uses the process environment (not `.env.local`), requires `psql`, and applies `scripts/seed.sql` after checking the demo schema and tenant.

After a full database reset, clear localStorage for the demo origin before repeating the browser walkthrough; launch state and saved run links live in the browser and survive a database reset. Set `AMBASSADORS_DEMO_URL` explicitly to the URL and port where the demo server is running when using verification scripts.

## Common pitfalls
- Node.js 24 is required by the local launcher; this machine's shell defaults to Node.js 20, so use the explicit PATH above.
- The build and local launcher use Webpack because Turbopack's CSS worker cannot bind its required port in this restricted environment.
- Missing database configuration: the UI reads fixtures and mutations return `NOT_CONFIGURED`.
- Missing migrations on a configured database: requests return database errors and do not fall back to fixtures.
- A2A is a separate protocol surface, not `/api/v1`.
- Agent Lab is illustrative and sends no A2A or MCP request; verify those endpoints with the official-client scripts documented in `src/server/README.md`.
- `A2UI-style` means interactive cards; if implementing formal A2UI renderer, declare actual protocol version supported and test it.
- Human learning means narrow approved playbooks, not live fine-tuning.
