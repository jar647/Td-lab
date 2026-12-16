'use strict';
const fs=require('node:fs');
const {gradeTicket,groupKey,gradeLeg}=require('../game_parlay');

function summarize(rows){
 const n=rows.length;
 const realized=rows.filter(r=>r.units!==null);
 return {settled:n,allWin:rows.filter(r=>r.allWin).length,meanPredicted:n?rows.reduce((sum,r)=>sum+r.p,0)/n:null,
  brier:n?rows.reduce((sum,r)=>sum+(r.p-Number(r.allWin))**2,0)/n:null,
  pricedSettled:realized.length,netUnits:realized.length?realized.reduce((sum,r)=>sum+r.units,0):null};
}

function audit(ledger){
 const sources={NFL:'game_score_results',NBA:'nba_games'};
 if(!ledger||ledger.version!==1||!sources[ledger.sport]||sources[ledger.sport]!==ledger.resultSource||
    !Number.isSafeInteger(ledger.exportedAt)||!Array.isArray(ledger.tickets)||!ledger.finals||
    Array.isArray(ledger.finals))throw Error('Invalid ledger export');
 const finals=new Map(Object.entries(ledger.finals));
 for(const [id,score] of finals)if(!id||!Array.isArray(score)||score.length!==2||
    score.some(x=>!Number.isSafeInteger(x)||x<0))throw Error('Invalid final score');
 const rows=[],seen=new Set(),markets={ML:[],ATS:[],TOTAL:[]};
 let pending=0,duplicates=0;
 const ordered=[...ledger.tickets].sort((a,b)=>a.createdAt-b.createdAt);
 for(const ticket of ordered){
  if(ticket.sport!==ledger.sport||!Number.isSafeInteger(ticket.createdAt)||ticket.createdAt>ledger.exportedAt||
     !Array.isArray(ticket.legs)||ticket.legs.length<2||ticket.legs.length>5||!Number.isFinite(ticket.allWin)||
     ticket.allWin<0||ticket.allWin>1)throw Error('Invalid pregame record');
  for(const l of ticket.legs){
   const kickoff=Date.parse(l.kickoff);
   if(!Number.isFinite(kickoff)||ticket.createdAt>=kickoff)throw Error('Post-start or untimestamped record');
   if(finals.has(l.gameId)&&kickoff>=ledger.exportedAt)throw Error('Final score before scheduled kickoff');
   if(!Number.isFinite(l.win)||l.win<0||l.win>1)throw Error('Invalid leg probability');
   gradeLeg(l,0,0);
  }
  const key=groupKey(ticket.legs);
  if(seen.has(key)){duplicates++;continue;}
  seen.add(key);
  // For calibration, wait for all finals even if the payout is already a loss.
  // Avoid preferentially including losing tickets from still-active slates.
  if(ticket.legs.some(l=>!finals.has(l.gameId))){pending++;continue;}
  const outcome=gradeTicket(ticket,finals);
  rows.push({p:ticket.allWin,allWin:outcome.legs.every(g=>g===1),units:outcome.units});
  for(const [i,l] of ticket.legs.entries())markets[l.market].push({p:l.win,allWin:outcome.legs[i]===1,units:null});
 }
 return {status:'AUDIT_ONLY',sport:ledger.sport,stored:ordered.length,duplicateSelections:duplicates,pending,
  tickets:summarize(rows),legs:Object.fromEntries(Object.entries(markets).map(([market,outcomes])=>[market,summarize(outcomes)])),
  limitations:['Browser exports are user-held records and are not independently timestamped.',
   'Retains the earliest exact selection. Overlapping tickets and legs may still be dependent.',
   'Descriptive results only. No calibration adjustment or deployment approval.']};
}

if(require.main===module){
 const ledger=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
 console.log(JSON.stringify(audit(ledger),null,2));
}
module.exports={audit};
