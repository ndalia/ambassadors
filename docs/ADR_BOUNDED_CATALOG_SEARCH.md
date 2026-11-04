# Bound the external-agent catalog search read

Integrator-approved 2026-11-04. Replace the internal full-catalog fetch in the
existing MCP `catalog_search` tool with a tenant-scoped, service-only database
read. Preserve its output fields and literal case-insensitive substring matching
across name, category, color and individual tags. Search punctuation, including
`%` and `_`, is literal input. Preserve exact match counts, offset pagination,
limits of 1–30 and offsets of 0–10,000; sort by name then unique product ID.

Return only the requested page and map the same whitelisted Product projection.
Retain the existing governed read telemetry. No purchase, inventory mutation,
customer authorization or public wire contract changes. Existing unpaged
Product[] catalog endpoints remain unchanged until an additive paging contract
is approved. This slice does not bound recommendation candidate generation or
establish capacity for a large production catalog.

Require deterministic disposable database checks for >1,000 products, tied
names, exact counts, literal wildcard characters, foreign tenants and ACLs,
plus the existing MCP tests. No hosted migration is implied by local tests.
