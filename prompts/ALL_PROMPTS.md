# Prompts index — copy only the one for your current role

| Role | Prompt | When to use |
|---|---|---|
| Integrator | `00_LEAD_INTEGRATOR.md` | Kickoff and merge |
| Developer A | `01_DEV_A_MASTER.md` | **Start here** for backend |
| Developer B | `02_DEV_B_MASTER.md` | **Start here** for frontend |
| Dev A | `03_DEV_A_DAY1.md` | Optional day-1 focused execution |
| Dev B | `04_DEV_B_DAY1.md` | Optional day-1 focused execution |
| Dev A | `05_DEV_A_DAY2.md` | Day-2 focus |
| Dev B | `06_DEV_B_DAY2.md` | Day-2 focus |
| Integrator | `07_INTEGRATION_REVIEW.md` | Final QA |
| Presenter | `08_DEMO_REHEARSAL.md` | Demo practice |
| Optional test subagent | `09_SUBAGENT_BACKEND_TESTS.md` | Negative-path coverage |
| Optional UX subagent | `10_SUBAGENT_UX_REVIEW.md` | UI quality review |

The developer master prompts are deliberately standalone and include exact owned paths, deliverables, tests, and frozen-contract rules. Run in separate clones/worktrees so A and B don't edit each other's branches.
