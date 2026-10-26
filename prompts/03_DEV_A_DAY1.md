# COPY/PASTE — Developer A Day 1 execution sprint

Continue under all constraints in `prompts/01_DEV_A_MASTER.md` and `AGENTS.md`; stay strictly within A-owned paths.

Goal by end of Day 1: persisted mocked commerce and personalization, not just stubs. Implement the Supabase repository, deterministic 10-item recommendation ranking, campaign launch events, mock orders and safe inventory check. Return typed DTOs from frozen contracts. Intentionally create `STORE_FULFILLMENT_RULE_MISSING` for Maya's online-unavailable denim so a real human case is created with run ID and failed tool trace. Make reads and writes reload-safe; implement consent, idempotency, server price, atomic stock decrements and org scoping. Keep fixture-only read mode without pretending to persist mutations. Create tests and communicate exact working endpoints to B.

Before stopping: run typecheck + unit tests, show sample `/customers`, `/catalog`, campaign preview, order success/error JSON and DB row evidence, plus list blockers and next steps. Do not edit frontend or shared contracts.
