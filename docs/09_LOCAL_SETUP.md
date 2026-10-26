# 09 — Local setup

## Tools
Node.js 24; npm; an isolated Supabase project for persisted database-backed scenarios. Without database configuration, the UI uses read-only fixtures.

## First boot
```bash
npm ci
cp .env.example .env.local
npm run dev -- --hostname 127.0.0.1 --port 3000
```
Open `http://127.0.0.1:3000` or `/landing.html`. For current backend behavior and required server-only settings, see [`src/server/README.md`](../src/server/README.md).

## Database-backed demo
1. Create a **demo-only** Supabase project.
2. Apply all current SQL files under `supabase/migrations/` in filename order.
3. Populate the server-only `.env.local` settings from `src/server/README.md` and restart.
4. Export `AMBASSADORS_DEMO_DATABASE_URL` in the shell, then run `npm run seed -- --confirm-demo-reset`. This reset command uses the process environment (not `.env.local`), requires `psql`, and applies `scripts/seed.sql` after checking the demo schema and tenant.

After a full database reset, clear localStorage for the demo origin before repeating the browser walkthrough; launch state and saved run links live in the browser and survive a database reset. Set `AMBASSADORS_DEMO_URL` explicitly to the URL and port where the demo server is running when using verification scripts.

## Common pitfalls
- Missing database configuration: the UI reads fixtures and mutations return `NOT_CONFIGURED`.
- Missing migrations on a configured database: requests return database errors and do not fall back to fixtures.
- A2A is a separate protocol surface, not `/api/v1`.
- Agent Lab is illustrative and sends no A2A or MCP request; verify those endpoints with the official-client scripts documented in `src/server/README.md`.
- `A2UI-style` means interactive cards; if implementing formal A2UI renderer, declare actual protocol version supported and test it.
- Human learning means narrow approved playbooks, not live fine-tuning.
