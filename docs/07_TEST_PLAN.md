# 07 — Acceptance tests

## Local MVP verification — 2026-10-28

Two complete HTTP rehearsals against isolated local PostgreSQL/PostgREST passed from fresh seeds, followed by a full browser walkthrough using the six guided steps. Each produced two receipt-backed simulated orders, one escalation, and one approved automatic reuse. The browser verified explicit customer consent, persisted operator evidence, separate manager approval, and matching dashboard outcomes. Layouts were checked at 375, 768, and 1440 pixels without document overflow. The scenario was reset afterward for presentation.

TypeScript and the Webpack production build pass. Unit tests pass; database suites without dedicated test URLs remain explicitly skipped. The live HTTP/SQL rehearsals establish the core persistence path. Public hosting, real messaging and a fresh official-client protocol smoke are outside this local verification.

## P0 end-to-end (must work twice from fresh seed)
- [ ] Campaign preview ranks items differently for Maya, Jordan, Priya, using explainable preferences.
- [ ] Clicking customer offer creates a run with proper customer ID and tool trace.
- [ ] Simulated purchase always requires explicit, correctly scoped consent.
- [ ] Purchase price comes from server catalog, not client.
- [ ] Out-of-stock online product creates `STORE_FULFILLMENT_RULE_MISSING` case with full context.
- [ ] Human resolution persists store, operator evidence, resulting order receipt, and elapsed operator time.
- [ ] Human trace produces a proposed playbook; proposal is not auto-active.
- [ ] Only manager approves playbook; must pass positive and negative tests.
- [ ] Approved playbook automates the same type of *authorized* action for the next task.
- [ ] Business dashboard metrics reflect newly created events; refreshing doesn't reset state.
- [ ] Action retries use idempotency; no duplicate orders, no double stock decrements.

## P1 protocols
- [ ] A2A Agent Card validates; official client can send a request to official server; unauthorized requests fail.
- [ ] MCP client can discover and call the allowed 2–3 tools from actual MCP server.
- [ ] External personal agent cannot read other customers' private history.

## P1 UI
- [ ] Desktop/mobile layout usable at 375, 768, 1440 widths.
- [ ] All buttons work or are plainly disabled with explanation.
- [ ] Loading/error/empty states; accessible labels and keyboard navigation.
- [ ] Identical metrics between run detail and dashboard aggregate.

## Negative scenarios
- No consent, product not found, insufficient stock everywhere, unauthorized operator, unapproved playbook, wrong tenant, replayed order, forged price, malformed agent request.

## Tests & commands
Run `npm run typecheck && npm run test && npm run build`. Test with Supabase seeded data. Save actual log output in PR; do not claim passing until run.
