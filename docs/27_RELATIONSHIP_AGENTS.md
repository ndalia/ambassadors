# Persistent relationship agents and the shared brain

C48–C51 now implement the local observer, bounded planner, reviewed knowledge
and one governed recovery action. The architecture and staged design below
retain their original context; see [the current build ledger](28_AGENT_BUILD_LEDGER.md)
and [execution runbook](32_GOVERNED_RECOVERY.md) for final local evidence. Hosted
compatibility and real longitudinal customer outcomes remain separate gates.


## Product objective

Each customer has an ambassador that maintains the relationship over time. It
observes purchases and service issues, remembers reliable context, proposes an
appropriate care action, waits for evidence or approval, and checks the result.
Customer relationships are the first persistent objective; product launches can
later use the same runtime.

## What a brain means here

The brain is a permissioned, source-grounded view of business records, memories
and decisions. It is assembled for the task rather than copying the entire CRM
into every model request.

| Memory | Contents | Authority |
| --- | --- | --- |
| Customer facts | Stated preferences, budget, permissions, benefits | Canonical profile and customer-confirmed updates |
| Relationship episodes | Purchases, delays, conversations, feedback, resolutions | Source records, timestamps and receipts |
| Business facts | Catalog, inventory, launch windows, recovery rules | Current canonical business records |
| Approved procedures | Reviewed fulfillment and recovery procedures | Versioned policy and explicit manager approval |
| Working memory | Objective, current evidence, plan, last result, next wake | Durable objective and decision journal |
| Hypotheses, later | Inferred interests or likely needs | Labeled inference with sources, confidence and expiry; never customer-confirmed fact |

Every decision must cite the facts it used. A newer source invalidates a stale
proposal. Contradictions stay visible, and permissions apply at retrieval and
execution. A conversation summary cannot grant permission or change a price.
The existing customer-private memory grants remain separate from staff-visible
relationship records.

## Long-horizon loop

1. Wake on a due time or a relevant new fact.
2. Load current objective, remaining budget and authorized context.
3. Observe changes and retrieve relevant evidence.
4. Plan a bounded next action, a wait, an escalation, or a stop.
5. Validate it against current business rules and permissions.
6. Persist the decision and its evidence before any permitted external effect.
7. Execute through the existing governed tools and save the receipt.
8. Evaluate the outcome, revise the plan, and save the next wake or stop reason.

Each wake does a finite amount of work. Waiting is persisted so an idle customer
does not consume continuous model calls. One customer objective cannot acquire
another customer's context. Deadline, cycle, token, spend and contact limits
belong to the runtime, not to model instructions. Existing uncertain-send
receipts continue to block blind retries.

## Build sequence and evidence

### 1. Persistent care observer — current implementation milestone

Add a staff-started customer relationship objective with a fixed bounded horizon,
a durable evaluation budget and a next wake. Assemble source-grounded customer
and business context from existing canonical purchases and fulfillment/recovery
issues. Propose care work for review, with a clear reason and exact evidence.
Repeated observations must not create repeated proposals. Save wait, pause,
stop, deadline and exhausted-budget outcomes. No model, message, discount or
purchase authority is introduced by this milestone.

Expose the objective and brain evidence on the existing customer detail page.
Use an explicitly enabled local worker for due evaluations, with abortable
shutdown. A staff check can evaluate early through the same service. Review and
dismissal record disposition only; the existing operational flows retain their
separate approvals and execution.

Verification: act/wait/stop decision cases, source freshness, duplicate keys,
concurrent evaluations, changed consent, restart with a persisted wake, and two
rehearsals in newly created disposable databases. The retained skincare workspace
must not be reset or used as a test fixture.

### 2. Bounded model planner — implemented in C49

C49 implements bounded source selection; see `docs/29_MODEL_PLANNING.md` for
provider/persistence proof and practical limits. The continuing target is to
allow the model to select among typed care capabilities and produce a short
revisable plan using retrieved evidence. Store structured decisions and tool
results, not private chain of thought. Apply per-wake turns, token/cost limits,
allowed-tool policy and a deterministic verifier. Start with proposed actions;
activate narrowly scoped execution only after evaluation. Provider operation
needs its own configured, bounded test, separate from the earlier Telegram run.

### 3. Richer memory and business knowledge

Add correction/supersession and expiry for sourced episodes and inferred
preferences. Index approved documents for retrieval with source versions and
policy effective dates. Evaluate contradiction handling, irrelevant-memory
exclusion, privacy boundaries and grounding. Add semantic retrieval when the
volume and evaluation cases justify it; canonical prices and permissions always
come from authoritative tools.

### 4. Outcome-driven execution

Connect reviewed care proposals to existing messaging/recovery tools through a
persisted handoff. Track customer responses and delivery/order outcomes, then
replan or stop. Add contact-frequency limits and customer quiet hours before
automatic proactive messaging. Customer purchase consent stays separate.

### 5. Hosted operation and continuous evaluation

Replace local personas/configuration with real tenant-scoped identity and
revocable authority. Deploy a supervised worker with durable wakeups, metrics,
alerts, and tested crash recovery. Run longitudinal synthetic scenarios covering
multiple days, opt-outs, contradictory updates, rejected plans and provider
uncertainty. Measure decision quality and permitted completion before claiming
retention lift.

## Completion standard

A working observer is a foundation for long-horizon agents. The full product
requires the later planning, retrieval, governed execution and hosted evidence
above. Each increment must state which parts actually ran, preserve canonical
outcomes, and merge only after relevant tests, typecheck and production build.

The model/tool iteration described by the [OpenAI runner
documentation](https://openai.github.io/openai-agents-js/guides/running-agents/)
can be bounded per wake. Scheduling and durable business decisions remain
application responsibilities. Database access follows explicit grants and
[Postgres row-level security](https://supabase.com/docs/guides/database/postgres/row-level-security).

## Local operation and evaluation

Set `AMBASSADORS_RELATIONSHIP_AGENT_ENABLED=true` when starting the existing
local launcher. It installs the additive private observer tables, preserves
existing commerce state, creates a separate worker credential in memory, and
starts the observer worker after the app is ready. Messaging worker flags are
independent. Open a customer detail page and explicitly start an objective.
The panel shows the saved next wake and last observed worker check.

The standalone `npm run worker:relationships` command requires an explicitly
configured loopback app origin, local auth mode, enable flag, and private
`AMBASSADORS_RELATIONSHIP_AGENT_WORKER_TOKEN` of at least 32 characters. It never
loads an environment file or discovers a credential. The local launcher
provides that environment automatically. Stop the launcher to stop its worker.

Run the canonical isolated evaluation with Node 24 and local PostgreSQL on PATH:

```sh
PATH=/opt/homebrew/opt/postgresql@17/bin:/opt/homebrew/opt/node@24/bin:$PATH \
node scripts/verify-relationship-agent.mjs \
  --confirm-disposable-db ambassadors_relationship_agent_test
```

The verifier refuses an existing database and creates/removes only its own fixed
loopback test database. It runs two fresh trials through the real SQL policy and
separate worker processes. Its HTTP-to-SQL adapter isolates scheduler/persistence
behavior; it is not evidence of Next.js route authentication. Unit route tests
and the actual local app check supply separate evidence. Fixture clock changes
are confined to disposable order ages and objective deadlines/due times/budgets.
The observer's zero model/provider side effects are checked against saved
commerce/task/job fingerprints. Evidence is written under ignored
`output/relationship-agent/`.

## Verification record — November 1, 2026

The first care-observer increment is implemented. The final Node 24 suite passed
**2,236 tests**, with 110 environment-dependent skips. Typecheck and the isolated
production build passed. The new mounted panel has eighteen focused tests; the
worker has seventeen actual subprocess tests. Two fresh disposable PostgreSQL
trials passed **26 policy/lifecycle cases each**, including exact replay, source
grounding, unchanged evidence, review/disposition, source supersession, fixed
budget, withdrawn consent, context truncation, concurrent wake claims, actual
worker-process restart and a lost HTTP response after SQL commit.

Testing caught the DST difference between calendar days and a fixed 720-hour
horizon, stale clocks after database lock waits, an exhausted-budget boundary,
and the real Next.js adapter representing an empty POST as a stream. These were
fixed and regression-tested. Empty request streams are accepted only when they
contain zero bytes; nonempty payloads and missing worker credentials are denied.
Worker errors expose finite deduplicated status codes without credentials, URLs
or customer payloads.

The production app at `http://127.0.0.1:3016` was upgraded without reset. A missing-
credential worker POST returned 403. The actual launcher-owned worker reached
the authenticated Next.js endpoint and saved its last check. Through the real
customer UI, Operator started Maya's objective; the background worker evaluated
it without an explicit check, correctly waited on recent purchases with no open
issue, and saved a next wake fifteen minutes later. A subsequent real app and
worker restart retained the exact objective, evaluation count and future wake;
the new process saved a later worker check.

Fingerprints of orders, action receipts, fulfillment cases, recovery cases,
recovery offers and playbooks matched the pre-upgrade baseline. The five total
orders/receipts remain the three recorded actions and two historical orders.
The backup video is preserved. All model, Telegram, other messaging workers and
integration-ingress effects are disabled; the relationship observer alone is
enabled and performs no external actions.

Browser checks covered the new panel and expanded evidence at widths 375, 768
and 1440 pixels with no horizontal document overflow. The viewport was restored.
Proof and the active checkpoint are retained under `output/relationship-agent/`,
including `verification.json`, `production-activation.json`,
`retained-workspace-before.json`, `retained-workspace-after.json`,
`layout-checks.json` and `running-objective.jpg`. These generated artifacts are
local and ignored by git.

### Practical limits of this increment

The local observer uses due-time polling; new source changes are considered on
the next check rather than pushed through an event scheduler. The thirty-day
behavior was tested using controlled disposable source ages and deadlines; a
thirty-day wall-clock production run has not occurred. Canonical supported
issues are fulfillment and shipment-recovery cases. Imported merchant delays
conservatively block a check-in and require the existing merchant issue view;
they are not invented recovery cases. Bounded source overflow blocks proposals.

The brain currently assembles staff-visible canonical facts and approved
procedures. Customer-private memories, semantic document retrieval, inferred
preferences, model-driven multi-step planning, autonomous contact, and hosted
operation remain later increments in the sequence above. The observer runs while
the local launcher is running; it is not a deployed always-on service.
