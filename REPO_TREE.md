# Repository tree (main paths)

```
ambassadors-mvp-kit/
├── README.md                 # Intro and boot instructions
├── START_HERE.md             # Exact 48-hour rollout
├── AGENTS.md                 # Parallel work constraints
├── prompts/                 # Copy/paste agent prompts (A/B/day1/day2/integration)
├── docs/
│   ├── 01_PRD.md
│   ├── 02_ARCHITECTURE.md
│   ├── 03_API_CONTRACTS.md
│   ├── 04_DATA_MODEL.md
│   ├── 05_SECURITY.md
│   ├── 06_DEMO_RUNBOOK.md
│   ├── 07_TEST_PLAN.md
│   ├── 08_INTEGRATION.md
│   ├── 09_LOCAL_SETUP.md
│   ├── 10_UI_SPEC.md
│   ├── 11_PRIORITY_CUTS.md
│   └── 12_BLOCKERS.md
├── src/
│   ├── contracts/index.ts   # Frozen shared DTOs — LEAD
│   ├── fixtures/demo-data.ts# 3 customers + 30 products — LEAD
│   ├── server/              # All backend logic — DEV A
│   ├── components/          # UI primitives — DEV B
│   └── app/
│       ├── api/             # Route handlers — DEV A
│       ├── (workspace)/     # Demo pages — DEV B
│       │   ├── dashboard/
│       │   ├── campaigns/
│       │   ├── customers/[id]/
│       │   ├── operator/
│       │   ├── agent-lab/
│       │   └── intelligence/
│       └── globals.css      # Dev B
├── supabase/migrations/0001_initial.sql  # DB schema — DEV A
├── scripts/seed.sql         # Reproducible demo data — DEV A
├── tests/                   # Initial smoke tests; expand server/ui ownership
└── public/landing.html      # Previous V5 marketing page, preserved
```

This is a **starter repo and implementation plan**, not the completed production system. Stubbed writes are visibly marked. Developer assignments describe the remaining build.
