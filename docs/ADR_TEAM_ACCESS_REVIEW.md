# ADR — single-workspace access review and Operator offboarding

Status: implemented and verified locally; exact-head CI and hosted verification pending.

The existing hosted authority remains the fixed `northline` workspace with
`operator_demo` and `manager_demo` staff bindings. This slice exposes the current
staff access state to the Manager and permits disabling the Operator binding.
It does not add principals, invitations, role changes or tenant provisioning.
The frozen authentication and commerce contracts remain unchanged.

| Endpoint | Authority | Result |
| --- | --- | --- |
| `GET /api/v1/team/access` | Hosted Manager | `Result<TeamAccessRoster>` |
| `POST /api/v1/team/access/disable` | Hosted Manager, exact same-origin mutation | `Result<DisableTeamAccessReceipt>` |

Types are defined in `src/contracts/team-access.ts`. The roster contains only
the two fixed staff actors, at most two rows; absent bindings are not invented.
No authentication user IDs, emails, tokens or customer bindings are exposed.
Both endpoints use `Cache-Control: no-store` and reject local demo authority.

The mutation accepts an actor ID, expected binding version and idempotency key.
The server and SQL both require an enabled Manager binding in the same workspace;
the SQL transition validates that current authority under lock. Only the fixed
Operator may be targeted. Self, customer, foreign and unknown targets fail closed.
The exact reviewed version must match. One transaction disables the binding,
increments its version and appends an immutable receipt identifying the Manager,
target, time and version. Exact command replay returns the original receipt;
key reuse with different inputs conflicts. Replay still requires current authority.

Every hosted request and refresh already resolves an enabled binding afresh.
Disabling therefore denies the next authorization check; an in-flight request
that was already authorized is not retroactively cancelled. Provider sessions
are not deleted and no global sign-out is claimed. Re-enabling access remains
an owner provisioning operation outside this UI; future administration must
give grants and recovery their own explicit review and audit rules.

Verification must cover Manager-only reads, same-origin mutation, current SQL
authority, exact replay, changed-command conflicts, stale versions, forbidden
targets, RLS/ACL and hosted resolver rejection after disabling. The local UI
must describe its hosted-only boundary without pretending local signed demo
personas can be offboarded.

Local candidate `d2dfb1a` (tree `aed7532d48edc6ec88c80da3a31d4909f6fb3e7f`)
passed 2,959 unit/UI checks (132 optional skips), all 48 required SQL checks
(19 suites, zero skips), the production build and built HTTP proofs. The HTTP
proof starts a separate app in hosted mode, uses the official Supabase Auth SDK
against a loopback fake Auth provider and real disposable database bindings,
and verifies that the disabled Operator loses the next session/customer read.
It does not establish real Supabase Auth or hosted deployment behavior.
The new access/binding/audit fingerprints are required during Linux restart
and backup/restore checks; that new combined CI result remains pending.
