'use strict';
const validation=require('./parlay_validation_gates');
function experimentModule(){
 const CONFIGS=Object.freeze({
  control:Object.freeze({simulation:.40,matchup:.30,stability:.15,consistency:.10,reliability:.05}),
  a:Object.freeze({simulation:.50,matchup:.20,stability:.15,consistency:.05,reliability:.10}),
  b:Object.freeze({simulation:.55,matchup:.20,stability:.15,consistency:0,reliability:.10})
 });
 function run(parlay,learning,rows,{scope,mode,count,version,now}){
  const tickets=[],coverage=[];
  for(const [variant,weights] of Object.entries(CONFIGS)){
   const draft=parlay.generate(rows,{count,mode:mode==='same'?'sgp':'cross_game',gameId:mode==='same'?scope:undefined,now,weights});
   const t=learning.nbaDraft(draft,{scope,mode,version:version+'-weights-'+variant+'-v1',now});
   if(t)tickets.push(t);
   coverage.push({sport:'NBA',algorithm:'weights-'+variant,scope,mode,count,captured:!!t,reason:draft.reason});
  }
  return {tickets,coverage};
 }
 const settled=t=>['win','loss','push'].includes(t.outcome?.status);
 const mean=a=>a.length?a.reduce((s,x)=>s+x,0)/a.length:null;
 const win=t=>Number(t.outcome.status==='win');
 const brier=t=>(t.jointProbability-win(t))**2;
 const ll=t=>{const p=Math.max(.001,Math.min(.999,t.jointProbability));return -(win(t)*Math.log(p)+(1-win(t))*Math.log(1-p));};
 function variant(t){
  const nba=/^(nba-ticket-.+)-weights-(control|a|b)-v1$/.exec(t.version||'');
  if(t.sport==='NBA'&&nba)return {family:nba[1],arm:nba[2]};
  const nfl=/^(nfl-ticket-.+)-beam-([a-f0-9]+)$/.exec(t.version||'');
  if(t.sport==='NFL'&&nfl)return {family:nfl[1],arm:'beam-'+nfl[2]};
  if(t.sport==='NFL'&&/^nfl-ticket-[a-f0-9]+$/.test(t.version||''))return {family:t.version,arm:'control'};
  return null;
 }
 function signature(t){return JSON.stringify([t.sport,t.mode,t.scope,t.legCount,t.capturedAt,t.groups.map(g=>g.count).sort((a,b)=>a-b)]);}
 function interval(pairs,metric){
  const days=new Map();
  for(const p of pairs){if(!days.has(p.control.day))days.set(p.control.day,[]);days.get(p.control.day).push(metric(p));}
  if(days.size<20)return null;
  const values=[...days.values()].map(mean);let seed=6213821;
  const rand=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  const samples=Array.from({length:1000},()=>mean(values.map(()=>values[Math.floor(rand()*values.length)]))).sort((a,b)=>a-b);
  return [samples[24],samples[974]];
 }
 function summarize(tickets,now){
  const slots=new Map(),groups=new Map();
  for(const t of tickets){
   const v=variant(t);if(!v||!Array.isArray(t.groups)||!Number.isFinite(t.jointProbability)||!t.scope||!t.capturedAt)continue;
   const key=JSON.stringify([v.family,signature(t)]);
   if(!slots.has(key))slots.set(key,{family:v.family,arms:new Map()});
   const arms=slots.get(key).arms;
   if(arms.has(v.arm))throw Error('Duplicate experiment arm in matched slot');
   arms.set(v.arm,t);
  }
  for(const {family,arms} of slots.values()){
   const control=arms.get('control');
   for(const [arm,challenger] of arms){
    if(arm==='control')continue;
    const key=JSON.stringify([challenger.sport,family,arm,challenger.mode,challenger.legCount,challenger.groups.map(g=>g.count).sort((a,b)=>a-b)]);
    if(!groups.has(key))groups.set(key,{challengerSlots:0,matched:[],unmatched:0});
    const g=groups.get(key);g.challengerSlots++;
    if(!control){g.unmatched++;continue;}
    g.matched.push({control,challenger});
   }
  }
  const controlSlots=new Map();for(const {family,arms} of slots.values()){const t=arms.get('control');if(!t)continue;const k=JSON.stringify([t.sport,family,t.mode,t.legCount,t.groups.map(g=>g.count).sort((a,b)=>a-b)]);controlSlots.set(k,(controlSlots.get(k)||0)+1);}
  const reports=[...groups].map(([key,g])=>{
   const pairs=g.matched.filter(p=>settled(p.control)&&settled(p.challenger));
   const days=new Set(pairs.map(p=>p.control.day)).size;
   const metrics=arm=>({allWin:mean(pairs.map(p=>win(p[arm]))),meanForecast:mean(pairs.map(p=>p[arm].jointProbability)),brier:mean(pairs.map(p=>brier(p[arm]))),logLoss:mean(pairs.map(p=>ll(p[arm])))});
   const control=metrics('control'),challenger=metrics('challenger');
   const sameLegs=t=>JSON.stringify(t.legs.map(l=>JSON.stringify([l.gameId,l.playerId,l.market,l.side,l.line])).sort());
   const [sport,family,arm,mode,legs,draws]=JSON.parse(key),controlCount=controlSlots.get(JSON.stringify([sport,family,mode,legs,draws]))||0;
   const distinctGames=new Set(pairs.flatMap(p=>[...p.control.legs,...p.challenger.legs].map(l=>l.gameId))).size;
   const report={key,controlSlots:controlCount,distinctGames,challengerSlots:g.challengerSlots,matched:g.matched.length,unmatched:g.unmatched,settledPairs:pairs.length,days,control,challenger,changedTickets:pairs.filter(p=>sameLegs(p.control)!==sameLegs(p.challenger)).length,winDelta:mean(pairs.map(p=>win(p.challenger)-win(p.control))),brierImprovement:mean(pairs.map(p=>brier(p.control)-brier(p.challenger))),slateWinDelta95:interval(pairs,p=>win(p.challenger)-win(p.control)),slateBrierGain95:interval(pairs,p=>brier(p.control)-brier(p.challenger)),status:'RESEARCH_ONLY'};
   return {...report,releaseGate:validation.assess(report)};
  });
  return {schema:1,generatedAt:new Date(now).toISOString(),mode:'SHADOW_ONLY',automaticPromotion:false,releaseThresholds:validation.thresholds,groups:reports,limits:['Matched exact capture timestamp, sport, model family, scope, mode, leg count and draw-count signature. Older unmatched tickets excluded from paired results.','All-win frequency measures selection outcome, Brier and log loss measure forecast quality on each algorithm’s own selected tickets. Neither establishes betting value.','Pushes are non-wins; voids and unresolved tickets excluded. Slate-block intervals require at least 20 settled dates and remain exploratory.','Only complete slots are represented in matching coverage; inspect ticket coverage for attempted and incomplete drafts. Release gate requires 100k draws, sufficient matched evidence, and independent future holdout before manual approval. No automatic promotion.']};
 }
 return {CONFIGS,run,summarize};
}
module.exports=experimentModule();
