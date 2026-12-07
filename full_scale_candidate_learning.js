'use strict';
function candidateModule(){
 const stamp=x=>typeof x==='string'&&/(Z|[+-]\d\d:\d\d)$/.test(x)?Date.parse(x):NaN;
 const finite=x=>typeof x==='number'&&Number.isFinite(x);
 const terminal=new Set(['win','loss','push','void']);
 function normalize(r,sport,now){
  if(r?.sport!==sport||!['NBA','NFL'].includes(sport)||r.simulationDraws!==100000||!r.id||!r.gameId||!r.playerId||!r.team||!r.market||!r.modelVersion||!finite(r.probability)||r.probability<0||r.probability>1||!finite(r.line)||!['over','under','at_least'].includes(r.side)||!(stamp(r.capturedAt)<=now&&now<stamp(r.startsAt)))return null;
  // A scheduled research selection is not an actual public issued recommendation.
  return {...r,id:JSON.stringify(['full-scale-v1',r.id,100000]),modelVersion:r.modelVersion+'-full-scale-v1',researchSelection:r.issuedBoard||null,issuedBoard:null,outcome:{status:'pending'}};
 }
 function restore(raw,prior,now){
  const old=new Map((prior?.rows||[]).map(r=>[r.id,r])),keys=['sport','gameId','playerId','team','market','side','line','startsAt','capturedAt','modelVersion','probability','simulationDraws','projection'];
  return {schema:1,rows:(raw?.rows||[]).map(r=>{
   const prev=old.get(r.id),out=prev?.outcome;
   if(!prev||!keys.every(k=>prev[k]===r[k])||!terminal.has(out?.status)||!(stamp(out.checkedAt)>=stamp(r.startsAt)&&stamp(out.checkedAt)<=now))return r;
   if(terminal.has(r.outcome?.status)&&stamp(r.outcome.checkedAt)>=stamp(out.checkedAt))return r;
   return {...r,outcome:out};
  })};
 }
 function summarize(state,now){
  const groups=new Map();
  for(const r of state.rows||[]){
   const key=JSON.stringify([r.sport,r.modelVersion,r.market,r.side,r.simulationDraws]);
   if(!groups.has(key))groups.set(key,[]);groups.get(key).push(r);
  }
  const mean=a=>a.length?a.reduce((s,x)=>s+x,0)/a.length:null;
  return {schema:1,mode:'SHADOW_ONLY',generatedAt:new Date(now).toISOString(),tracked:state.rows.length,groups:[...groups].map(([key,rows])=>{
   const settled=rows.filter(r=>['win','loss','push'].includes(r.outcome?.status)),unique=new Map();
   for(const r of settled)if(finite(r.projection)&&finite(r.outcome.actual)){const k=JSON.stringify([r.gameId,r.playerId,r.market]);if(!unique.has(k))unique.set(k,r);}
   const errors=[...unique.values()].map(r=>r.projection-r.outcome.actual);
   return {key,tracked:rows.length,settled:settled.length,eligible:rows.filter(r=>r.eligible===true&&!r.reviewRequired).length,meanEstimate:mean(settled.map(r=>r.probability)),actualWin:mean(settled.map(r=>Number(r.outcome.status==='win'))),brier:mean(settled.map(r=>(r.probability-Number(r.outcome.status==='win'))**2)),projectionN:errors.length,bias:mean(errors),mae:mean(errors.map(Math.abs)),rmse:errors.length?Math.sqrt(mean(errors.map(e=>e*e))):null};
  }),limits:['Dedicated 100,000-draw research only. Scheduled selections are not public issued recommendations.','Eligible candidates enter separate prospective calibration groups. Held rows are diagnostic only.','Projection errors deduplicate within each direction and group; related rows are not independent. No automatic promotion.']};
 }
 return {normalize,restore,summarize};
}
module.exports=candidateModule();
