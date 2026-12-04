/* Paired walk-forward prop projection diagnostic; no target-game inputs. */
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),engine=require('../nba_possession_engine');
const HOUR=3600000,markets={points:['PTS'],rebounds:['REB'],assists:['AST'],pr:['PTS','REB'],pa:['PTS','AST'],ra:['REB','AST'],pra:['PTS','REB','AST']};
const fields={PTS:'points',REB:'rebounds',AST:'assists'};
const mean=a=>a.length?a.reduce((s,x)=>s+x,0)/a.length:null;
const minutes=p=>{const v=String(p?.stats?.MIN??'').split(':').map(Number);return v[0]+(v[1]||0)/60;};
const stat=(p,k)=>{const v=p?.stats?.[k];return v==null||String(v).trim()===''?NaN:Number(v);};
// Research-only alternative: use explicit prior participation evidence, not
// the target game's eventual active roster or missing historical box rows.
function participationAdjustment(model,earlier){
 for(const [team,t] of Object.entries(model.teams)){
  const games=earlier.filter(g=>g.home===team||g.away===team).slice(-8);
  for(const p of t.players){
   let played=0,absent=0;
   for(const g of games){
    const matches=(g.players||[]).filter(x=>String(x.id)===String(p.id)&&x.team===team);
    if(matches.length!==1)continue;
    const x=matches[0];
    if(x.didNotPlay===true)absent++;
    else if(minutes(x)>0)played++;
   }
   if(played+absent>=5&&absent>=2)p.weight*=(played+3)/(played+absent+3);
  }
  const allocated=engine.allocate(Object.fromEntries(t.players.map(p=>[p.id,p.weight])),240,engine.playerLimits(t.players));
  if(!allocated)throw Error('Research participation adjustment has unsupported rotation');
  t.minutes=allocated;
 }
 return model;
}
function audit(feed,{limit=24,runs=1000,variant='current',endOffset=0}={}){
 assert(['current','priorParticipation','ftReboundContinuation'].includes(variant));
 const finals=feed.games.filter(g=>g.status==='STATUS_FINAL'&&g.season_type===2&&Number.isFinite(Date.parse(g.date))).sort((a,b)=>Date.parse(a.date)-Date.parse(b.date));
 const end=Math.max(0,finals.length-endOffset),targets=finals.slice(Math.max(0,end-limit),end),rows=[],failures=[],rotations=[],teamTotals=[];let modeled=0,dnp=0;
 for(const actual of targets){
  const now=Date.parse(actual.date)-2*HOUR,stamp=new Date(now).toISOString();
  const earlier=finals.filter(g=>Date.parse(g.date)+4*HOUR<=now);
  const game={id:actual.id,date:actual.date,home:actual.home,away:actual.away,status:'STATUS_SCHEDULED',season_type:2};
  const safe={games:earlier,generated_at:stamp};
  assert(earlier.every(g=>Date.parse(g.date)+4*HOUR<=now&&String(g.id)!==String(game.id)));
  try{
   const common={historical:true};
   const base=engine.draws(engine.build(game,safe,{injuries:[]},{},now,common),runs,6472026);
   let propModel=engine.build(game,safe,{injuries:[]},{},now,{...common,propRecentRates:true});
   if(variant==='priorParticipation')propModel=participationAdjustment(propModel,earlier);
   const prop=engine.draws(propModel,runs,6472026,{collectPlayerOutcomes:true,playerWorkloadVariation:true,...(variant==='ftReboundContinuation'?{researchDistribution:{continueAfterFTRebound:true}}:{})});
   modeled++;
   for(const team of [game.home,game.away]){
    const actualActive=(actual.players||[]).filter(x=>x.team===team&&!x.didNotPlay&&minutes(x)>0),predicted=prop.players.filter(x=>x.team===team);
    const activeIds=new Set(actualActive.map(x=>String(x.id))),predictedIds=new Set(predicted.map(x=>String(x.id)));
    rotations.push({inactiveAllocatedMinutes:predicted.filter(x=>!activeIds.has(String(x.id))).reduce((sum,x)=>sum+x.minutes,0),unmodeledActiveMinutes:actualActive.filter(x=>!predictedIds.has(String(x.id))).reduce((sum,x)=>sum+minutes(x),0),modeledMinutes:predicted.reduce((sum,x)=>sum+x.minutes,0),actualMinutes:actualActive.reduce((sum,x)=>sum+minutes(x),0)});
    for(const [market,key] of [['points','PTS'],['rebounds','REB'],['assists','AST']]){
     const values=actualActive.map(x=>stat(x,key));if(values.length&&values.every(Number.isFinite))teamTotals.push({market,projection:predicted.reduce((sum,x)=>sum+x[market],0),actual:values.reduce((sum,x)=>sum+x,0)});
    }
   }
   const baseline=new Map(base.players.map(p=>[String(p.id),p]));
   for(const p of prop.players){
    const b=baseline.get(String(p.id));if(!b||b.team!==p.team)continue;
    const observed=actual.players?.find(x=>String(x.id)===String(p.id)&&x.team===p.team);
    if(!observed||observed.didNotPlay||!(minutes(observed)>0)){dnp++;continue;}
    const prior=earlier.slice().reverse().flatMap(g=>(g.players||[]).filter(x=>String(x.id)===String(p.id)&&x.team===p.team&&!x.didNotPlay&&minutes(x)>0)).slice(0,5);
    if(prior.length<3)continue;
    for(const [market,keys] of Object.entries(markets)){
     const values=keys.map(k=>stat(observed,k)),previous=prior.map(x=>keys.map(k=>stat(x,k))).filter(xs=>xs.every(Number.isFinite)).map(xs=>xs.reduce((a,b)=>a+b,0));
     const ks=keys.map(k=>fields[k]),ps=ks.map(k=>p[k]),bs=ks.map(k=>b[k]);
     if(!values.every(Number.isFinite)||previous.length<3||!ps.every(Number.isFinite)||!bs.every(Number.isFinite))continue;
     const truth=values.reduce((a,b)=>a+b,0),projection=ps.reduce((a,b)=>a+b,0),baseProjection=bs.reduce((a,b)=>a+b,0);
     const samples=prop.playerOutcomes?.[p.id];
     if(!ks.every(k=>Array.isArray(samples?.[k])&&samples[k].length===runs))continue;
     const recent=mean(previous),line=Math.floor(recent)+.5;
     let wins=0;for(let i=0;i<runs;i++)if(ks.reduce((s,k)=>s+samples[k][i],0)>line)wins++;
     // Ex-post error decomposition, never used to build a projection. Holding
     // the model's production per minute fixed isolates the minute error.
     const actualMinutes=minutes(observed),projectedMinutes=p.minutes;
     const minuteEffect=projectedMinutes>0?(projectedMinutes-actualMinutes)*projection/projectedMinutes:null;
     const rateEffect=minuteEffect===null?null:projection-truth-minuteEffect;
     rows.push({market,gameId:String(game.id),playerId:String(p.id),actual:truth,projection,baseProjection,recent,frequency:wins/runs,hit:Number(truth>line),actualMinutes,projectedMinutes,minuteEffect,rateEffect});
    }
   }
  }catch(e){failures.push({gameId:String(game.id),reason:e.message});}
 }
 function summarize(xs){
  const valid=xs.filter(r=>Number.isFinite(r.minuteEffect)&&Number.isFinite(r.rateEffect));
  return {observations:xs.length,meanProjectedMinutes:mean(xs.map(r=>r.projectedMinutes)),meanActualMinutes:mean(xs.map(r=>r.actualMinutes)),propBias:mean(xs.map(r=>r.projection-r.actual)),minuteEffect:mean(valid.map(r=>r.minuteEffect)),rateEffect:mean(valid.map(r=>r.rateEffect)),mae:mean(xs.map(r=>Math.abs(r.projection-r.actual))),recentMAE:mean(xs.map(r=>Math.abs(r.recent-r.actual))),meanFrequency:mean(xs.map(r=>r.frequency)),observedClearRate:mean(xs.map(r=>r.hit))};
 }
 const metrics={},roleCohorts={};for(const market of Object.keys(markets)){
  const xs=rows.filter(r=>r.market===market);
  roleCohorts[market]={projectedUnder20:summarize(xs.filter(r=>r.projectedMinutes<20)),projected20to29:summarize(xs.filter(r=>r.projectedMinutes>=20&&r.projectedMinutes<30)),projected30Plus:summarize(xs.filter(r=>r.projectedMinutes>=30))};
  metrics[market]={observations:xs.length,propMAE:mean(xs.map(r=>Math.abs(r.projection-r.actual))),baseMAE:mean(xs.map(r=>Math.abs(r.baseProjection-r.actual))),recentMAE:mean(xs.map(r=>Math.abs(r.recent-r.actual))),propBias:mean(xs.map(r=>r.projection-r.actual)),syntheticLineBrier:mean(xs.map(r=>(r.frequency-r.hit)**2)),meanFrequency:mean(xs.map(r=>r.frequency)),observedClearRate:mean(xs.map(r=>r.hit))};
 }
 const rotationDiagnostics={teams:rotations.length,meanInactiveAllocatedMinutes:mean(rotations.map(r=>r.inactiveAllocatedMinutes)),meanUnmodeledActiveMinutes:mean(rotations.map(r=>r.unmodeledActiveMinutes)),meanModeledMinutes:mean(rotations.map(r=>r.modeledMinutes)),meanActualMinutes:mean(rotations.map(r=>r.actualMinutes))};
 const teamDiagnostics=Object.fromEntries(['points','rebounds','assists'].map(market=>{const xs=teamTotals.filter(r=>r.market===market);return [market,{teams:xs.length,projected:mean(xs.map(r=>r.projection)),actual:mean(xs.map(r=>r.actual)),bias:mean(xs.map(r=>r.projection-r.actual))}]}));
 const cohortHash=require('node:crypto').createHash('sha256').update(JSON.stringify(rows.map(r=>[r.gameId,r.playerId,r.market,r.actual,r.recent]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))))).digest('hex');
 return {variant,endOffset,cohortHash,targetGameIds:targets.map(g=>String(g.id)),targetGames:targets.length,modeledGames:modeled,activeMarketObservations:rows.length,ungradedInactivePlayers:dnp,runs,metrics,rotationDiagnostics,teamDiagnostics,roleCohorts,failures,validatedForBetting:false,limitations:'Retrospective paired diagnostic; historical availability and tracking unavailable. Tests historical role/rate and workload path only; not live selection, price edge, or teammate absence accuracy. Synthetic lines are not book quotes.'};
}
if(require.main===module){
 const feed=JSON.parse(fs.readFileSync(require('node:path').join(__dirname,'../data/nba_games.json'),'utf8')),report=audit(feed);
 console.log(JSON.stringify(report,null,2));
 assert(report.modeledGames>0&&report.activeMarketObservations>0,'No usable prior-only prop observations; audit cannot certify coverage.');
 // Two disjoint chronological blocks. The earlier block is a secondary
 // retrospective robustness check, NOT an independent future holdout.
 const earlier=audit(feed,{endOffset:24});
 assert(earlier.targetGames===24&&earlier.modeledGames>0&&earlier.activeMarketObservations>0,'Secondary historical cohort unavailable');
 assert(!earlier.targetGameIds.some(id=>report.targetGameIds.includes(id)),'Historical cohorts must be disjoint');
 const compare=(base,candidate)=>{
  const comparable=base.cohortHash===candidate.cohortHash&&base.modeledGames===candidate.modeledGames&&base.failures.length===0&&candidate.failures.length===0;
  const markets=Object.fromEntries(Object.keys(base.metrics).map(k=>{const b=base.metrics[k],c=candidate.metrics[k];return [k,{observations:b.observations,maeDelta:c.propMAE-b.propMAE,absoluteBiasDelta:Math.abs(c.propBias)-Math.abs(b.propBias),brierDelta:c.syntheticLineBrier-b.syntheticLineBrier}]}));
  return {comparable,markets,rotation:candidate.rotationDiagnostics,teams:candidate.teamDiagnostics};
 };
 for(const variant of ['priorParticipation','ftReboundContinuation']){
  const recent=audit(feed,{variant}),secondary=audit(feed,{variant,endOffset:24});
  const blocks={recent:compare(report,recent),earlier:compare(earlier,secondary)};
  const nonRegression=Object.values(blocks).every(b=>b.comparable&&Object.values(b.markets).every(m=>m.observations>0&&m.maeDelta<=0&&m.brierDelta<=0));
  console.log('PROP_RESEARCH_VARIANT '+JSON.stringify({variant,comparable:blocks.recent.comparable&&blocks.earlier.comparable,rotation:recent.rotationDiagnostics,teams:recent.teamDiagnostics,markets:recent.metrics,blocks,nonRegression,productionApproved:false,limitations:'Two retrospective blocks; no historical availability or executable odds. No production promotion without separate prospective validation.'}));
 }
}
module.exports={audit,participationAdjustment};
