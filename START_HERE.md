# START HERE — two developers, 48 hours

## Step 0: one person is the integrator

Create a GitHub repo, commit this kit as `main`, and freeze `src/contracts/index.ts` and `docs/03_API_CONTRACTS.md` before parallel work starts. **One lead owns package/config changes and contract negotiations.**

```bash
git init && git add . && git commit -m "chore: initialize Ambassadors demo kit"
git branch feat/agent-backend
git branch feat/customer-ui
```

Do **not** use the same working tree simultaneously. Dev A and Dev B each clone separately or use separate git worktrees; each checks out their own feature branch.

## Step 1: hand out these two prompts verbatim

- Dev A: `prompts/01_DEV_A_MASTER.md` (backend + intelligence + protocols).
- Dev B: `prompts/02_DEV_B_MASTER.md` (frontend + customer/operator/observability).

Read `AGENTS.md`, product scope, contracts, and acceptance criteria first. Use optional day-by-day prompts to break tasks down, not instead of master prompts.

## Day 1 milestones (end of day)

**A:** customers/catalog/preview API reads, deterministic recommendations, stateful simulated purchase actions, persisted runs/events, migration. Tests for inventory and authorization.

**B:** polished demo dashboard, distinct personalized customer views, product cards, customer approval action, agent-lab UI. Integrate read endpoints; mock only what A has not shipped.

## Day 2 milestones (half-day checkpoints)

**A AM:** human case queue, operator resolution, playbook proposal and manager approval, deterministic retry, metrics query.

**B AM:** human operator console, workflow history, execution trace, event-driven metrics dashboard.

**A PM:** true protocol-based MCP or A2A (prioritize a minimal real A2A path), integration tests, secure mock-principal handling.

**B PM:** hook A2A demo and playbook retry, visual polish, mobile QA, demo rehearsal.

## Step 2: merge order

1. Freeze shared contracts and provide sample responses.
2. Merge A's stable read-only API and mutation endpoints.
3. Merge B's UI after fixture/client changes are reconciled.
4. Run full demo from seed reset twice without hand edits.

Use `prompts/07_INTEGRATION_REVIEW.md` to review integration. Open blocked items in `docs/12_BLOCKERS.md` if needed.

## Priority if behind

P0: personalized outbound -> approved mock purchase -> human case -> resolution capture -> approved playbook -> retry -> event-derived metrics.

P1: A2A *protocol-compliant* server plus simulated personal-agent client; small MCP server for 2-3 business tools.

P2: animations, campaign scheduling, visual workflow editor, live outbound channels, multi-brand admin.

**Never pretend A2A or MCP is present if it is just ordinary REST.**
