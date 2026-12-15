# Ambassadors — enterprise sales demo

Ambassadors gives every customer of an enterprise a persistent AI agent that remembers them, reaches out
proactively, coordinates multi-step work across (simulated) systems, asks for approval before anything
consequential, and hands off to staff whenever judgment is required.

This repository is a working, browser-based demo of that product. It runs fully offline: no LLM key,
no network calls, deterministic and resettable before every meeting.

![Live demo](docs/live-demo.png)

## Run it

```bash
make setup        # Python venv + npm install
make start        # builds the UI and serves everything on http://localhost:8000
```

Or with Docker (PostgreSQL + app): `docker compose up --build` → http://localhost:8000

For development with hot reload run `make backend` and `make frontend` in two terminals and open
http://localhost:3000 (the Next.js dev server proxies `/api` to the backend on :8000).

Tests: `make test` (pytest API/workflow tests, branding unit tests + TypeScript typecheck; Node.js 22.18+).

## Live prospect branding (prototype)

Type a company in **Make it their demo** to instantly rebrand the selected vertical. Pick a colour,
or expand **Logo & agent** for an HTTPS logo URL and optional agent name. The generated agent keeps
the chosen vertical's role, personality and safety rules. **Restore original** removes all overrides
without reloading or resetting a running scenario. The profile follows vertical/tab changes and survives
a refresh in this browser tab only; it never changes the YAML, API data, tokens or another viewer's brand.
Messages, workflow/record text, the operator queue and outcomes activity are branded at render time;
raw audit data and backend prompts remain original. Logos load directly in the browser (no server fetch)
and fall back to initials if unavailable. This is a presentation prototype, not enterprise provisioning.

Branding unit tests (Node.js 22.18+): `cd frontend && npm test`.

## What you can show

| Surface | What it demonstrates |
| --- | --- |
| **Live demo** | Customer phone + scripted scenarios + proactive event triggers + agent inspector (workflow timeline, memory, reasoning summaries, records & audit) |
| **Operator queue** | Escalations with gathered context, resolution options, notes, and reusable learnings that go to admin review |
| **Enterprise outcomes** | Completion/response/escalation rates, bookings, hours saved and ROI — all derived from stored cases, messages and events |
| **Configuration** | The YAML that defines a vertical: entity schema, memory categories, tools, workflows, safety policies |

Four verticals ship: **Veterinary** (Willow Veterinary Clinic — post-visit follow-up, specialist referral, vaccination reminder),
**Homeownership** (Keystone Home Services), **Senior care** (Harbor Senior Living) and **Insurance** (Meridian Mutual).
See [docs/DEMO_WALKTHROUGH.md](docs/DEMO_WALKTHROUGH.md) for the talk track.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | `sqlite:///backend/data/ambassadors.db` | Any SQLAlchemy URL; PostgreSQL via `postgresql+psycopg://…` |
| `LLM_PROVIDER` | `deterministic` | `openai` or `anthropic` to phrase replies to free-form messages; workflows, approvals and safety stay deterministic |
| `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` | — | Only read when the matching provider is selected |
| `STEP_INTERVAL_SECONDS` | `1.1` | Pacing between workflow steps so the audience can follow along |

## Safety model (demo)

- Clinical, medication, coverage and safety questions are routed to humans; the agent never diagnoses or changes treatment.
- Bookings, record sharing and other consequential tool calls require an explicit customer approval recorded on the case.
- Every API call is scoped to the caller's organization and (for customers) their own record; anything else is a 404.
- Integrations are mocks that label themselves as simulated; the agent only confirms what a tool result returned.
- Proactive outreach honours consent, quiet hours, a daily cap and de-duplication of active cases.

More: [Architecture](docs/ARCHITECTURE.md) · [Adding a vertical](docs/ADDING_A_VERTICAL.md) · [Demo walkthrough](docs/DEMO_WALKTHROUGH.md)
