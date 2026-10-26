# Ambassadors — 48-hour MVP build kit

**A self-improving customer relationship OS for human customers and personal agents.**

This repository is a **runnable Next.js starter, frozen shared contracts, demo fixtures, database migration, and a full set of implementation prompts** for two developers working in parallel. It is NOT a completed, production-ready agent platform. The UI starts in illustrative demo mode; Developer A and B build the actual behaviors in the prompts.

## Read first

1. [`START_HERE.md`](START_HERE.md) — order of operations and copy/paste prompts.
2. [`AGENTS.md`](AGENTS.md) — non-negotiable repository rules.
3. [`docs/02_ARCHITECTURE.md`](docs/02_ARCHITECTURE.md) — platform boundaries and workflow.
4. [`docs/03_API_CONTRACTS.md`](docs/03_API_CONTRACTS.md) — frozen wire contracts.
5. [`prompts/01_DEV_A_MASTER.md`](prompts/01_DEV_A_MASTER.md) and [`prompts/02_DEV_B_MASTER.md`](prompts/02_DEV_B_MASTER.md).

## Quick start

```bash
npm install
cp .env.example .env.local
npm run dev
# open http://localhost:3000
```

The UI loads **seeded example data** without Supabase credentials. The landing-page design from the prior iteration is preserved at `http://localhost:3000/landing.html`. API mutation endpoints are **not implemented by the starter** and must not claim successful execution until Developer A implements them. Connect Supabase for database-backed flows; see `docs/09_LOCAL_SETUP.md`.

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
5. A similar task now executes autonomously under a **pre-authorized business policy**.
6. A personal-agent simulator demonstrates A2A (a real compliant A2A endpoint is a phase-2 acceptance criterion).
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
