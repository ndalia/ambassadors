# Local-only PR25 hosted admission guard candidate

This candidate ports only the default-off admission guard/read-only readiness
behavior and its controlled-auth tests from the previously verified local source.
It does not include the unrelated queue, memory or SMS continuation commits.
It does not alter or apply SQL and has not changed the remote PR25 head.

Read-only hosted verification found the customer-agent/A2A tables and checkpoint
RPCs absent on ambassadors-demo. PR25 and its dependent PR27/PR28 remain held.
With the server flag absent, the candidate route returns 503 before auth lookup,
SDK work or task/event writes. Even after opt-in, the absent proposed authority
helper yields 503 before SDK execution; authority denials remain 401. No legacy
request fallback is introduced. Existing local demo behavior is retained.

This is an admission safety candidate, not the full immutable grant-binding
implementation. The flag MUST remain disabled until that implementation, all
required migrations, disabled-customer-agent checks and hosted cutover tests are
separately reviewed/approved. The known PR25 missing active-agent predicate is
not fixed or hidden by this candidate. No migration, credential, runtime
activation or deployment is authorized by merging or testing this source.
