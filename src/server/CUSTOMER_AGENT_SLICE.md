# Customer-agent backend: first bounded local slice

This milestone extends the merged commerce backend. It does not complete the
broader long-horizon agent, A2UI, A2A, or MCP design. This first slice is
implemented and locally tested. No new hosted migration, grant or credential
was applied or created for it; none of its new behavior is hosted-verified.
This document records that first milestone. Subsequent local A2A checkpoint
execution and recovery are described in [CHECKPOINTS.md](protocols/a2a/CHECKPOINTS.md).

## Existing feature map

- PostgreSQL owns consent, prices, stock, orders, receipts, events, cases,
  operator work, and independently approved playbooks.
- Hosted Supabase Auth resolves fixed server-owned customer/staff bindings;
  external transports resolve expiring customer delegations on each request.
- Official A2A 1.0 serves the bounded recommendation skill; official MCP
  revision 2026-07-28 exposes three governed commerce tools.
- The earlier hosted evidence is historical evidence for that merged baseline,
  not evidence for any new feature below.

## Design coverage and acceptance checklist

| Requested area | Baseline | First-slice acceptance | Broader work remaining |
| --- | --- | --- | --- |
| Unique personal agent | Shared transport actor label, customer-scoped grants | Locally tested: stable UUID per initialized customer with a unique tenant/customer binding; concurrent bootstrap creates one identity; identity grants no purchase authority | External identity federation, managed agent lifecycle and transport-wide identity attribution |
| Customer brain | Consented seeded profile | Locally tested: separate recommendation-memory consent, confirmed style/color preferences, persisted content-free provenance receipts, correction, expiry/revocation scrubbing and tenant isolation | Inferred memories, broader sources, retrieval/retention UX and model-based extraction |
| Long-horizon planning | Short commerce workflows and durable event traces | Locally tested: deterministic persisted checkpoints, advance/cancel CAS, receipt replay, actual process restart/reconnect, consent-change invalidation | Autonomous scheduler, leases, durable workers, external tools and multi-stage commerce orchestration |
| A2UI | A2UI-like product cards; no formal renderer | Locally tested producer and HTTP execution for v0.9.1 createSurface/updateComponents, restricted to Text/Column/Button; later PR #24 adds 17 pinned official-schema tests | Person B owns renderer/pages/client. Renderer interoperability and negotiated A2A extension remain pending; this is not full A2UI compliance |
| A2A | Official skill; in-memory task history | First slice: official SDK plus PostgreSQL terminal snapshots, scoped get/list and data minimization | Subsequent local checkpoint/recovery implementation is tracked in CHECKPOINTS.md; live event-bus continuity and autonomous scheduling remain absent |
| MCP | Identity-bound catalog, inventory and simulated-order tools | Locally tested official SDK fixed-URI profile resource with fresh profile consent and customer checks; canonical purchase guards retained | PR #21 records the reviewed task/memory exposure proposal and legacy-grant denial tests; separate approval is still required before registration. MCP Tasks is not implemented |
| Credential receipts | Raw issue token retained under the old private receipt/replay contract | Locally fixed and tested: one-time delivery, non-secret replay metadata, recursive legacy scrubbing and receipt guard; initial tokens remain usable, orders still replay | Hosted rollout/verification blocked by this milestone's no-hosted-write scope; no encrypted replay or new key |
| Harness | 135-test baseline and historical hosted demo/protocol passes | 181 tests in 29 files, seven isolated PostgreSQL DBs, no skips; local HTTP prepare/restart/resume cycles passed, including canceled-task receipt scrubbing | Hosted verification of this slice, renderer end-to-end checks, autonomous evaluations and production load/recovery tests |

## Authority and data boundaries

Memory retention consent is separate from profile access, external delegation,
and one-use purchase consent. Only customer-confirmed style/color preferences
are in this slice. Memory never increases a budget, grants a role, approves a
playbook, or authorizes a purchase. A prepared proposal requires fresh purchase
approval through the existing canonical commerce service.

Every new first-party route derives its customer from the verified session.
A2UI action context is a versioned reference, not authority. Execution checks
ownership; the canonical task mutation checks idempotency before version/state
CAS. A same-key task replay can return its stored non-secret outcome, while a
new key against an old version conflicts. Revoked/expired memory is scrubbed
from memory rows and receipt copies; replay of a scrubbed memory write returns
CONSENT_REQUIRED. Derived task proposals are invalidated and their receipt
copies are reset to the queued state, so replay cannot restore revoked content.
Canceled tasks retain their state and version; their older proposal receipts
are rewritten to the current empty canceled outcome. New memory consent expires
and scrubs prior active consent values instead of hiding them. The authenticated
owner can revoke an existing memory consent after withdrawing profile consent;
brain reads, new memory and task execution remain denied.

No raw credential may be retained in receipts, logs, events, customer memory,
task checkpoints or persisted protocol snapshots. Initial credential delivery
is still legitimate; repeated issuance returns the documented non-secret
`CREDENTIAL_ALREADY_ISSUED` conflict.

## Protocol references

- [A2UI v0.9.1 protocol](https://github.com/a2ui-project/a2ui/blob/main/specification/v0_9_1/docs/a2ui_protocol.md)
- [A2UI A2A extension](https://github.com/a2ui-project/a2ui/blob/main/specification/v0_9_1/docs/a2ui_extension_specification.md)
- [A2A 1.0 specification](https://a2a-protocol.org/v1.0.0/specification/)
- [MCP 2026-07-28 resources](https://modelcontextprotocol.io/specification/2026-07-28/server/resources)

## Next acceptance milestone

Connect the existing persisted checkpoint jobs to a durable A2A execution loop
with cancel/resume/retry semantics and Person B's A2UI renderer; validate the
published schemas and negotiated extension using an actual renderer/client.
Expose only the separately reviewed task/memory capabilities through MCP.
Hosted migration and verification require a separate approved rollout.

## Local verification and persistence evidence

`npm run typecheck`, the full `npm run test` with all seven database variables,
and the isolated default `npm run build` passed. These are SQL/local-identity
fixtures, not new Supabase Auth provider verification. The local HTTP harness
used production Next.js on port 3014 and real PostgREST/PostgreSQL; it generated
no new credential, sent no external agent message and made no purchase.

Run the harness against an isolated local stack:

```sh
AMBASSADORS_DEMO_URL=http://127.0.0.1:3014 \
AMBASSADORS_CUSTOMER_AGENT_STATE_FILE=/absolute/private/task-state.json \
node scripts/verify-customer-agent.mjs --phase prepare
# Restart the API process without resetting PostgreSQL.
AMBASSADORS_DEMO_URL=http://127.0.0.1:3014 \
AMBASSADORS_CUSTOMER_AGENT_STATE_FILE=/absolute/private/task-state.json \
node scripts/verify-customer-agent.mjs --phase resume
```

The state file is mode 600, outside the repository, and contains non-secret IDs
and checkpoint metadata only. Prepare refuses an existing file. The verifier
rejects hosted/non-loopback URLs and guards every mutation path before fetch.

Final local cycle at source commit `2c9c607` retained the same Maya agent
`d5b5480f-d007-4450-9143-697c7dca2a1e` across a real process restart. Task
`69246121-2a59-4f70-9793-f9f604f04992` resumed from running/version 1, prepared
10 approval-required proposals, then was canceled at version 3 before memory
revocation. Replaying its older advance after revocation returned the empty
canceled outcome. Its persisted final receipt is
`56ff544e-3d26-4992-b7c4-a6bd3e6a9004`. Prepare and resume passed 79 and 90
assertions respectively.

The original and corrected preference confirmation receipts remain as
`98722e64-5815-4bad-be22-eeef0db6c88f` and
`ca680f70-1775-470a-96b0-867d0280d09d`, containing provenance metadata only.
The final independent SQL snapshot found zero retained preference-value rows,
zero memory receipt values, zero credential fields in mutation receipts, zero
retained proposals on the canceled task or its advance receipts, and zero orders.

The consent regression suite also verifies cancel-before-expiry replay,
replacement consent with a fresh correction, and owner revocation after profile
withdrawal with stored task/receipt scrubbing. Cross-customer revocation returns
not found without changing the other customer's values.

## Credential-boundary review findings

The independent pre-patch review confirmed that delegation `token` and purchase
`authorizationToken` flowed from their initial SQL response into the generic
mutation receipt and could be replayed after expiry/revocation. The exposure
was in service-role-only storage/backups; it was not a browser-role or tenant
authorization bypass. The former frozen contract explicitly allowed that
retention, so ADR #18 changed the replay behavior before the local fix.

The fresh candidate reviewer found one conditional migration regression:
root-only legacy cleanup was followed by a recursive guard, so an existing
nested credential field could prevent migration and leave the old behavior.
A rollback-only fixture confirmed this; recursive object/array cleanup across
legacy actions now precedes the guard and preserves unrelated metadata. No
current-flow replay bypass was found by that review. Local regression tests
also verify initial credential usability and unchanged ordinary order replay.
The hosted instance has not received this remediation in this milestone.
