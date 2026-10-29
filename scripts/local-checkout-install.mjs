import { readFileSync } from 'node:fs';

// These two owners must become visible together, including during a running-demo upgrade.
export function composeLocalCheckoutInstall(root) {
  const owners=['local-portal-order-outcomes.sql','local-shipment-recovery.sql'];
  const bodies=owners.map(name=>{
    const lines=readFileSync(`${root}/scripts/${name}`,'utf8').split('\n');
    const begins=lines.flatMap((line,index)=>line==='begin;'?[index]:[]);
    const commits=lines.flatMap((line,index)=>line==='commit;'?[index]:[]);
    if(begins.length!==1||commits.length!==1||begins[0]>=commits[0])throw new Error(`Expected one outer begin;/commit; pair in ${name}.`);
    return lines.filter((_,index)=>index!==begins[0]&&index!==commits[0]).join('\n');
  });
  return `begin;\n${bodies.join('\n')}\ncommit;\n`;
}
