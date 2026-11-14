# Adding a vertical

A vertical is one YAML file in `verticals/`. No Python changes are needed unless you want a new tool handler.

1. Copy `verticals/homeownership.yaml` (the smallest complete example) to `verticals/<id>.yaml` and set `id`, `name`, `primary_entity`.
2. **agent** — role, style and system instructions (used only when an LLM provider is enabled; also documents the guardrails).
3. **entity_schemas** — the primary record (pet, home, resident, policy…) and the fields shown in the inspector.
4. **memory_categories** and **memory_extraction** — how facts are grouped and which customer phrases are remembered automatically.
5. **tools** — each tool names a generic handler from `backend/app/tools.py` plus its `data` (slots, documents, static results), the simulated `system` label, a scope and an optional `policy: requires_approval`.
6. **workflows** — ordered steps. Step types: `tool`, `customer_message` (optionally `await_reply` + `classify`), `approval`, `human_escalation`, `wait_external`, `memory_update`, `schedule_event`, `complete`. Any step can have `when: {path: ctx.<step>.<field>, equals: <value>}`. A tool with `policy: requires_approval` must reference an approval step via `requires_approval: <step key>`.
7. **events** — proactive triggers that start a workflow (or the built-in `human_review`).
8. **escalation** — keyword policies that hand a message to staff with a fixed customer reply.
9. **intents** — deterministic replies; `memory_query: true` answers from retrieved memory.
10. **metrics** — labor rate, value per booking and agent cost assumptions for ROI.
11. **scenarios** — the scripted demos shown in the Live demo panel, with talk tracks.
12. **fixtures** — organization, branding, staff users, customers, entities, memories and seeded history volume.

Validate and seed:

```bash
cd backend && .venv/bin/python -c "from app.verticals import load_verticals; print(list(load_verticals()))"
make test
```

The loader rejects unknown tools, workflows, approval references and scenario customers with a precise error. Restart the server
(or click **Reset demo**) and the vertical appears in the selector.
