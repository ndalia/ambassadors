# 02 — Architecture

## Why one Next.js repo?
It minimizes coordination overhead for a two-developer, 48-hour build. Route Handlers provide the service; Postgres is the durable source of truth. The frontend calls a frozen typed JSON contract. Agent/MCP/A2A adapters are thin transport layers around the same underlying domain services.

```mermaid
flowchart TB
  H[Human customer / A2UI-style cards] --> UI[Next.js UI]
  P[Personal agent / real A2A protocol] --> G[A2A gateway]
  UI --> API[Next.js Route Handlers]
  G --> CORE[Workflow orchestrator]
  API --> CORE
  CORE --> POLICY[Policy & authorization]
  POLICY --> TOOLS[Business action registry / MCP adapter]
  TOOLS --> MOCK[Mock inventory / orders / offers]
  CORE --> CASES[Human intervention queue]
  CASES --> OPS[Operator workspace]
  OPS --> EVENTS[Structured trace + receipts]
  MOCK --> EVENTS
  EVENTS --> DB[(Supabase Postgres)]
  EVENTS --> LEARN[Playbook proposal + eval]
  LEARN --> APPROVE[Manager approval]
  APPROVE --> POLICY
  DB --> METRICS[Event-derived observability]
  METRICS --> UI
```

## Server boundaries
- `src/server/domain/`: logic for recommendations, orders, exceptions, playbook matching.
- `src/server/repositories/`: Postgres queries and demo-fixture adapters.
- `src/server/agents/`: workflow executor and structured traces; never direct UI imports.
- `src/server/policies/`: authorization, role grants, review and approval.
- `src/server/tools/`: canonical tool registry; expose via MCP adapter rather than duplicating policy logic.
- `src/server/protocols/a2a/`: official A2A SDK server and test client; Agent Card and tool discovery.
- `src/server/protocols/mcp/`: optional MCP adapter around the same action service.
- `src/app/api/`: all server HTTP adapters (owned by Dev A).
- `src/app/(workspace)/`: app pages (owned by Dev B).

## Outcome lifecycle
`requested -> planning -> action_attempted -> needs_human -> human_resolved -> playbook_proposed -> approved -> automated_retry -> completed/failed`.

A task is only `completed` when a verified action receipt exists; merely answering in language doesn't count.

## Human learning loop
1. Agent attempts an allowed tool and gets typed failure `STORE_FULFILLMENT_RULE_MISSING`.
2. Server persists failure with context and creates a human case.
3. Operator locates store stock and confirms an **existing authorized company policy** applicable below price limit.
4. Operator completes the simulated fulfillment and saves structured steps with evidence.
5. System proposes playbook `TRANSFER_FROM_STORE_UNDER_LIMIT`; manager reviews scope, signs off, tests.
6. The next matching purchase resolves automatically only within the approved policy; otherwise escalates.

## Demo state management
Use Supabase for shared, durable multi-screen state. If keys are not present, read endpoints return fixtures and writes must be visibly disabled or error with `NOT_CONFIGURED`; **never fake persisted writes**. `scripts/seed.sql` resets deterministic fixtures.

## A2A and MCP
A2A ≠ an internal JSON endpoint. Publish a real Agent Card and handle one request with the official SDK. An internal personal-agent simulator can invoke that server. MCP adapter should expose a small permitted tool set: `catalog_search`, `inventory_check`, `order_create_simulated`. Ensure policy and simulated customer consent gates remain server-side.

## Observability event schema
Every action emits `eventId`, `runId`, `actorType`, `eventType`, `toolName?`, `caseId?`, `status`, `durationMs`, `createdAt`, and redacted payload. Derived metrics must be computed from receipts/events, not hand-maintained dashboard counters.
