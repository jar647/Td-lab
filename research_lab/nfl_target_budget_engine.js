'use strict';
// Research-only instrumented copy of production source. Fail on source drift.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {createRequire}=require('node:module');
const filename=path.resolve(__dirname,'../nfl_game_engine.js');
let source=fs.readFileSync(filename,'utf8');
function replaceOnce(before,after){
 if(source.split(before).length!==2)throw Error('NFL research source anchor changed: '+before.slice(0,80));
 source=source.replace(before,()=>after);
}
replaceOnce('  const targetPool=pool(receivers.map(p=>({p,weight:p.targets})),passAttempts,2.5);',`  const targetPool=pool(receivers.map(p=>({p,weight:p.targets})),passAttempts,2.5);
  let anonymousCatch=.65,anonymousYpc=9.5;
  const evidence=options.researchTeamBudgets?.[team];
  if(evidence&&evidence.attempts>=100&&evidence.targets>0&&evidence.targets<=evidence.attempts&&evidence.receptions<=evidence.targets&&evidence.receptions>0){
   const targetBudget=passAttempts*evidence.targets/evidence.attempts;
   const tracked=targetPool.items.filter(x=>x.p),unknown=targetPool.items.find(x=>!x.p);
   const share=options.researchObservedShares===true?evidence.shareEvidence:null;
   if(share&&share.attempts>=100&&share.targets>0&&share.targets<=share.attempts){
    // Blend historical opportunity share over team games with the current
    // conditional workload. This changes allocation, not yardage outcomes.
    for(const x of tracked){
     const observed=share.players[x.p.id]?.targets??0;
     x.weight=.5*x.weight+.5*passAttempts*observed/share.attempts;
    }
   }
   const known=tracked.reduce((sum,x)=>sum+x.weight,0);
   // Known players cannot receive more than the target budget. Remaining
   // attempts include uncovered receivers AND non-targeted incompletions.
   const scale=known>0?Math.min(1,Math.max(0,targetBudget-.5)/known):1;
   for(const x of tracked)x.weight*=scale;
   const allocated=tracked.reduce((sum,x)=>sum+x.weight,0);
   unknown.weight=passAttempts-allocated;targetPool.sum=passAttempts;
   const expectedKnownCatches=tracked.reduce((sum,x)=>sum+x.weight*x.p.catchRate,0);
   const maxAnonymousTargetShare=Math.max(0,targetBudget-allocated)/unknown.weight;
   anonymousCatch=clamp((passAttempts*evidence.receptions/evidence.attempts-expectedKnownCatches)/unknown.weight,0,Math.min(1,maxAnonymousTargetShare));
   anonymousYpc=clamp(evidence.receivingYards/evidence.receptions,3,23);
   if(Math.abs(targetPool.items.reduce((sum,x)=>sum+x.weight,0)-passAttempts)>1e-8)throw Error('Research target budget mismatch');
  }`);
replaceOnce('return {team,roster,qb,pace,passRate,targetPool,carryPool,','return {team,roster,qb,pace,passRate,targetPool,carryPool,anonymousCatch,anonymousYpc,');
replaceOnce('}else if(random()<.65*catchFactor){const yards=clamp(9.5*t.qb.passMatch','}else if(random()<t.anonymousCatch*catchFactor){const yards=clamp(t.anonymousYpc*t.qb.passMatch');
const sandbox={module:{exports:{}},require:createRequire(filename),console};
vm.runInNewContext(source,sandbox,{filename});
module.exports=sandbox.module.exports;
