'use strict';
function nflResearchModule(){
 const book=require('./nfl_book_review');
 const markets=new Set(['passYards','rushYards','rushRecYards','recYards','receptions']);
 const finite=x=>typeof x==='number'&&Number.isFinite(x),mean=a=>a.length?a.reduce((s,x)=>s+x,0)/a.length:null;
 function capture(fixture,candidates,sim,picks,version,now,eligible){
  const rows=[],coverage={evaluated:0,held:0,missingExactSimulation:0,duplicates:0,captured:0};
  const gameId=String(fixture?.game_id||''),startsAt=fixture?.kickoff_at,count=sim?.count;
  if(!gameId||!version||!(Date.parse(startsAt)>now)||!Number.isInteger(count)||count<1000||count>100000||!Array.isArray(sim.markets))return {rows,coverage};
  const exact=new Map(),duplicate=new Set();
  for(const m of sim.markets){const key=JSON.stringify([String(m.id),m.market,m.line]);if(exact.has(key))duplicate.add(key);else exact.set(key,m);}
  const seen=new Set();
  for(const c of candidates||[]){
   coverage.evaluated++;
   if(!eligible(c,now)||String(c.fixture?.game_id)!==gameId||!markets.has(c.market)||!['at_least','under'].includes(c.side)||!(c.side==='under'?Number.isSafeInteger(c.line*2):Number.isSafeInteger(c.line))||c.line<=0){coverage.held++;continue;}
   const playerId=String(c.p.player_id),key=JSON.stringify([playerId,c.market,c.line]);
   let m=exact.get(key);
   if(c.side==='under'){
    const bins=(sim.settlements||[]).filter(x=>String(x.id)===playerId&&x.market===c.market&&x.count===count);
    const settled=bins.length===1?book.settleLine(bins[0],c.line,'under'):null;
    m=settled?{scenarioRate:settled.winRate,pushRate:settled.pushRate,modeledMean:bins[0].bins.reduce((sum,[v,n])=>sum+v*n,0)/count}:null;
   }
   if(!m||c.side==='at_least'&&duplicate.has(key)||!finite(m.scenarioRate)||m.scenarioRate<0||m.scenarioRate>1||!finite(c.scenarioRate)||Math.abs(m.scenarioRate-c.scenarioRate)>1e-9||!finite(m.modeledMean)||m.modeledMean<0){coverage.missingExactSimulation++;continue;}
   const id=JSON.stringify(['NFL',gameId,playerId,c.market,c.side,c.line,version,count]);
   if(seen.has(id)){coverage.duplicates++;continue;}seen.add(id);
   const issued=picks.find(p=>p.sport==='NFL'&&String(p.gameId)===gameId&&String(p.playerId)===playerId&&p.market===c.market&&p.side===c.side&&p.line===c.line);
   rows.push({id,sport:'NFL',board:'NFL candidate research',gameId,playerId,player:c.p.player,team:c.p.team,market:c.market,side:c.side,line:c.line,startsAt,capturedAt:new Date(now).toISOString(),modelVersion:version,label:(c.p.player||playerId)+' '+(c.side==='under'?'UNDER '+c.line:c.line+'+')+' '+c.market,issuedBoard:issued?.board||null,eligible:true,reviewRequired:false,score:c.researchScore,scoreKind:'NFL matchup score /100',probability:m.scenarioRate,pushProbability:m.pushRate??0,simulationDraws:count,projection:m.modeledMean,outcome:{status:'pending'}});
  }
  coverage.captured=rows.length;return {rows,coverage};
 }
 function summarize(state,coverage,now){
  const rows=state.rows||[],groups=new Map(),unique=new Map();
  for(const r of rows){const k=JSON.stringify([r.modelVersion,r.market,r.issuedBoard?'issued':'unissued',r.simulationDraws,r.side]);if(!groups.has(k))groups.set(k,[]);groups.get(k).push(r);if(['win','loss','push'].includes(r.outcome?.status)&&finite(r.outcome.actual)){const p=JSON.stringify([r.gameId,r.playerId,r.market,r.modelVersion,r.simulationDraws]);if(!unique.has(p))unique.set(p,r);}}
  const projections=new Map();for(const r of unique.values()){const k=JSON.stringify([r.modelVersion,r.market,r.simulationDraws]);if(!projections.has(k))projections.set(k,[]);projections.get(k).push(r);}
  return {schema:1,generatedAt:new Date(now).toISOString(),mode:'RESEARCH_ONLY',tracked:rows.length,issued:rows.filter(r=>r.issuedBoard).length,unissued:rows.filter(r=>!r.issuedBoard).length,settled:rows.filter(r=>['win','loss','push'].includes(r.outcome?.status)).length,coverage,groups:[...groups].map(([key,list])=>{const s=list.filter(r=>['win','loss','push'].includes(r.outcome?.status));return {key,tracked:list.length,settled:s.length,games:new Set(s.map(r=>r.gameId)).size,meanEstimate:mean(s.map(r=>r.probability)),observedWinFrequency:mean(s.map(r=>Number(r.outcome.status==='win'))),brier:mean(s.map(r=>(r.probability-Number(r.outcome.status==='win'))**2))};}),projectionGroups:[...projections].map(([key,list])=>({key,n:list.length,mae:mean(list.map(r=>Math.abs(r.projection-r.outcome.actual))),bias:mean(list.map(r=>r.projection-r.outcome.actual)),rmse:Math.sqrt(mean(list.map(r=>(r.projection-r.outcome.actual)**2)))})),limits:['Eligible default standard-market candidates only, including unissued lines. Not user bets or all rejected players.','No TD or unsupported markets; no alternate cap applied to this candidate inventory.','Exact simulation frequency and draw count, not a calibrated probability or price.','Projection error deduplicated by player/game/market/model/draw count; related lines are not independent.']};
 }
 return {capture,summarize};
}
module.exports=nflResearchModule();
