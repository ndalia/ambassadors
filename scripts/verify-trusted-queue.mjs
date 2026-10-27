// Manual test harness entry point; never imported by production or package scripts.
import { pathToFileURL } from 'node:url';
import { makePlan,executionGate,CASES } from '../tests/server/helpers/trusted-queue-plan.mjs';
import { createProcessPort } from '../tests/server/helpers/trusted-queue-process.mjs';
import { runHarness } from '../tests/server/helpers/trusted-queue-harness.mjs';
export async function main(args=process.argv.slice(2),env=process.env,output=value=>process.stdout.write(JSON.stringify(value)+'\n')){
 if(args.includes('--plan')&&args.includes('--execute'))throw new Error('CONFLICTING_MODES');
 const plan=makePlan();
 if(!args.includes('--execute')){output(plan);return plan;}
 const target=executionGate(env,args);
 const index=args.indexOf('--case');const cases=index<0?CASES:args[index+1]?.split(',');
 if(!cases?.length||cases.some(c=>!CASES.includes(c)))throw new Error('INVALID_CASE_SELECTION');
 const port=createProcessPort({target,executable:env.AMBASSADORS_PSQL??'psql'});
 const controller=new AbortController();const abort=()=>controller.abort();process.once('SIGINT',abort);process.once('SIGTERM',abort);
 try{const result=await runHarness({target,port,cases,progress:output,signal:controller.signal});output(result);return result;}finally{process.off('SIGINT',abort);process.off('SIGTERM',abort);}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 main().catch(error=>{const code=/^[A-Z_]+$/.test(error?.code??error?.message)?(error.code??error.message):'HARNESS_FAILED';process.stderr.write(JSON.stringify({status:'FAILED',code,sqlExecuted:'UNKNOWN_IF_EXECUTION_REQUESTED'})+'\n');process.exitCode=1;});
}
