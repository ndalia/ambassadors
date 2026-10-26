# 08 — Integration strategy and ownership

## Code boundaries
A touches `src/server/**`, `src/app/api/**`, `supabase/**` and `tests/server/**`. B touches `src/app/(workspace)/**`, `src/components/**`, `src/app/globals.css`, `tests/ui/**`. Integrator alone edits `src/contracts/**`, root config, dependencies and shared fixtures.

## API freeze
At kickoff, contract owner posts:
- exact result envelopes, statuses and DTOs;
- fixtures from `src/fixtures/demo-data.ts`;
- human-readable endpoint matrix from `docs/03_API_CONTRACTS.md`.

## Communication format (max 3 min per update)
```
SHIP: <endpoint/component>
READY: <URL or route>
RETURNS: <type>
BLOCKED BY: <dependency or none>
TESTS: <commands and result>
```

## Merge contract
- A must never silently change field names or meanings.
- B must put all first-party calls in `src/lib/api-client.ts` (B-owned) rather than fetching ad hoc.
- A returns typed failures, not HTTP 200 with a fake success.
- For API stubs, B can display fixtures but must show “Sample data / Not connected” states.
- Protocol adapters may be deferred but must never be masqueraded as compliant.

## Shared deps
A sends integrator a list of required packages; integrator updates `package.json` and lockfile once, early. B does the same. Avoid both committing package-lock concurrently.

## Demo seed
No hidden developer console edits. A owns a repeatable `npm run seed` command or SQL reset so B can test same state.
