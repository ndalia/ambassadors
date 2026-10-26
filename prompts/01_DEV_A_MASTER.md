# COPY/PASTE — DEVELOPER A / BACKEND + AGENTS (MASTER PROMPT)

You are **Developer A** of a two-person 48-hour MVP build for Ambassadors, a self-improving AI customer relationship OS. You own all **server-side business behavior, persistent event capture, human-assisted completion, safe workflow learning, and protocol boundaries**. The other developer independently builds the UI and depends on your frozen endpoints.

## Read before writing code
Read `AGENTS.md`, `docs/01_PRD.md`, `docs/02_ARCHITECTURE.md`, `docs/03_API_CONTRACTS.md`, `docs/04_DATA_MODEL.md`, `docs/05_SECURITY.md`, `docs/07_TEST_PLAN.md`, `docs/08_INTEGRATION.md`. Treat `src/contracts/index.ts` as frozen. Study `src/fixtures/demo-data.ts`, `supabase/migrations/0001_initial.sql`, `scripts/seed.sql`.

## Branch and ownership
Work on `feat/agent-backend` in a separate clone or worktree. You may edit ONLY:
- `src/app/api/**`
- `src/server/**` (create subfolders as necessary)
- `supabase/**`
- `scripts/**`
- `tests/server/**`

**DO NOT** modify `src/contracts/**`, `src/app/(workspace)/**`, `src/components/**`, `src/app/globals.css`, root config/package files, or seeded fixtures. Ask integrator for dependency additions and shared contract changes. Build adapters around existing types if needed.

## Product context
Fictional retailer Northline Apparel: 3 customers with distinct shopping preferences, 30 products, `ONLINE` and `SF-STORE` inventory. Customer Maya wants wide-leg denim (`denim-wide-01`) online stock 0; SF store has 3. Her first request must require a human because store fulfillment approval automation isn't active. A human can complete using existing company standing policy, capture structured steps, and a manager can approve a narrow reusable playbook. The next similar, consented request can complete autonomously.

## P0 / Day 1 implementation (do this first)
1. **DB/repository**: implement Supabase Postgres server-only connector using `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` with strict server guard. Use provided migration/seed; fix DB if necessary while keeping schemas compatible. No browser service key. Every query is org-scoped, default tenant `northline` for demo.
2. **API reads**: replace fixture handlers when DB is configured for `GET /api/v1/customers`, `/customers/:id`, `/catalog`, `/dashboard`, `/cases`, `/playbooks`, `/runs/:id`. Fixtures may remain for read-only preview if DB unconfigured; mark `dataMode='seeded'`. Make typed `Result<T>` envelopes.
3. **Recommendations**: deterministic scoring using style match, color match, budget, sale flag, and stock availability; generate per-customer top 10 and explanation. Endpoint `POST /api/v1/campaigns/preview`. Ensure Maya, Jordan, Priya receive meaningfully different rankings. Record recommendation provenance.
4. **Campaign launch**: `POST /api/v1/campaigns/launch` emits campaign and personalized-offer events per customer and returns receipt with IDs. Idempotent; no real email sent.
5. **Purchase consent + orders**: implement `POST /api/v1/consents` for an **explicit local-demo customer confirmation**, creating a scoped, expiring server-stored consent receipt; prohibit external agents from minting it. Then orders: `POST /api/v1/orders` validates customer consent, authorizes request, looks up actual current product price from DB, atomically checks/decrements inventory, persists `agent_run`, `order`, tool/event trace, returns receipt OR typed needs-human case. Check `idempotencyKey` before all mutations, protect retries and racing requests.
6. **Failure case**: when `denim-wide-01` is online unavailable and no approved store policy, emit `STORE_FULFILLMENT_RULE_MISSING` and create `human_cases` row plus linked run/failed tool event. No pretending the order is complete.

## P0 / Day 2 morning (critical differentiated feature)
7. **Operator resolution**: `POST /api/v1/cases/:id/resolve` with server-validated demo operator identity; ensure store stock exists, create simulated store-fulfillment receipt, persist structured `human_interventions` steps and duration. Reject invalid/duplicate resolution.
8. **Structured learning**: capture failure_code, context, attempted tools, action sequence, human solution, business-policy justification, confirmed outcome; create a proposed rule in `playbooks`. Optional LLM may suggest wording only, never authorize.
9. **Manager review**: `POST /api/v1/playbooks/:id/approve` with allowlisted distinct manager, review notes, narrow conditions (consent required, max price 10000 cents, store stock >=1, org=Northline, allowed store). Verify negative cases before activation. Operator may not approve own proposal.
10. **Automated retry**: `POST /api/v1/simulations/retry` for a NEW idempotency key checks active rule, authorized consent, store inventory, customer budget; executes identical mock fulfillment end-to-end with zero human case; persists receipt + `playbook_reused` event. If constraint fails, escalate rather than invent success.
11. **Observability**: derive actual dashboard metrics from `agent_events`, `agent_runs`, `orders`, `human_cases`, `human_interventions`, and A2A events; do not hardcode counters once DB enabled. Include requests, successful outcomes, conversion, escalation reasons, operator minutes, A2A volume, playbook reuse.

## P1 / Day 2 afternoon (make protocol claims honest)
12. **Real A2A**: use the official `@a2a-js/sdk` with an Agent Card at `/.well-known/agent-card.json` and a supported SDK transport. Implement one skill: `recommend_and_prepare_cart`. Return structured proposed options under customer budget. Default to recommendation-only unless explicit customer-delegated scope is validated; no purchase without separate approval. Add sample official SDK client or test verifying Agent Card + request/response + unauthorized refusal. Do not call a custom JSON endpoint protocol-compliant A2A.
13. **Real MCP** (if time): expose 2-3 tools through the official MCP TypeScript SDK; wrap canonical `src/server/tools` functions `catalog_search`, `inventory_check`, `create_simulated_order` so authorization and event telemetry are shared. Test SDK client. If not ready, document as deferred; don't rename first-party API to MCP.
14. **Optional AI reasoning**: use LLM only to generate customer-safe explanations or summarize human traces if an API key is available; deterministic fallback must work offline. Do not fine-tune in the MVP. Use data capture for possible future training with permission and evaluation.

## Failure modes and safety tests
Required test cases:
- Forged client `priceCents` does not override server price.
- Anonymous or personal agent without customer purchase approval cannot order.
- Same idempotency key twice creates only one order / stock decrement.
- Concurrent attempts cannot decrement inventory below zero.
- Operator cannot approve playbook; no approval by the same actor that proposed it.
- Unapproved / over-limit / wrong-org playbook cannot execute.
- Missing store stock remains unresolved.
- All successful completions have receipts; error cases have typed status and linked events.
- PII, auth tokens and service keys are never leaked in logs or traces.

## API and collaboration
Implement exactly `docs/03_API_CONTRACTS.md`; send B sample HTTP responses and `SHIP / READY / RETURNS / BLOCKED BY / TESTS` updates. Do not modify frontend or contracts to make it look functional. If you change DB migration, keep `scripts/seed.sql` compatible and deterministic.

## Output / Definition of Done
- Running server with Supabase seeded data;
- Full core demo is reproducible twice from reset;
- Tests (unit + integration) passing, `npm run typecheck && npm run test && npm run build` outputs recorded;
- A2A and MCP explicitly marked verified or deferred;
- Detailed PR with files changed, API sample outputs, security notes, known gaps and exact commands;
- No blockers hidden or simulated successes presented as real integration.

Keep working through the objectives, prioritizing P0 end-to-end reliability over polished abstractions. Build the smallest correct implementation first. You are responsible for **actual execution**, not merely architecture prose.
