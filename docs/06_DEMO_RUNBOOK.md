# 06 — Three-minute scripted walkthrough

**Prep:** `npm run dev`; reset demo state; confirm seed has online stock 0 for SKU `denim-wide-01`, store SF stock 3, customer Maya and policy initially `proposed`/inactive.

**0:00 — Hero / brand (20s).** Say: “Every customer gets a persistent relationship, and now personal agents become a new customer channel.” Open brand console, click Fall Edit campaign. Show three customers get different recommendations.

**0:20 — Proactive personalization (30s).** Open Maya: preferences and product suggestions. Show zero-prompt cards, click “Buy” on wide-leg denim, explicit “Approve simulated order.”

**0:50 — Exception (30s).** Online stock is 0; current automation can't invoke store fulfillment. Show actual persisted run, typed error and created case rather than fake success.

**1:20 — Human completion (35s).** Open operator queue; inspect trace; operator finds SF location stock, resolves simulated store fulfillment, logs exact steps, policy citation/approval requirement, and time spent.

**1:55 — Learning (30s).** System proposes narrow playbook; manager approves after reviewing conditions. Retry similar request. Agent fulfills automatically with approved rule, without human labor. Show receipts before/after.

**2:25 — A2A (20s).** Open Agent Lab; external personal agent requests an offer within a budget; server returns structured choices and a permission-gated proposed action.

**2:45 — Observability (15s).** Show event-derived cases, total requests, completed outcomes, failure root cause, operator minutes, playbooks reused. Say “We improve conversion and reliability, and learn which workflows to automate next.”

### Don't overclaim
- Customer purchases and inventory are simulated.
- Data and metrics are illustrative unless specifically generated live during the demo.
- Approved playbook reuse is workflow improvement, not weight-level model training.
- A2A is real only if the official transport interoperability test passes.

### Emergency fallback
If real A2A transport is incomplete, label the agent-lab interaction **internal personal-agent simulation**, skip “protocol-compliant” claim, preserve the core human learning story.
