# 05 — Security, trust, compliance (demo scope)

This is a **fictional, local demo**, not a production secure commerce system.

### Non-negotiable gates
1. **Explicit customer consent:** simulated purchase requests require a scoped, server-validated approval token, not mere agent text.
2. **Server-owned prices and inventory:** never trust browser or personal agent's product prices, policy, identity, stock, or discounts.
3. **Scoped delegation:** external agents need recognized identity and customer-authorized scope, duration, and spend limit. Demo may reject all actual purchases from A2A without a separate customer approval.
4. **Human privilege:** only allowlisted operator can resolve cases, only manager can approve playbooks. In production derive identity from authenticated sessions, not request body.
5. **Playbook safety:** LLM can recommend a playbook but activation requires review; eval negative cases before enabling; no bypass of mandatory approvals.
6. **Tool least privilege:** MCP exposes only needed capabilities; logs action receipts and errors. No raw SQL, secrets, or admin actions.
7. **PII and training:** do not pass customer private data to unapproved third parties or imply unrestricted model training. Generalize permitted traces and keep organizations isolated.
8. **No actual payments:** seed fake customer data; no real card numbers, personal addresses, or email sends.

### Local deployment caution
A fixed demo operator identity is acceptable only for local preview with mock data. Do not deploy public endpoints that can perform any real external action without real authentication and rate limiting.

### Threat tests
- Spoofed `agentId`, price manipulation, replayed idempotency key.
- Agent tries to exceed budget or purchase without consent.
- Human submits a broad automation policy or approves own proposal (should reject).
- Wrong tenant accesses customer record.
- LLM-generated instruction attempts to override standing business policy.
- Log output accidentally includes authorization token or sensitive preference notes.
