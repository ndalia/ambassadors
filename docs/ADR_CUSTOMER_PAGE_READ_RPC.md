# One database request per bounded customer page

Integrator-approved 2026-11-04. The public `/api/v1/customers/page` contract,
staff authorization, literal name-prefix filter, ID-ascending cursor scope and
20/50 page bounds remain unchanged.

The configured database adapter may replace its separate item and HEAD-count
requests with one service-role-only stable RPC. The RPC selects at most one
lookahead beyond the requested limit and computes the exact filtered total
independently. It does not materialize the entire customer directory or join
private contact data. The existing server customer mapper remains the response
boundary; the fixture adapter is unchanged. Direct anonymous and authenticated
database roles cannot execute this storage helper.

The reason for this change is measured HTTP overhead, not a new capacity claim.
The first 15-second continuously looping workload reached 100 signed sessions;
one diagnostic run completed 3,927 requests without errors, but its search/detail
p95 histogram bound was 750 ms against the 500 ms target. An earlier 4,024-request
run had ten transport failures whose precise causes were not retained; bounded
error-code diagnostics have since been added. Repeating the same fixture and
load profile must establish whether reducing fan-out improves the measured path.
Production and full 30-minute acceptance remain unverified.
