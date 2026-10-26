# 01 — Product brief and scope

## One sentence
Ambassadors is a self-improving customer relationship platform that proactively personalizes customer interactions and completes tasks through business tools and human operators, for both human customers and personal agents.

## Demo ICP
Fictional fashion chain **Northline Apparel**, 2 stores and an online catalog. Do not claim it is a real customer, retailer, or partner.

## Seeded personas
- Maya: prefers neutrals, wide-leg denim, size M; $150 budget.
- Jordan: prefers technical basics, relaxed cuts, size L; $200 budget.
- Priya: prefers bold colors, dresses, size S; $120 budget.

## Four product surfaces
1. Brand command center: proactive campaign launch, preview per customer, outcomes and bottlenecks.
2. Customer experience: personalized cards with A2UI-like one-click actions and explicit mock purchase approval.
3. Operator workspace: unresolved cases, context, action trace, approvals and structured learned procedure.
4. Agent Lab & intelligence: personal-agent simulator, A2A protocol status, execution trace, learned workflow, observability.

## Hero story
Launch fall campaign -> 3 distinctly personalized recommendations -> Maya accepts item -> online stock exhausted -> case created -> human finds store inventory and documents existing standing policy -> manager approves machine-readable rule -> repeat case succeeds without human -> show event-derived metrics -> personal shopping agent requests an approved offer through A2A.

## Outcome metrics
- Distinct recommendation rankings / click to action / mock orders created.
- Verified task completion rate (receipts), average operator minutes per resolved case.
- Escalation rate and reasons, automated retry success, personalized conversion (demo only).
- A2A requests received and completed, handoff count.

## In scope
Single tenant, local demo identities, seeded catalog and customers, mocked purchases, two inventory locations, durable event log, playbook approval/retry, optional LLM explanations.

## Out of scope
Real money, actual Shopify account, production identity federation, cold outbound email, training foundation models, cross-tenant learning, autonomous policy discovery, full payment compliance, production marketing automation.
