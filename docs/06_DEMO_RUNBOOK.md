# 06 — Three-minute scripted walkthrough

**Prep:** Run `PATH=/opt/homebrew/opt/node@24/bin:$PATH npm run demo` and open `http://127.0.0.1:3000`. The dedicated local database is initialized on first boot. For a fresh rehearsal, run the same command with `-- --reset-only`, then click **Clear saved demo view** above the workspace. The seed has online stock 0 for `denim-wide-01`, SF store stock 3, Maya Chen, and the `fall-edit` campaign in draft. Actions are authorized by the server.

The six walkthrough buttons above the workspace handle role switching and navigation: **Discover → Purchase → Resolve → Approve → Repeat → Outcomes**. Discover requires previewing all three customers before launch. In Resolve, **Use demo resolution notes** fills editable evidence; **Complete resolution and propose playbook** still requires an explicit click. In Purchase and Repeat, tick the scoped one-item approval before confirming.

**0:00 — Hero / brand (20s).** Say: “Every customer gets a persistent relationship, and now personal agents become a new customer channel.” Open Campaigns, preview the consented targets, and launch Fall Edit. Show the saved customer-specific recommendations. This records a simulated campaign event; it sends no email.

**0:20 — Proactive personalization (30s).** Open Maya’s customer experience and show preferences and product suggestions. Confirm a purchase of Wide Leg Denim with fresh, one-item consent.

**0:50 — Exception (30s).** Online stock is 0; current automation can't invoke store fulfillment. Show actual persisted run, typed error and created case rather than fake success.

**1:20 — Human completion (35s).** Open operator queue; inspect trace; operator finds SF location stock, resolves simulated store fulfillment, logs exact steps, policy citation/approval requirement, and time spent.

**1:55 — Learning (30s).** Show the proposed narrow playbook; the manager reviews and approves it. Maya then requests again with fresh consent, and the workflow can reuse the approved playbook. Show the persisted run and receipt or case outcome.

**2:25 — Agent Lab / protocols (20s).** Agent Lab is an internal illustration; it sends no A2A or MCP request. For protocol proof, run `scripts/verify-a2a.mjs` or `scripts/verify-mcp.mjs` separately against the local server with the configured demo token; see `src/server/README.md`.

**2:45 — Observability (15s).** Show persisted cases, requests, outcomes, failure causes, and playbook reuse. If you show operator minutes, describe them as recorded database RPC elapsed time, not operator screen time.

### Don't overclaim
- Customer purchases and inventory are simulated.
- Data and metrics are illustrative unless specifically generated live during the demo.
- Approved playbook reuse is workflow improvement, not weight-level model training.
- A2A/MCP behavior is proven by their official-client verification scripts, not by Agent Lab.

### Emergency fallback
Label the Agent Lab interaction **internal personal-agent illustration**. Do not call it a protocol-compliant exchange; use the separate verification scripts for A2A/MCP protocol results.
