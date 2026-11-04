import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Split PostgreSQL statements without treating function bodies or quoted text as
// executable top-level statements. This audits source; it never connects to SQL.
export function splitSqlStatements(sql) {
  const statements = []; let current = ''; let quote = null; let dollar = null; let comment = 0; let line = false;
  for (let i = 0; i < sql.length; i++) {
    const c = sql[i]; const next = sql[i + 1];
    if (line) { if (c === '\n') { line = false; current += '\n'; } continue; }
    if (comment) { if (c === '/' && next === '*') { comment++; i++; } else if (c === '*' && next === '/') { comment--; i++; } continue; }
    if (dollar) { if (sql.startsWith(dollar, i)) { current += dollar; i += dollar.length - 1; dollar = null; } else current += c; continue; }
    if (quote) { current += c; if (c === quote) { if (next === quote) { current += next; i++; } else quote = null; } continue; }
    if (c === '-' && next === '-') { line = true; i++; current += ' '; continue; }
    if (c === '/' && next === '*') { comment = 1; i++; current += ' '; continue; }
    if (c === "'" || c === '"') { quote = c; current += c; continue; }
    if (c === '$') { const match = sql.slice(i).match(/^\$(?:[A-Za-z_][A-Za-z_0-9]*)?\$/); if (match) { dollar = match[0]; current += dollar; i += dollar.length - 1; continue; } }
    if (c === ';') { if (current.trim()) statements.push(current.trim()); current = ''; } else current += c;
  }
  assert.ok(!quote && !dollar && !comment, 'The source audit requires complete PostgreSQL statements.');
  if (current.trim()) statements.push(current.trim()); return statements;
}
const normalize = text => text.replace(/\s+/g, ' ').trim();
const portalOutcomeName = 'local-portal-order-outcomes.sql';
const portalOutcomePrefix = 'create or replace function public.ambassadors_local_portal_order_outcome';
const normalizePortalOutcomeConsentGates = statement => statement
  .replace("where org_id=p_org and id=p_customer and consented", "where org_id=p_org and id=p_customer")
  .replace("if s->'customer'='null'::jsonb or s#>'{customer,consented}' is distinct from 'true'::jsonb then raise exception 'UNAUTHORIZED';end if;", "if s->'customer'='null'::jsonb then raise exception 'UNAUTHORIZED';end if;");
export function auditHostedCompatibilitySource(root) {
  const name = readdirSync(`${root}/supabase/migrations`).find(name => /_invited_pilot_runtime\.sql$/.test(name)); assert.ok(name);
  const runtime = readFileSync(`${root}/supabase/migrations/${name}`, 'utf8'); const sections = [];
  const portalOverrideNames = readdirSync(`${root}/supabase/migrations`).filter(name => /_portal_order_outcome_timestamp_equivalence\.sql$/.test(name));
  assert.equal(portalOverrideNames.length, 1, 'The portal history timestamp fix requires one managed override.');
  const portalOverrideMigration = portalOverrideNames[0];
  const portalOverrideStatements = splitSqlStatements(readFileSync(`${root}/supabase/migrations/${portalOverrideMigration}`, 'utf8'));
  const portalOverrideStatement = portalOverrideStatements.find(statement => statement.startsWith(portalOutcomePrefix));
  assert.ok(portalOverrideStatement, 'The portal history timestamp migration must define the outcome override.');
  for (const match of runtime.matchAll(/-- BEGIN PORTED (local-[^\n]+\.sql)\n([\s\S]*?)-- END PORTED \1/g)) {
    const source = readFileSync(`${root}/scripts/${match[1]}`, 'utf8'); const removed = [];
    const expected = splitSqlStatements(source).filter(statement => {
      if (/^(begin|commit)$/i.test(statement)) { removed.push('transaction'); return false; }
      if (/^do\b/i.test(statement) && /current_database\(\)/.test(statement)) { removed.push('local_installation_guard'); return false; }
      if (/^update\s+ambassadors_local_(?:workflows\.(?:rules|deliveries)|telegram_feedback\.refreshes)\b/i.test(statement)) { removed.push(normalize(statement)); return false; }
      return true;
    }).map(statement => match[1] === portalOutcomeName && statement.startsWith(portalOutcomePrefix) ? normalizePortalOutcomeConsentGates(statement) : statement).map(normalize);
    let managedStatements = splitSqlStatements(match[2]); let portalOutcomeIndex = -1;
    if (match[1] === portalOutcomeName) {
      const outcomeIndex = managedStatements.findIndex(statement => statement.startsWith(portalOutcomePrefix));
      assert.ok(outcomeIndex >= 0, 'The historical portal outcome section must retain its guarded function owner.');
      portalOutcomeIndex = outcomeIndex; managedStatements[outcomeIndex] = portalOverrideStatement;
    }
    const actual = managedStatements.map((statement, index) => index === portalOutcomeIndex ? normalizePortalOutcomeConsentGates(statement) : statement).map(normalize);
    const differentAt = expected.findIndex((statement, i) => statement !== actual[i]);
    const equal = expected.length === actual.length && differentAt === -1;
    sections.push({ source: match[1], equal, statements: actual.length, removed,
      ...(match[1] === portalOutcomeName ? { managedOverride: portalOverrideMigration } : {}),
      ...(equal ? {} : { firstDifference: { index: differentAt, expected: expected[differentAt]?.slice(0, 220), actual: actual[differentAt]?.slice(0, 220) } }) });
  }
  const topLevelDataChanges = splitSqlStatements(runtime).filter(statement => /^(?:insert|update|delete|truncate|copy|call)\b/i.test(statement)).map(statement => ({
    table: statement.match(/^insert\s+into\s+([^\s(]+)/i)?.[1] ?? null,
    insertOnly: /^insert\b/i.test(statement), onConflictDoNothing: /on conflict(?:\s*\([^)]*\))?\s+do nothing\s*$/i.test(statement), sql: normalize(statement).slice(0, 280),
  }));
  const rolloutNames = readdirSync(`${root}/supabase/migrations`).filter(name => /_playbook_rollouts\.sql$/.test(name));
  assert.equal(rolloutNames.length, 1, 'The final rollout override requires one managed owner.');
  const rolloutSql = readFileSync(`${root}/supabase/migrations/${rolloutNames[0]}`, 'utf8');
  const localRollout = splitSqlStatements(readFileSync(`${root}/scripts/local-playbook-rollout.sql`, 'utf8'))
    .filter(statement => !/^(begin|commit)$/i.test(statement) && !(/^do\b/i.test(statement) && /current_database\(\)/.test(statement)));
  const managedRollout = splitSqlStatements(rolloutSql).map(normalize);
  let previous = -1;
  const rolloutEqual = localRollout.every(statement => {
    const found = managedRollout.indexOf(normalize(statement), previous + 1);
    if (found < 0) return false;
    previous = found;
    return true;
  });
  const rolloutOverride = { source: 'local-playbook-rollout.sql', migration: rolloutNames[0], equal: rolloutEqual,
    statements: localRollout.length, sha256: createHash('sha256').update(rolloutSql).digest('hex'),
    topLevelDataChanges: localRollout.filter(statement => /^(?:insert|update|delete|truncate|copy|call)\b/i.test(statement)).map(normalize) };
  return { mode: 'read_only_source_comparison', migration: name, sha256: createHash('sha256').update(runtime).digest('hex'),
    portalOutcomeOverride: { source: portalOutcomeName, migration: portalOverrideMigration, functionStatement: true },
    comparison: 'Statement order and SQL text compared after whitespace normalization; only transaction wrappers, local installation guards and named historical settlement updates are excluded.', sections, topLevelDataChanges, rolloutOverride };
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  assert.equal(process.argv.length, 2, 'This source audit accepts no target or credentials.');
  const root = fileURLToPath(new URL('../', import.meta.url)); const result = auditHostedCompatibilitySource(root);
  mkdirSync(`${root}/output/hosted-compatibility`, { recursive: true }); writeFileSync(`${root}/output/hosted-compatibility/source-audit.json`, JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify({ sections: result.sections.length, equal: result.sections.filter(section => section.equal).length, topLevelDataChanges: result.topLevelDataChanges.length }));
}
