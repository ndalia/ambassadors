# 10 — UI spec for Developer B

## Design tone
Follow the current tryambassadors.com brand: warm ivory surfaces, ink text, muted bronze accents, the Ambassadors arch mark, rounded buttons, fine lines and crisp spacing. Keep the working demo focused on customer actions and operator review. No fabricated client logos or metrics.

## Global nav
Overview / Campaigns / Customers / Operator Inbox / Agent Lab / Intelligence. Primary CTA: “Contact us” for marketing; “Launch campaign” inside demo.

## Overview
- Hero: “Customer relationships, rearchitected.” supporting line: “Proactively personal. Executed end-to-end. Ready for human and agent customers.”
- Four metric cards sourced from API: mock purchases, completed outcomes, escalations, automated reuses.
- Event log and “Recent learnings” widget.

## Campaigns
- Campaign composer with preset sale event (no need for open-ended LLM prompt).
- Preview personalized recommendations for 3 customers.
- Publish simulated campaign; record event and preview link.

## Customer experience
- Customer card: preference chips, past order, budget, recent interest.
- Dynamic product cards with realistic product images (can use vetted placeholder assets or CSS gradient thumbnails).
- Actions: approve simulated buy, save, find alternative, see why recommended.
- On click, show loading, ID-backed result, or human escalation state.

## Operator inbox
- Case cards: failure code, attempted actions, customer context, priority and age.
- Resolution panel with store selector, notes/evidence, “Complete simulated fulfillment.”
- Learning card: proposed rule, scope, who approved and subsequent run result.

## Agent Lab
- Simulated external personal-agent brief: budget, preferences, scope and status.
- Show real A2A request/response trace only if protocol endpoint implemented; otherwise mark “Simulation”.
- Show the permissions and customer approval boundary.

## Dashboard behavior
- Poll or revalidate after mutations; do not show fixed counters once API is connected.
- No modal that claims a purchase succeeded without order receipt.
- Empty/loading/error states, keyboard focus and adequate mobile contrast.
