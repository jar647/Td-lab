'use strict';
function candidates(game,analysis,issued,version,now){
 const finite=x=>typeof x==='number'&&Number.isFinite(x);
 const canonical=x=>({pr:'points_rebounds',pa:'points_assists',ra:'rebounds_assists','Points + Rebounds':'points_rebounds','Points + Assists':'points_assists','Rebounds + Assists':'rebounds_assists','Steals + Blocks':'stocks',PRA:'pra'}[x]||x);
 const out=[],seen=new Set(),coverage={rows:0,missingLine:0,missingSamples:0,duplicate:0};
 if(!game?.id||!Number.isFinite(Date.parse(game.date))||Date.parse(game.date)<=now||analysis.reason)return {rows:out,coverage};
 for(const r of analysis.rows||[]){
  coverage.rows++;
  if(!r.playerId||!r.team||!['over','under'].includes(r.side)||!r.market||!finite(r.forecast)){coverage.missingSamples++;continue;}
  const market=canonical(r.market);
  const same=(p)=>String(p.gameId)===String(game.id)&&String(p.playerId)===String(r.playerId)&&canonical(p.market)===market&&(p.side==='at_least'?'over':p.side)===r.side;
  const selected=issued.filter(same);
  const lines=selected.length?selected.map(p=>({line:p.line,side:p.side,board:p.board,policy:'issued_exact_line'})):[{line:r.selectedLineEvidence?.line,side:r.side,board:null,policy:r.selectedLineEvidence?.policy||null}];
  // Capture only an actual line from the pregame producer, never a fabricated replacement.
  if(!lines.some(l=>finite(l.line))){coverage.missingLine++;continue;}
  if(!Array.isArray(r.samples)||!r.samples.length||!r.samples.every(x=>finite(x)&&x>=0)){coverage.missingSamples++;continue;}
  for(const l of lines){
   if(!finite(l.line))continue;
   const key=JSON.stringify([String(game.id),String(r.playerId),market,l.side,l.line,version]);
   if(seen.has(key)){coverage.duplicate++;continue;}seen.add(key);
   let wins=0,pushes=0;for(const value of r.samples){if(l.side==='under'?value<l.line:l.side==='at_least'?value>=l.line:value>l.line)wins++;else if(l.side!=='at_least'&&value===l.line)pushes++;}
   out.push({id:key,sport:'NBA',board:'NBA candidate research',gameId:String(game.id),playerId:String(r.playerId),player:r.name,team:r.team,market,side:l.side,line:l.line,startsAt:game.date,capturedAt:new Date(now).toISOString(),modelVersion:version,label:(r.name||r.playerId)+' '+l.side+' '+l.line+' '+market,issuedBoard:l.board,eligible:r.eligible===true,reviewRequired:r.reviewRequired===true,score:finite(r.matchupRating?.score)?r.matchupRating.score:null,scoreKind:'Matchup score /100',probability:wins/r.samples.length,pushProbability:pushes/r.samples.length,simulationDraws:r.samples.length,projection:r.forecast,projectedMinutes:finite(r.minutes)?r.minutes:null,linePolicy:l.policy,outcome:{status:'pending'}});
  }
 }
 return {rows:out,coverage};
}
function update(previous, incoming, data, gradeOne, now) {
 const seen=new Map((previous?.rows||[]).map(r=>[r.id,r]));
 for(const r of incoming){if(!seen.has(r.id)&&Date.parse(r.capturedAt)<=now&&Date.parse(r.capturedAt)<Date.parse(r.startsAt)&&Date.parse(r.startsAt)>now)seen.set(r.id,r);}
 return {schema:1,rows:[...seen.values()].map(r=>{
  const outcome=gradeOne(r,data,now);
  // A rolling result feed can drop earlier finals. Keep the last verified outcome.
  const terminal=['win','loss','push','void'],preserve=terminal.includes(r.outcome?.status)&&!terminal.includes(outcome.status);
  return {...r,outcome:preserve?r.outcome:{...outcome,checkedAt:new Date(now).toISOString()}};
 })};
}
function summarize(state,coverage,now){
 const rows=state.rows||[],finite=x=>typeof x==='number'&&Number.isFinite(x),mean=v=>v.length?v.reduce((s,x)=>s+x,0)/v.length:null;
 const groups=new Map();
 for(const r of rows){const key=JSON.stringify([r.modelVersion,r.market,r.side,r.issuedBoard?'issued':'not issued',r.simulationDraws]);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(r);}
 const scored=rows.filter(r=>['win','loss','push'].includes(r.outcome?.status)&&finite(r.outcome.actual));
 const unique=new Map();for(const r of scored){const key=JSON.stringify([r.gameId,r.playerId,r.market,r.modelVersion,r.simulationDraws]);if(!unique.has(key))unique.set(key,r);}
 const projectionGroups=new Map();for(const r of unique.values()){const key=JSON.stringify([r.modelVersion,r.market,r.simulationDraws]);if(!projectionGroups.has(key))projectionGroups.set(key,[]);projectionGroups.get(key).push(r);}
 return {schema:1,generatedAt:new Date(now).toISOString(),mode:'RESEARCH_ONLY',tracked:rows.length,issued:rows.filter(r=>r.issuedBoard).length,unissued:rows.filter(r=>!r.issuedBoard).length,settled:scored.length,coverage,groups:[...groups].map(([key,list])=>{const settled=list.filter(r=>['win','loss','push'].includes(r.outcome?.status));const win=r=>Number(r.outcome.status==='win');return {key,tracked:list.length,settled:settled.length,games:new Set(settled.map(r=>r.gameId)).size,meanEstimate:mean(settled.map(r=>r.probability)),observedWinFrequency:mean(settled.map(win)),brier:mean(settled.map(r=>(r.probability-win(r))**2)),pushes:settled.filter(r=>r.outcome.status==='push').length};}),projectionGroups:[...projectionGroups].map(([key,list])=>({key,n:list.length,mae:mean(list.map(r=>Math.abs(r.projection-r.outcome.actual))),bias:mean(list.map(r=>r.projection-r.outcome.actual)),rmse:Math.sqrt(mean(list.map(r=>(r.projection-r.outcome.actual)**2)))})),limits:['Research rows are not public recommendations or wagers.','Only evaluated rows with valid simulation samples and an actual pregame line are captured; missing lines and samples are counted.','Win frequency includes pushes as non-wins; this is not sportsbook break-even probability.','Draw count is recorded; the existing scheduled game-first producer defaults to 1,000 draws, not the interactive 100,000 run.','Multiple related lines and directions are not independent. Projection errors deduplicate by game, player, market, model and draw count.']};
}
module.exports={candidates,update,summarize};
