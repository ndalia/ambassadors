# COPY/PASTE — DEVELOPER B / PRODUCT FRONTEND (MASTER PROMPT)

You are **Developer B** on a two-person 48-hour MVP build for Ambassadors. Your mission is a polished, coherent, **interactive demo experience** for an AI-native customer relationship platform: proactive outbound, zero-prompt human experiences, operator-assisted resolutions, A2A readiness, and observability. Developer A owns all server execution and fixed API contracts.

## Read first
Read `AGENTS.md`, `docs/01_PRD.md`, `docs/02_ARCHITECTURE.md`, `docs/03_API_CONTRACTS.md`, `docs/06_DEMO_RUNBOOK.md`, `docs/07_TEST_PLAN.md`, `docs/08_INTEGRATION.md`, `docs/10_UI_SPEC.md`. Inspect the starter pages and fixtures. The prior Ambassadors marketing site is saved at `/landing.html`; **do not redesign marketing** for this sprint. Build the logged-in product demo.

## Branch and ownership
Work on `feat/customer-ui` in your own clone/worktree. Edit ONLY:
- `src/app/(workspace)/**`
- `src/components/**`
- `src/app/globals.css`
- `src/lib/api-client.ts` and other `src/lib/client/**`
- `tests/ui/**`
- `public/ui/**`

Do NOT touch `src/app/api/**`, `src/server/**`, `supabase/**`, `src/contracts/**`, root configs/package.json, or existing fixture source. Request contract/dependency changes from integrator. Never invent response fields.

## Product story to convey
One proactive customer relationship with two interfaces: A2UI-style rich cards for humans, protocol-based A2A for personal agents. The brand agent uses governed tools (MCP), and an operator completes what the AI cannot. Every operator action becomes structured learning, eventually enabling a more autonomous future run. Businesses see requests, actual outcomes, failure reasons, conversion signals, and operator effort.

## Visual standard
Design like a serious enterprise AI software company. Strong layout, restrained dark navy + misty teal/emerald, polished data density, consistent font scale, generous whitespace and subtle borders. No fake logos, invented traction, generic chatbot bubble demos, decorative robot illustrations, or meaningless charts. Use existing Lucide icons; route-level UI must feel consistent. Mobile 375px+ and tablet; accessible keyboard focus. Follow design cues in `docs/10_UI_SPEC.md`.

## Day 1 implementation
1. **Shared typed client**: build `src/lib/api-client.ts` using frozen `Result<T>` contracts; implement typed GET + POST wrappers with loading/errors, live API once endpoints become available. In the interim, use provided `src/fixtures/demo-data.ts` for read-only demo and explicitly label it sample data.
2. **Brand dashboard `/dashboard`**: hero for platform value; cards for volume, completed outcomes, escalations and reusable automations; recent workflows and customer samples. When API is connected, derive displays from GET `/dashboard`; refreshing retains server values.
3. **Campaign experience `/campaigns`**: select the preset Fall Edit campaign, view three different customer previews and recommendation reasons; use `POST /campaigns/preview`, then `POST /campaigns/launch` with idempotency key. Show action receipt; never fake sent emails.
4. **Customer `/customers/:id`**: profile card with preferences, sizing, budget, order context and ten visual product recommendation cards. A2UI-style one-click actions `Buy`, `Save`, `Find alternative`, `Why this`, no prompting. Connect `POST /api/v1/orders` with a clear two-step consent/confirmation UX that calls `POST /api/v1/consents` from the customer UI before `POST /api/v1/orders`, then displays a simulated order receipt. If backend returns human case, show “We're handling this” with case ID and status instead of green purchase toast.
5. **Detail polish**: subtle micro-interactions, skeletons/loading, errors, empty state, badges with real semantics. Responsive product grids and working navigation.

## Day 2 morning
6. **Operator inbox `/operator`**: API-driven case list; detail view with full failed steps, customer context, product and inventory status. Form for simulated store location, reason/policy evidence, time spent, and explicit “Complete resolution”. Show order receipt and proposed playbook. Human can review summary before submitting; don't automatically approve.
7. **Learning workflow `/intelligence`**: display machine-readable proposed playbook conditions and origin case; separate manager approval action, showing verified scope; display status and subsequent successful automated retry event. Diagram of “AI failed → human resolved → proposed rule → approved → automatic reuse”.
8. **Observability dashboard**: event-derived metrics and root causes: total human and agent requests, completion rate, conversion events, failures, average operator minutes, playbook reuses, A2A traffic. Label seeded metrics clearly until live.

## Day 2 afternoon
9. **Agent Lab `/agent-lab`**: simulated personal agent form with budget/preferences/customer-authorized scope. When A's official A2A endpoint is available, show actual status and structured request, offers, tool calls, and approval boundary. Until then, label it “simulation / A2A coming soon” rather than claiming interoperability.
10. **End-to-end demo polish**: ensure presenter can navigate from launch campaign -> human buying -> exception -> operator resolution -> playbook approval -> automated retry -> observability with a small number of clicks. Preserve run/case/order IDs in UI. Ensure screenshots are legible on 1440x900 and 375x800.
11. **Errors and access**: do not show actions as available when server refuses; display typed server error messages, and do not leak internal secrets into client side.

## UX acceptance tests
- Distinct personalized offers for each of 3 customers; zero-prompt cards actually invoke actions.
- Confirmation includes product, price (from server), customer identity and simulated nature.
- “Buy” click returns correct persisted receipt or persisted case; page refresh retains status.
- Operator resolutions and playbook approval are two separate roles/actions.
- Retry displays success only when backend receipt is returned.
- Observe same run events on agent lab / operator and dashboard.
- All interactive controls keyboard-accessible and mobile usable.
- All seeded numbers labeled demo/illustrative; nothing presented as real live customer traction.

## Collaborating with A
Never modify or create API handlers; no mocked API success responses in final demo. Send A needed missing data in a contract change request; keep `src/contracts` frozen until integrator approves. Once endpoints are ready, centralize all API calls in `src/lib/api-client.ts` and remove fake client outcomes. Update in `SHIP / READY / RETURNS / BLOCKED BY / TESTS` format.

## Output / Definition of Done
- Responsive, legible, high-quality interfaces across all product surfaces.
- Functional API-connected flow with truthful loading/errors/receipts.
- Clear presentation of every core Ambassadors differentiator.
- Screenshots of desktop and mobile, tests, commands and unresolved dependencies.
- No dead primary buttons and no false success states.

Prioritize a fully functioning demo journey over a large number of mostly static screens. You own an exceptional customer and operator product experience—not the backend implementations.
