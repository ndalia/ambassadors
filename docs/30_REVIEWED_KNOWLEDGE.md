# Reviewed relationship knowledge

C50 adds staff-authored business guidance and customer notes with a separate
Manager review. Knowledge supports planning as context; it never grants
operational authority or overrides canonical commerce rules. Local verification is complete; exact-head release checks and merge status are
recorded in the release pull request.

## Product path

Open Intelligence & playbooks → Reviewed knowledge. Operators can select a
business or customer scope, cite canonical sources, write a note and set its
expiry. Managers review the exact saved revision. A correction remains pending
while the current reviewed revision stays active. Approval publishes the
correction; rejection retains the earlier current revision. Retraction and
expiry withdraw context without bringing an older revision back into use.

Customer detail shows the current retrieved staff context separately from any
saved model-plan snapshot. The latter records what context was supplied at that
planning turn; it does not claim proof of the model's internal reasoning.
Sources include author, review, timestamps and canonical revision references.
Customer statements, incoming messages and reviewed team notes retain distinct
trust labels. The separate customer-private agent memory store is excluded.

## Retrieval boundary

The server derives a small lexical query from the current care task, canonical
public product facts and saved routine interests. It filters scope, consent,
approval, expiry, retraction and source validity before deterministic ranking.
The provider projection includes at most three reviewed notes, two feedback
items and two incoming message episodes, within 4,096 UTF-8 bytes. No embeddings,
external retrieval service, arbitrary URL fetch or extra model call is needed.

The exact projection and source revisions participate in the planner's semantic
fingerprint. Relevant corrections can invalidate a pending plan. Draft edits,
read timestamps and unrelated notes cannot spend another turn. Existing
canonical care suggestions remain independently reviewable. C49's four-turn,
token and estimated-cost limits still apply.

## Lifecycle and recovery

Every mutation has an actor-bound idempotency key and immutable receipt.
Recovery uses the same original command, followed by fresh workspace detail.
Changed content under the same key conflicts. Revision history and current or
pending revisions are separately bounded, so a pending correction cannot become
hidden behind older history. Supporting canonical sources are checked again
when reviewed knowledge is retrieved; changed sources make the context ineligible.

See the C50 ADR in [API contracts](03_API_CONTRACTS.md),
[the build ledger](28_AGENT_BUILD_LEDGER.md), and
[hosted compatibility requirements](31_HOSTED_READINESS.md).

## Provider-free verification

With local PostgreSQL listening on port 54329, the isolated verifier refuses an
existing target, installs canonical fixtures, runs two trials and drops only the
database it created:

```sh
PATH=/opt/homebrew/opt/postgresql@17/bin:/opt/homebrew/opt/node@24/bin:$PATH \
node scripts/verify-relationship-knowledge.mjs \
  --confirm-disposable-db ambassadors_relationship_knowledge_test
```

Its process receives a sanitized environment. The real C49 processor and SDK use
a fake provider transport connected to actual disposable SQL. This establishes
payload grounding, validation, accounting and canonical source application;
it does not establish a real model's understanding of the retrieved notes.
Current C49 live-provider evidence is documented separately in the planner
runbook and must not be rerun as an ordinary regression test.

## Verification — November 1, 2026

The full Node 24 suite passed **2,377 tests**, with 113 environment-dependent
skips. Typecheck and the production build passed. Later copy-only pluralization
passed the 48 affected UI tests; release CI validates the exact final head.

Two clean disposable database trials passed **37 cases each**. They used actual
SQL, the actual planning processor and the official SDK with intercepted fake
provider transport. Each trial made six mocked counts and five mocked generations;
actual provider calls were zero. Cases cover private-memory SELECT denial and
canaries, cross-customer/tenant sources, exact receipts, corrections, rejection,
retraction, expiry, changed/unavailable sources, approved procedure sources,
head pagination, seven-item/4,096-byte limits, consent withdrawal and invalid
capabilities with known usage preserved. Separate connections establish real
publication/fence waits, expiry during a lock wait and old-snapshot denials while
preserving historical count/envelope reconciliation. Both owned databases were
dropped after success.

The real production UI saved an Operator note with the current Daily Dew Essence
catalog source, kept it inactive pending review, and recorded a separate Manager
approval. Maya's current retrieval then included that exact revision. Her
original objective/deadline and model budget were retained; no new eligible care
action existed, so no model request was made. All six retained commerce
fingerprints, five saved orders and five receipts stayed unchanged. The browser
walkthrough found and fixed the missing Operator navigation link to Intelligence.

Local evidence is under ignored `output/relationship-knowledge/`, including
`verification.json`, retained fingerprints, objective state, production proof,
layout measurements and screenshots. This local evidence does not establish
hosted operation, real customer messaging or real-model understanding of the
reviewed notes.
