import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { auditHostedCompatibilitySource, splitSqlStatements } from '../../scripts/hosted-compatibility-source-audit.mjs';

it('recognizes top-level SQL separately from strings, comments and procedural bodies', () => {
  expect(splitSqlStatements("-- ignored;\ncreate function f() returns text language sql as $fn$ select 'inside;body' $fn$; /* outer /*nested;*/ comment */ insert into example values('a;''b');"))
    .toEqual(["create function f() returns text language sql as $fn$ select 'inside;body' $fn$", "insert into example values('a;''b')"]);
});
it('compares all operational port sections against the guarded local owners', () => {
  const audit = auditHostedCompatibilitySource(fileURLToPath(new URL('../../', import.meta.url)));
  expect(audit.sections).toHaveLength(35); expect(audit.sections.filter(section => !section.equal)).toEqual([]);
  expect(audit.portalOutcomeOverride).toMatchObject({ source: 'local-portal-order-outcomes.sql', migration: '20261104181324_portal_order_outcome_timestamp_equivalence.sql', functionStatement: true });
  expect(audit.rolloutOverride).toMatchObject({ source: 'local-playbook-rollout.sql', equal: true, statements: 6, topLevelDataChanges: [] });
  const allowedInitializers = ['ambassadors_local_catalog.products', 'ambassadors_local_stock.inventory', 'ambassadors_local_workflows.rules', 'ambassadors_local_workflow_jobs.config',
    'ambassadors_local_relationship_objectives.worker_state', 'ambassadors_local_relationship_planning.config', 'ambassadors_local_relationship_knowledge.fences', 'ambassadors_hosted.schema_versions'];
  expect(audit.topLevelDataChanges).toHaveLength(8);
  expect(audit.topLevelDataChanges.every(statement => statement.insertOnly && statement.onConflictDoNothing && allowedInitializers.includes(statement.table!))).toBe(true);
});
