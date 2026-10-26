# 04 — Data model and event provenance

See `supabase/migrations/0001_initial.sql` for exact types, FKs and indexes.

## Tables
- `customers`: first-party consented profile/preferences/budget and tenant membership.
- `products`: business-owned catalog (pricing comes from here).
- `inventory`: available units by location.
- `campaigns`: targeting and mock launch metadata.
- `recommendation_sets`: personalized, reproducible ranked output.
- `orders`: simulated purchases, idempotency key and outcome receipt.
- `agent_runs`: stable workflow IDs, initiator, state and outcome.
- `agent_events`: append-only step-level telemetry; redacted payloads.
- `human_cases`: queued exceptions with reason and stage.
- `human_interventions`: operator actions and evidence, not raw private notes by default.
- `playbooks`: proposed -> approved/rejected state, scope and safe policy preconditions.
- `agent_messages`: personal-agent requests and results, redacted.

## Key invariants
- Every query is scoped by `org_id`.
- Prices are from `products.price_cents` at order creation, and stored in order snapshot.
- Orders have unique (`org_id`, `idempotency_key`).
- A case has a `run_id`, `failure_code`, `resolution` and typed state.
- A playbook activation requires an approved reviewer, revision and explicit constraints.
- Events are immutable after insert; PII minimization is intentional.
- A simulated payment must be labeled simulated on UI and receipt.

## Example playbook

```json
{
  "code": "TRANSFER_FROM_STORE_UNDER_LIMIT",
  "status": "approved",
  "condition": { "online_stock": 0, "store_stock_gte": 1, "max_order_value_cents": 10000 },
  "action": "fulfill_from_store_simulated",
  "authority": "business-operator-approved-policy",
  "reviewedBy": "manager_demo",
  "confidence": "rule-based",
  "requiresCustomerConsent": true
}
```

The human operator does not grant unrestricted authority. The manager approves a narrow standing workflow matching documented business rules.
