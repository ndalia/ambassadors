# 09 — Local setup

## Tools
Node.js 20.9+ recommended; npm; Supabase project or local Supabase CLI for database-backed scenarios. The starter UI uses fixture data and works without Supabase.

## First boot
```bash
npm install
cp .env.example .env.local
npm run dev
```
Open `/dashboard` or `/landing.html` (the latter is the prior static Ambassadors landing page).

## Database-backed demo
1. Create a **demo-only** Supabase project.
2. Apply `supabase/migrations/0001_initial.sql` through the SQL editor or Supabase migration workflow.
3. Apply `scripts/seed.sql` to seed products, customers and inventory.
4. Populate server-only `.env.local` keys (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`) and restart.
5. **Developer A must implement server repositories first**; the starter does not auto-connect just because env vars are present.

## Common pitfalls
- Missing migrations: UI reads fixtures but mutations aren't wired.
- A2A is a separate protocol surface, not `/api/v1`.
- `A2UI-style` means interactive cards; if implementing formal A2UI renderer, declare actual protocol version supported and test it.
- Human learning means narrow approved playbooks, not live fine-tuning.
