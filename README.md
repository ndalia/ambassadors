# Ambassadors — local customer workflow demo

**A self-improving customer relationship OS for human customers and personal agents.**

This repository contains an integrated Next.js demo with persisted commerce workflows, operator review, approved playbook reuse, and A2A/MCP endpoints. Hosted Supabase Auth and PostgreSQL were verified through the production Next.js API running locally at `http://127.0.0.1:3012`, using five fictional demo identities and fictional, simulated commerce. No hosted login UI or public API deployment was verified. See [`src/server/README.md`](src/server/README.md) for backend setup, verification evidence, behavior, and boundaries.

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

To repeat the story, run `npm run demo -- --reset-only` and click **Clear saved demo view** above the workspace. See [`docs/09_LOCAL_SETUP.md`](docs/09_LOCAL_SETUP.md) for prerequisites and [`the three-minute runbook`](docs/06_DEMO_RUNBOOK.md) for the role-by-role walkthrough. Running `npm run dev` without database configuration provides read-only fixtures; mutations return `NOT_CONFIGURED`.

## Dev commands

```bash
npm run dev        # Next.js development
npm run typecheck  # TypeScript validation
npm run test       # Test suite (expand as you build)
npm run build      # Production build
```

## What the demo proves

1. Brand triggers a campaign; distinct recommendations are generated using three customer profiles.
2. Customer gets an A2UI-like card experience and explicitly approves a **simulated** purchase.
3. Online stock / fulfillment rule forces a human-operated case.
4. Operator resolves it and captures a structured workflow; manager approves reusable playbook.
5. With fresh customer consent, a similar request can reuse the manager-approved playbook.
6. A2A and MCP endpoints are available for official-client verification; Agent Lab is an internal illustration and sends no protocol request.
7. Business console shows event-derived conversions, outcomes, failures, and operator effort.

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
