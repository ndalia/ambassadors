# AGENTS.md — Ambassadors build rules

## Mission
Deliver a convincing **working** 3-minute demo in 48 hours with two parallel developers. Customer experience is proactive (offers, purchases, retention), human users get zero-prompt action cards, external agents get A2A, and a managed operator resolves exceptions while the system captures operational knowledge.

## Path ownership (strict)
- Developer A: `src/app/api/**`, `src/server/**`, `supabase/**`, `scripts/**`, `tests/server/**`.
- Developer B: `src/app/(workspace)/**`, `src/components/**`, `src/app/globals.css`, `tests/ui/**`, `public/ui/**`, `src/lib/api-client.ts`, `src/lib/client/**`.
- Integrator: `src/contracts/**`, `.env.example`, `package.json`, `tsconfig.json`, `next.config.*`, root layout, `docs/03_API_CONTRACTS.md`.
- Existing `public/landing.html` is a reference only; don't overwrite without user request.
- Shared fixtures live at `src/fixtures/**`; only integrator updates when shape changes. A should implement persistence and can import fixtures read-only.

## Rules of engagement
1. Read `docs/01_PRD.md`, `docs/02_ARCHITECTURE.md`, `docs/03_API_CONTRACTS.md`, `docs/05_SECURITY.md`, `docs/07_TEST_PLAN.md`.
2. Do not change frozen wire contracts without integrator-approved ADR. Add adapters on your side if necessary.
3. Each feature is a vertical slice: UI action -> authorized server action -> event -> receipt -> updated UI/metrics.
4. Every mutation accepts `idempotencyKey`; save a receipt and prevent duplicate simulated purchases.
5. The server determines price and customer authorization; never trust caller-supplied price or `agentId`.
6. Approvals must be represented as explicit persisted state transitions. No autonomous policy escalation based solely on an LLM output.
7. Never train a model on confidential customer/operator data without rights and consent. MVP learning = structured traces + rules + playbooks + evaluation.
8. No secrets in browser bundles. Keep service-role credentials server-side.
9. Mark seeded metrics and products as illustrative. No false claims of real customers or transactions.
10. Run tests and document work remaining; do not report stubs as completed features.

## Model/tool choice
- Use deterministic recommendation ranking and workflow policy checks first.
- An optional LLM may generate personalized explanations and propose playbook summaries.
- MCP is for exposing governed business capabilities. A2A is for other personal agents to exchange tasks with business agents. They are not interchangeable.
- Use official SDKs when implementing protocols, and validate Agent Card/wire interoperability.

## DoD
1. `npm run typecheck` passes.
2. Tests include happy path and negative path (unauthorized purchase, duplicate idempotency key, approval bypass, repeated case).
3. Demo reset can reproduce same storyline twice.
4. Operator resolution creates a persisted structured trace and a separately approvable playbook.
5. Observability reflects persisted events not arbitrary counters.
6. Responsive, accessible UI; all advertised actions have behavior.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
