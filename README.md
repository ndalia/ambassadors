# Ambassadors

**A self-improving customer relationship OS for human customers and personal agents.**

The invited MVP is hosted at **[ambassadors-mvp.vercel.app](https://ambassadors-mvp.vercel.app)**. It includes customer-owned storefronts, a staff relationship workspace, persisted simulated commerce, operator resolution, separately approved procedure reuse, and independently scheduled relationship care. Sign in with an account invited by the workspace owner; there is no public registration.

The hosted workspace uses fictional Dew Edit customers and products. Purchases do not charge a payment method. Outbound messaging, live merchant imports, external-agent execution and model generation remain disabled in this release. See [the hosted release runbook](docs/33_HOSTED_MVP.md) for verification, account handoff and operating boundaries. Local scenarios also include separately governed A2A/MCP capabilities; their presence in this repository does not enable them on the hosted MVP.

## Dew Edit MVP workspace

The isolated skincare demo uses 12 fictional customers, eight original products,
server-enforced VIP early access, simulated purchases, human-reviewed fulfillment
reuse, and shipment recovery. It preserves the original apparel database.

```sh
PATH=/opt/homebrew/opt/node@24/bin:$PATH npm run demo -- --scenario=skincare
# Open http://127.0.0.1:3016/growth
```

See [the skincare runbook](docs/24_SKINCARE_DEMO.md) for presentation setup,
repeatable HTTP/database verification, authenticated Zapier-shaped updates, and
exact verification boundaries. The hosted invited release is documented
separately in [the hosted runbook](docs/33_HOSTED_MVP.md); real payments remain
outside both releases.

## Persistent relationship care

Customer detail pages include a saved relationship objective, sourced customer
and business evidence, care suggestions, and explicit wait/pause/stop states.
The default observer makes no model calls or external sends; optional bounded
model planning is available separately. Both planning modes propose care work;
a separate Manager grant can permit one internal recovery draft. Enable the
independent local scheduler when starting the app:

```sh
AMBASSADORS_RELATIONSHIP_AGENT_ENABLED=true \
PATH=/opt/homebrew/opt/node@24/bin:$PATH npm run demo -- --scenario=skincare
# Open a customer and choose Start watching.
```

This does not reset existing activity. The launcher creates the private worker
credential and starts the relationship worker independently of messaging workers.
Objectives have a thirty-day fixed duration, fifteen-minute evaluation cadence
and 2,880-check budget. Browser polling reads status; it does not run the agent.
See [the brain and long-horizon implementation sequence](docs/27_RELATIONSHIP_AGENTS.md)
for the current scope and reproducible verification. Optional bounded model
planning is described in [the planner runbook](docs/29_MODEL_PLANNING.md);
[reviewed knowledge](docs/30_REVIEWED_KNOWLEDGE.md) describes sourced staff context;
[governed recovery](docs/32_GOVERNED_RECOVERY.md) describes one-shot internal
actions and outcome observation. [The build ledger](docs/28_AGENT_BUILD_LEDGER.md)
records local and hosted release evidence. [Hosted readiness](docs/31_HOSTED_READINESS.md)
preserves the earlier source assessment; [the hosted runbook](docs/33_HOSTED_MVP.md)
records the implemented compatibility layer and actual deployment checks.

## Read first

1. [`START_HERE.md`](START_HERE.md) — order of operations and copy/paste prompts.
2. [`AGENTS.md`](AGENTS.md) — non-negotiable repository rules.
3. [`docs/02_ARCHITECTURE.md`](docs/02_ARCHITECTURE.md) — platform boundaries and workflow.
4. [`docs/03_API_CONTRACTS.md`](docs/03_API_CONTRACTS.md) — frozen wire contracts.
5. [`prompts/01_DEV_A_MASTER.md`](prompts/01_DEV_A_MASTER.md) and [`prompts/02_DEV_B_MASTER.md`](prompts/02_DEV_B_MASTER.md).

## Quick start

```bash
# Use Node.js 24
npm ci
npm run demo
# open http://127.0.0.1:3000
```

The local demo command uses PostgreSQL on loopback port 54329 and PostgREST. On this machine, use `PATH=/opt/homebrew/opt/node@24/bin:$PATH npm run demo`. It creates only the isolated `ambassadors_demo_20261028` database, applies the managed migrations, seeds fictional data on first boot, and starts all app services. Credentials are generated in process memory; no hosted account or API key is needed. State persists between restarts.

To repeat the story, run `npm run demo -- --reset-only` and clear saved workflow links in the browser. See [`docs/09_LOCAL_SETUP.md`](docs/09_LOCAL_SETUP.md) for prerequisites and [`the product runbook`](docs/06_DEMO_RUNBOOK.md) for the separate staff, storefront and Telegram experiences. Running `npm run dev` without database configuration provides read-only fixtures; mutations return `NOT_CONFIGURED`.

## Dev commands

```bash
npm run dev        # Next.js development
npm run typecheck  # TypeScript validation
npm run test       # Test suite (expand as you build)
npm run eval:recommendations # Offline recommendation benchmark
npm run build      # Production build
```

## What the demo proves

The offline recommendation benchmark uses hand-authored fixture cases and
counterfactual budget/stock changes to check relevance and safety invariants.
It runs the production ranking and purchase-signal logic without a database or
provider calls. Its scores describe the illustrative test set, not customer
conversion or production recommendation quality. Use Node.js 24 for the native
TypeScript imports.

1. Brand triggers a campaign; distinct recommendations are generated using three customer profiles.
2. Customer uses a separate storefront and Telegram A2UI v0.9.1 product cards; purchases require explicit one-item consent.
3. Online stock / fulfillment rule forces a human-operated case.
4. Operator resolves it and captures a structured workflow; manager approves reusable playbook.
5. With fresh customer consent, a similar request can reuse the manager-approved playbook.
6. Conversations runs persisted customer-agent tasks, bounded OpenAI explanations and real Telegram sends when configured. A2A and MCP remain separate official-client protocol surfaces.
7. Staff can create customer context, inspect deterministic recommendation factors, manage workflow rules, and see completed purchases update preferences and current recommendations. Operational metrics come from saved events.

## Ownership

| | Developer A | Developer B | Lead / integrator |
|---|---|---|---|
| Primary | Server, persistence, workflow engine, MCP/A2A, learning | Pages, design, customer cards, operator console, metrics | Contracts, merge and review |
| Owns | `src/app/api/**`, `src/server/**`, `supabase/**`, `scripts/**`, `tests/server/**` | `src/app/(workspace)/**`, `src/components/**`, `src/app/globals.css`, `src/lib/api-client.ts`, `src/lib/client/**`, `tests/ui/**` | `src/contracts/**`, root configs, docs in `docs/03_*` |
| Must not change | UI / contracts | Backend / contracts | Neither developer's owned files without coordination |

## Architecture overview

```
                 Human (A2UI-style cards)     External personal agent (A2A)
                            \               /
                       Ambassadors Next.js UI / API
                             |               |
                   Customer intelligence    Agent gateway
                             \             /
                      Orchestration + policy checks
                           |          |
                      MCP tools       Human case queue
                           \         /
                      Action receipts + events
                                |
                    Learning / approved playbooks
                                |
                     Observability + growth insights
```

**Commercial actions are simulated; no real payments, customer data, or third-party authority are assumed.**

## Success / honesty criteria

- A green toast is not evidence of completion: provide a persisted order ID and tool receipt.
- Human steps are structured events, not hidden chat summaries.
- An LLM may propose a playbook but cannot activate it; approved policy and tests gate activation.
- A2A means using the protocol SDK and published Agent Card, not renaming a REST API.
- Observability figures are derived from seeded event data or marked illustrative; no fictional traction.
