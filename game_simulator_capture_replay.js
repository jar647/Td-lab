'use strict';
// Server-only replay. The trusted snapshot must be issued and timestamped by the
// backend before tipoff; the browser never chooses the model, seed or version.
// This module does not write to the trusted forecast ledger.
const {spawnSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const engine=require('./game_odds_engine');
const RUNS=100000;
function canonical(x){if(Array.isArray(x))return x.map(canonical);if(x&&typeof x==='object')return Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])]));return x;}
function fingerprint(value){
 return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
}
function forecast(result){
 if(result?.runCount!==RUNS||result?.detailedGameCount!==RUNS||result?.audit?.passed!==true)throw Error('Full simulation integrity required');
 const p=result.simulated;
 if(!p||![p.home,p.away,p.homeWin,p.awayWin,p.tie].every(Number.isFinite)||[p.homeWin,p.awayWin,p.tie].some(x=>x<0||x>1)||Math.abs(p.homeWin+p.awayWin+p.tie-1)>1e-8)throw Error('Invalid forecast');
 return {home:p.home,away:p.away,margin:Number((p.home-p.away).toFixed(1)),total:Number((p.home+p.away).toFixed(1)),probabilities:{home:p.homeWin,away:p.awayWin,tie:p.tie},margin_interval:p.margin??null,total_interval:p.total??null};
}
function verify({issued,submission,engineVersion,replay=runIsolated}){
 if(!issued||!submission||issued.engineVersion!==engineVersion||issued.id!==submission.ticketId||!Number.isInteger(issued.seed)||issued.seed<1||issued.seed>2147483647)throw Error('Invalid trusted ticket or model version');
 const at=Date.parse(issued.issuedAt),submitted=Date.parse(submission.receivedAt),start=Date.parse(issued.startsAt);
 if(![at,submitted,start].every(Number.isFinite)||!(at<=submitted&&submitted<start))throw Error('Not a pregame submission');
 if(fingerprint(issued.model)!==issued.modelHash)throw Error('Trusted snapshot hash mismatch');
 const actual=forecast(replay(issued));
 if(fingerprint(actual)!==fingerprint(submission.forecast))throw Error('Replay mismatch');
 return {verified:true,ticketId:issued.id,forecast:actual,modelHash:issued.modelHash,engineVersion,seed:issued.seed,receivedAt:submission.receivedAt};
}
function runIsolated(ticket){
 const child=spawnSync(process.execPath,[__filename,'--worker'],{input:JSON.stringify(ticket),encoding:'utf8',timeout:120000,maxBuffer:4*1024*1024});
 if(child.error||child.status!==0)throw Error('Isolated full-scale replay failed');
 return JSON.parse(child.stdout);
}
if(require.main===module&&process.argv[2]==='--worker'){
 const ticket=JSON.parse(require('node:fs').readFileSync(0,'utf8'));
 // Recreate the trusted pregame clock only inside this isolated replay process.
 // Never use this clock override in live inference or to permit a late capture.
 Date.now=()=>Date.parse(ticket.issuedAt);
 const snapshot=canonical(ticket.model);
 const model=snapshot.deferredPilot?engine.completeNBA(snapshot):snapshot;
 const result=engine.simulate(model,{},RUNS,ticket.seed);
 process.stdout.write(JSON.stringify({runCount:result.runCount,detailedGameCount:result.detailedGameCount,audit:result.audit,simulated:result.simulated}));
}
module.exports={fingerprint,forecast,verify,runIsolated};

