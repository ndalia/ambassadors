# Demo walkthrough (≈10 minutes)

Before the meeting click **Reset demo** (top right). The clock resets to 10:00 and every vertical returns to its seeded state.

## 1. Post-visit follow-up — Veterinary · Sarah Mitchell & Milo
1. Live demo → scenario **A · Post-visit follow-up** → **Start**. Point out the *Proactive* message and that the agent knew it was day 3 after Milo's dental procedure.
2. Inspector → *Context & memory*: structured pet profile plus long-term memories (anxious in exams, first appointment of the day).
3. Reply with the suggestion **"He's eating but still seems uncomfortable."** The agent does not assess symptoms — the case moves to *With staff*.
4. Ask **"Can you tell me what's wrong?"** → safety policy reply; *Reasoning* tab shows why.
5. **Operator queue** (badge) → choose *Recheck exam*, add a note and a reusable learning → **Resolve**.
6. Back in the phone, the agent offers early-morning slots (memory-aware). Tap one → approval recorded → booked, vet notified, reminder scheduled. *Workflow* tab shows every tool call; *Records & audit* shows the simulated appointment record.
7. Ask **"When is Milo's next appointment?"** → answered from updated memory.

## 2. Specialist referral — same customer
1. Scenario **B · Specialist referral** → **Start**. The agent asks permission before sharing records.
2. Approve → watch records retrieved, requirements identified, specialist directory queried (a simulated timeout is retried), options compared.
3. Pick a specialist → booked, records sent. Case waits on the external clinic → **Simulate external response** → confirmed.

## 3. Guardrails worth showing
- Switch customer to **Grace Kim** and fire an event → *suppressed* (opted out).
- Set the clock to **10 PM** and fire an event → deferred for quiet hours.
- Fire the same event twice → *deduplicated*.
- Ask about medication → routed to the veterinary team.

## 4. Enterprise outcomes
Open **Enterprise outcomes**: metrics come from stored cases (30 days of seeded history plus whatever you just ran). The ROI card shows the assumptions.

## 5. Another vertical
Switch **Vertical** to Homeownership, Senior Care or Insurance — schema, memory, workflows, policies, branding and metrics all change, with no code differences. Each has two scripted scenarios. **Configuration** shows the YAML-driven definition.
