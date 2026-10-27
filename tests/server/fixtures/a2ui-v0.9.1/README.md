# Official schema fixtures

These files are copied without modification from the Apache-2.0 A2UI repository
at commit `dec736f237e3c00db33b9c7078c8042d175ecfff`. `source.json` records
upstream paths and SHA-256 digests; `LICENSE` retains the upstream license.

Tests use Ajv's JSON Schema 2020-12 implementation with date-time formats. The
server schema's relative `catalog.json` placeholder is registered as an alias
of the selected basic catalog, with no network resolution or schema rewriting.
The upstream catalog has descriptive non-schema keywords, so Ajv strict-keyword
linting is disabled; schema validation and format checks remain enabled.

The v0.9.1 directory currently declares v0_9 schema/catalog identifiers. The
producer follows that pinned catalog declaration. Do not silently rewrite the
wire catalog URI to match documentation examples; coordinate any renderer or
catalog change with the integrator and Developer B.

These tests establish published structural-schema validation for the restricted
Text/Column/Button producer and accepted client action envelope. Application
graph references, task ownership and action binding have separate semantic
checks. They do not establish renderer interoperability or negotiated A2UI-over-
A2A extension support.
