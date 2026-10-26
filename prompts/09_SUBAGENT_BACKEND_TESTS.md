# OPTIONAL COPY/PASTE — Dev A testing subagent

Read `AGENTS.md`, `docs/03_API_CONTRACTS.md`, `docs/05_SECURITY.md`, `docs/07_TEST_PLAN.md`. You may ONLY add/edit tests under `tests/server/**`. Do not modify production code or shared contracts.

Write tests for: deterministic ranking; org scoping; caller spoofing customer/agent identity; budget/consent; server price; idempotency; concurrency-safe inventory; typed failure event -> case; operator role; approval bypass; approved rule scope; actual receipts; dashboard event aggregation; official A2A SDK interoperability if implemented. Use test doubles where needed; mark tests that require Supabase. Report each uncovered issue with reproduction and impacted production path to Dev A. Never claim a test passed without executing it.
