# Architecture

```
frontend/ (Next.js, static export)  ──HTTP──▶  backend/ (FastAPI)  ──▶  SQLite / PostgreSQL
                                                   │
                                     verticals/*.yaml (loaded + validated at start)
```

In production the FastAPI app serves the exported UI from `frontend/out`, so the demo is one process on one port.

## Backend modules (`backend/app`)

| Module | Responsibility |
| --- | --- |
| `verticals.py` | Pydantic models for a vertical YAML and cross-validation (events → workflows, steps → tools, scenarios → fixtures). |
| `models.py` | SQLAlchemy entities: organizations, demo users, customers, entities, agents, conversations, messages, memories, events, cases, task steps, tool executions, approvals, human interventions, procedural suggestions, external records, audit events, demo clock. |
| `seed.py` | Deterministic seed/reset from the YAML fixtures, including 30 days of seeded historical cases for the dashboard (fixed RNG seed). |
| `events.py` | Proactive event intake: consent, quiet hours (simulated clock), daily cap, de-duplication of active cases, then starts the configured workflow. |
| `engine.py` | Durable workflow engine. A case is a row with ordered `TaskStep`s; each step type (tool, customer_message, approval, human_escalation, wait_external, memory_update, schedule_event, complete) persists its input/output/status, so a case can pause on a customer, approval, human or external system and resume after a restart. A background runner paces `running` cases. |
| `tools.py` | Generic simulated tool handlers (`mock.availability`, `mock.book`, `mock.records`, …) configured per vertical. Tools mutate persistent state (appointments, external records, memories) and can simulate transient failures to show retries. Policy `requires_approval` is enforced in the engine, not the tool. |
| `agent.py` | Handles a customer message: active workflow reply → safety policies → pending approval → waiting-for-human acknowledgement → configured intents and memory recall → optional LLM phrasing → deterministic fallback. Each reply stores a short reasoning summary (policy/intent, memories used, memories stored). |
| `memory.py` | Customer-scoped memory store with deterministic hashed embeddings for semantic retrieval (no external model). |
| `metrics.py` | Dashboard metrics and ROI computed from cases, messages, tool executions and interventions, with assumptions from the vertical config. |
| `auth.py` | Bearer-token demo users (admin, operator, customer) with organization/customer scoping. |
| `llm.py` | Optional OpenAI/Anthropic client; any failure falls back to deterministic text. |
| `clock.py` | Simulated demo clock (starts 10:00, adjustable) used for quiet hours and dates. |

## Key decisions

- **Configuration over code.** Nothing in `app/` mentions pets, homes or claims; verticals differ only by YAML. Template strings (`{entity.name}`, `{ctx.book.appointment.label}`) resolve against the case namespace.
- **Deterministic first.** Workflow control, approvals and safety never depend on an LLM, so a demo is repeatable and a reset restores the exact starting state.
- **Durable cases.** All workflow state is in the database; the UI polls `/api/customers/{id}/snapshot`, so a refresh or a second browser shows the same state.
- **Human-in-the-loop by construction.** Escalation is a step type; resolving an intervention resumes the same case and can record a reusable learning, which is only a suggestion until an admin approves it.
- **Schema creation.** Tables are created with `metadata.create_all` at start and recreated on reset; a production system would use migrations.
