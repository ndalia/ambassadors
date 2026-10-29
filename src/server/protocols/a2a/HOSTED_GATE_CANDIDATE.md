# Source-only A2A consolidation gate

This candidate includes PR25 durable checkpoints and PR27/PR28 test-only recovery
and coordinator increments, plus the admission guard from d8dd03d and its
production-mode hardening. It excludes ead4e15 immutable message-grant binding,
its active-agent SQL changes, proposed migration and regression fixtures. The
frozen replay contract remains unchanged; candidate 468b782 is preserved on its
separate local branch pending that decision.

In production, POST /api/a2a requires Supabase auth mode AND the explicit server
flag AMBASSADORS_A2A_GRANT_BINDING_ENABLED=true. Otherwise it returns 503 before
resolver, database, SDK or task/event work. Non-production local demo behavior
is retained. Explicit hosted opt-in also requires the read-only authority helper;
that helper is intentionally absent from this source slice, so its absence
returns 503 before SDK execution. No readiness result is cached.

This is a disabled source integration, not hosted readiness or immutable grant
binding. Keep the flag disabled. Do not add the helper or enable hosted A2A until
the pending replay decision, full authorization implementation, active-agent
predicate repair, migration approval and isolated SQL/hosted cutover verification
are complete. Existing local checkpoint SQL behavior is unchanged.

No SQL is applied by build or startup. The PR27/PR28 fixtures require explicit
test-mode gates and are not production imports, timers or workers. This source
slice creates no credentials, grants, scheduler, provider or deployment. Source
checks do not prove hosted SQL or provider authentication. A GitHub merge may
trigger external hosting integrations; no hosting configuration is inspected or
changed by this work.
