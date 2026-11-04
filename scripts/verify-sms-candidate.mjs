// Source-only plan by default. Never applies schema, installs roles, resets data or contacts a provider.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
const root=fileURLToPath(new URL('../',import.meta.url));
export const TARGET='postgresql://neha@127.0.0.1:54329/ambassadors_sms_outbox_test';
const REGRESSION='tests/server/fixtures/sms-outbox-regression.sql';
const MANAGED='supabase/migrations/20261103233945_sms_notification_outbox.sql';
const files=[MANAGED,'supabase/proposed_migrations/sms_notification_outbox.sql','tests/server/fixtures/sms-candidate-auth.sql','tests/server/fixtures/sms-candidate-seed.sql',REGRESSION];
export function plan(){return {status:'PREPARED_NOT_APPLIED_OR_EXECUTED',target:TARGET,privateSchema:'ambassadors_sms_private',
 files:files.map(path=>({path,sha256:createHash('sha256').update(readFileSync(resolve(root,path))).digest('hex')})),
 baselines:readdirSync(resolve(root,'supabase/migrations')).filter(path=>path.endsWith('.sql')).sort().map(path=>({path:'supabase/migrations/'+path,sha256:createHash('sha256').update(readFileSync(resolve(root,'supabase/migrations',path))).digest('hex')})),
 order:['Separate approval: create a fresh uniquely named isolated target; verify loopback identity, empty state and existing backend roles',
 'Apply the auth scaffold, every managed migration (including the generated SMS migration) and the insert-only fictional seed inside migration-runner transaction wrappers',
 'Compare the managed migration with the reviewed candidate, then execute the rollback-only SMS regression against that installed schema',
 'Independently audit private ACL/RLS, baseline rows and sessions, then drop only the owned disposable target'],
 claims:['No DB/protocol/Auth/SMS proof from this plan','Runner never applies candidate or scaffold','No registry/SDK/credential/provider/runtime action']};}
export function executionTarget(args,env){
 if(!args.includes('--execute')||!args.includes('--approved-local-fixtures')||env.AMBASSADORS_SMS_FIXTURES_APPROVED!=='true'||env.AMBASSADORS_SMS_TEST_DATABASE_URL!==TARGET)throw new Error('EXACT_TARGET_AND_SEPARATE_APPROVAL_REQUIRED');
 return TARGET;
}
/** @param {string[]} args @param {Record<string,string|undefined>} env @param {Function} run */
export function main(args=process.argv.slice(2),env=process.env,run=spawnSync){
 if(!args.includes('--execute'))return plan();
 const target=executionTarget(args,env);
 const result=run(env.AMBASSADORS_PSQL??'/opt/homebrew/bin/psql',['-X','-qAt','-w','-d',target,'-v','ON_ERROR_STOP=1','-f',resolve(root,REGRESSION)],{
  cwd:root,encoding:'utf8',timeout:35000,maxBuffer:1000000,env:{PATH:env.PATH??'/usr/bin:/bin',NODE_ENV:'test',LANG:'C',LC_ALL:'C',PGPASSFILE:'/dev/null',PGSERVICEFILE:'/dev/null',PGCONNECT_TIMEOUT:'5',PGAPPNAME:'sms-candidate-rollback-fixture'}});
 if(result.status!==0)throw new Error('SMS_FIXTURE_FAILED_CONNECTION_ROLLBACK_EXPECTED_AUDIT_REQUIRED');
 let receipt;try{receipt=JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1));}catch{throw new Error('INVALID_FIXTURE_RECEIPT');}
 if(receipt.status!=='PASSED'||receipt.database!=='ambassadors_sms_outbox_test'||receipt.rolledBack!==true||receipt.otherSessions!==0||!Number.isInteger(receipt.assertions)||receipt.assertions<30)throw new Error('SMS_FIXTURE_ASSERTION_OR_ROLLBACK_AUDIT_FAILED');
 return {...receipt,scope:'LOCAL_SQL_ONLY_NOT_PROVIDER_AUTH_OR_SIGNATURE_PROOF'};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{process.stdout.write(JSON.stringify(main())+'\n');}catch(error){process.stderr.write(JSON.stringify({status:'FAILED',code:/^[A-Z_]+$/.test(error?.message??'')?error.message:'SMS_CANDIDATE_FAILED'})+'\n');process.exitCode=1;}
}
