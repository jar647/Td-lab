'use strict';
// Paired prospective comparison. The caller supplies frozen pregame forecasts
// and a separate export of verified results after the holdout closes.
const fs=require('node:fs');
const {groupKey,gradeLeg}=require('../game_parlay');
const WEEK=7*86400000;
const MONDAY=4*86400000; // 1970-01-05 UTC
const week=t=>Math.floor((t-MONDAY)/WEEK);
const clock=(value,label)=>{
 const t=typeof value==='string'&&value.endsWith('Z')?Date.parse(value):NaN;
 if(!Number.isFinite(t))throw Error('Invalid UTC '+label);
 return t;
};
const hash=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const probability=x=>Number.isFinite(x)&&x>=0&&x<=1;
const logloss=(p,y)=>-Math.log(Math.max(1e-6,y?p:1-p));

function comparison(plan,rows,results){
 if(!['NFL','NBA'].includes(plan.sport)||!hash(plan.incumbent)||!hash(plan.challenger)||
    plan.incumbent===plan.challenger)throw Error('Distinct frozen model hashes are required');
 const frozen=clock(plan.frozenAt,'freeze timestamp'),start=clock(plan.start,'holdout start'),end=clock(plan.end,'holdout end');
 if(!(frozen<start&&start<end))throw Error('Freeze the models before opening the holdout');
 if(results.sport!==plan.sport||results.source!==(plan.sport==='NFL'?'game_score_results':'nba_games')||
    clock(results.observedAt,'results timestamp')<end||!results.finals||Array.isArray(results.finals))
  throw Error('Verified sport results must be captured after the holdout closes');
 if(!Array.isArray(rows))throw Error('Forecast rows are required');
 const blocks=new Map(),seen=new Set(),kickoffs=new Map();
 let eligible=0,pending=0,observed=0,size=0,incumbentBrier=0,challengerBrier=0,incumbentLog=0,challengerLog=0;
 for(const row of rows){
  const capture=clock(row.capturedAt,'pregame capture');
  if(capture<frozen||capture>=end||row.sport!==plan.sport||row.incumbentModel!==plan.incumbent||row.challengerModel!==plan.challenger||
     !probability(row.incumbent)||!probability(row.challenger)||!Array.isArray(row.legs)||row.legs.length<2||row.legs.length>5)
   throw Error('Forecast does not match the frozen comparison');
  const key=groupKey(row.legs);
  if(seen.has(key))throw Error('Duplicate comparison ticket');
  seen.add(key);
  const groups=new Map(),schedule=[];
  for(const l of row.legs){
   gradeLeg(l,0,0);
   const kickoff=clock(l.kickoff,'kickoff');
   if(kickoff<start||kickoff>=end||capture>=kickoff)throw Error('Ticket is outside the holdout or was captured after kickoff');
   if(kickoffs.has(l.gameId)&&kickoffs.get(l.gameId)!==kickoff)throw Error('Conflicting kickoff for game');
   kickoffs.set(l.gameId,kickoff);
   const group=groups.get(l.gameId)||{kickoff,kinds:new Set()};
   const kind=l.market==='TOTAL'?'total':'side';
   if(group.kinds.has(kind))throw Error('Redundant or contradictory ticket');
   group.kinds.add(kind);groups.set(l.gameId,group);schedule.push(kickoff);
  }
  if(week(Math.min(...schedule))!==week(Math.max(...schedule)))throw Error('Holdout tickets must fit within one UTC week');
  eligible++;
  const scores=row.legs.map(l=>Object.hasOwn(results.finals,l.gameId)?results.finals[l.gameId]:null);
  if(scores.includes(null)){pending++;continue;}
  for(const f of scores)if(!Array.isArray(f)||f.length!==2||f.some(v=>!Number.isSafeInteger(v)||v<0))throw Error('Invalid verified final score');
  const won=Number(row.legs.every((l,i)=>gradeLeg(l,...scores[i])===1));
  const base=(row.incumbent-won)**2,next=(row.challenger-won)**2;
  const baseLog=logloss(row.incumbent,won),nextLog=logloss(row.challenger,won);
  incumbentBrier+=base;challengerBrier+=next;incumbentLog+=baseLog;challengerLog+=nextLog;
  observed+=won;size++;
  const id=week(Math.min(...schedule)),b=blocks.get(id)||{brier:0,logloss:0,n:0};
  b.brier+=next-base;b.logloss+=nextLog-baseLog;b.n++;blocks.set(id,b);
 }
 const aggregate=(p,q)=>({incumbent:size?p/size:null,challenger:size?q/size:null,delta:size?(q-p)/size:null});
 const brier=aggregate(incumbentBrier,challengerBrier),log=aggregate(incumbentLog,challengerLog);
 const minTickets=100,minWeeks=12;
 let status='INSUFFICIENT_HOLDOUT';
 if(size>=minTickets&&blocks.size>=minWeeks&&pending===0){
  const weekly=[...blocks.values()];
  let state=6472026;
  const random=()=>{state=(Math.imul(1664525,state)+1013904223)>>>0;return state/4294967296;};
  const bs=[],ls=[];
  for(let sample=0;sample<4000;sample++){
   let sumB=0,sumL=0,n=0;
   for(let i=0;i<weekly.length;i++){
    const block=weekly[Math.floor(random()*weekly.length)];
    sumB+=block.brier;sumL+=block.logloss;n+=block.n;
   }
   bs.push(sumB/n);ls.push(sumL/n);
  }
  const interval=values=>{values.sort((a,b)=>a-b);return [values[100],values[3899]];};
  brier.weekly95=interval(bs);log.weekly95=interval(ls);
  status=brier.weekly95[1]<0&&log.weekly95[1]<0?'IMPROVEMENT_FOR_REVIEW':'NO_DEMONSTRATED_IMPROVEMENT';
 }
 return {status,sport:plan.sport,eligible,settled:size,pending,weeks:blocks.size,allWin:observed,
  minimum:{tickets:minTickets,weeks:minWeeks},brier,logLoss:log,
  limitations:['Matching frozen selections only. This evaluates probability forecasts and does not approve selection-policy or payout changes.',
   'The complete eligible forecast stream, UTC capture times and model hashes require independently verifiable provenance.',
   'One-sided promotion requires both paired 95% intervals to favor the challenger. This report never changes a model or publishes picks.']};
}
if(require.main===module){
 const [plan,forecasts,results]=process.argv.slice(2).map(p=>JSON.parse(fs.readFileSync(p,'utf8')));
 console.log(JSON.stringify(comparison(plan,forecasts,results),null,2));
}
module.exports={comparison};
