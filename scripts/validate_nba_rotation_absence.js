/* Research only. Freeze the one attendance-weight candidate selected on
 * development games; evaluate it on the existing chronological validation fold.
 * Neither this wrapper nor its report is imported by the application. */
'use strict';
const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const engine=require('../nba_possession_engine');
const {audit}=require('./audit_nba_projections');
const {attendance}=require('./audit_nba_rotation_dilution');
const markets=['points','rebounds','assists','minutes'];
const avg=xs=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:null;
function adjust(model,prior){
 if(!model.historical)throw Error('Research wrapper requires historical mode');
 for(const [team,t] of Object.entries(model.teams)){
  const earlier=prior.filter(g=>g.home===team||g.away===team).sort((a,b)=>Date.parse(b.date)-Date.parse(a.date));
  for(const p of t.players)if(attendance(p,earlier).missed>=3)p.weight*=.5;
  t.minutes=engine.allocate(Object.fromEntries(t.players.map(p=>[p.id,p.weight])),240,engine.playerLimits(t.players));
  if(!t.minutes||Math.abs(Object.values(t.minutes).reduce((a,b)=>a+b,0)-240)>1e-6)throw Error('Unsupported candidate rotation');
 }
 return model;
}
const candidate={...engine,VERSION:engine.VERSION+'-absence-sensitivity-research',build(game,feed,injuries,rosters,now,options){
 if(!options?.historical)throw Error('Research candidate cannot run in production');
 const prior=feed.games.filter(g=>g.status==='STATUS_FINAL'&&g.season_type===2&&Date.parse(g.date)+4*3600000<=now);
 return adjust(engine.build(game,feed,injuries,rosters,now,options),prior);
}};
function compare(before,after){
 const key=r=>JSON.stringify([r.game,r.playerId,r.team,r.market]);
 const b=new Map(before.observations.map(r=>[key(r),r])),a=new Map(after.observations.map(r=>[key(r),r]));
 if(b.size!==before.observations.length||a.size!==after.observations.length)throw Error('Duplicate observations');
 const pairs=[];
 for(const [k,x] of b){const y=a.get(k);if(!y)continue;if(x.actual!==y.actual||x.active!==y.active)throw Error('Grading mismatch '+k);if(!Number.isFinite(x.prediction)||!Number.isFinite(y.prediction))throw Error('Nonfinite forecast '+k);pairs.push([x,y]);}
 function metrics(m,activeOnly){
  const rows=pairs.filter(([x])=>x.market===m&&(!activeOnly||x.active)),errors=rows.map(([x,y])=>[Math.abs(x.prediction-x.actual),Math.abs(y.prediction-y.actual)]);
  const gameErrors=new Map();
  for(let i=0;i<rows.length;i++){const id=rows[i][0].game;if(!gameErrors.has(id))gameErrors.set(id,[]);gameErrors.get(id).push(errors[i][0]-errors[i][1]);}
  const reductions=[...gameErrors.values()].map(avg),beforeMae=avg(errors.map(e=>e[0])),afterMae=avg(errors.map(e=>e[1]));
  return {observations:rows.length,games:gameErrors.size,beforeMae,afterMae,maeReduction:rows.length?beforeMae-afterMae:null,gameMeanMaeReduction:avg(reductions),beforeBias:avg(rows.map(([x])=>x.prediction-x.actual)),afterBias:avg(rows.map(([,y])=>y.prediction-y.actual))};
 }
 const active=Object.fromEntries(markets.map(m=>[m,metrics(m,true)])),allRotation=Object.fromEntries(markets.map(m=>[m,metrics(m,false)]));
 const checks={identicalCoverage:pairs.length===b.size&&pairs.length===a.size,atLeast24Games:markets.every(m=>active[m].games>=24),activeMinutesImproved:active.minutes.maeReduction>0,activeOtherMarketsNotWorse:markets.filter(m=>m!=='minutes').every(m=>active[m].observations>0&&active[m].maeReduction>=0),allRotationMinutesNotWorse:allRotation.minutes.observations>0&&allRotation.minutes.maeReduction>=0};
 return {baseline:before.model,candidate:after.model,matchedRows:pairs.length,baselineRows:b.size,candidateRows:a.size,active,allRotation,checks,passesExploratoryNonRegression:Object.values(checks).every(Boolean),promotionEligible:false};
}
function run(feed){
 const games=feed.games.filter(g=>g.status==='STATUS_FINAL'&&g.season_type===2);
 const dates=[...new Set(games.map(g=>g.date.slice(0,10)))].sort(),split=dates[Math.floor(dates.length*.65)];
 const gameIds=games.filter(g=>g.date.slice(0,10)>=split).map(g=>g.id);
 const options={runs:1000,gameIds,includeRows:true};
 const before=audit(feed,engine,options),after=audit(feed,candidate,options);
 return {...compare(before,after),splitDate:split,targetGames:gameIds.length,baselineExcluded:before.excludedGames,candidateExcluded:after.excludedGames,mode:'RETROSPECTIVE_VALIDATION_RESEARCH_ONLY',frozenRule:'Halve the role weight when absent from three consecutive earlier team games; do not treat absence history as a confirmed injury.',limits:['Existing chronological validation games were used for previous model audits; this is not a fresh independent holdout.','Historical availability and starting lineup announcements are unknown.','1000 seed-matched game simulations per model per game; no sportsbook inputs.','The comparison is against the unapproved role-history candidate, not the production model.','No threshold, forecast, grading or production change; fresh prospective validation is required.']};
}
if(require.main===module){
 const players=Array.from({length:8},(_,i)=>({id:String(i),team:'A',weight:30}));
 const prior=[0,1,2].map(i=>({home:'A',away:'B',date:new Date(2026,0,i+1).toISOString(),players:players.slice(1).map(p=>({...p,stats:{MIN:'30'}}))}));
 const model={historical:true,teams:{A:{players}}};adjust(model,prior);assert.equal(players[0].weight,15);assert.equal(players[1].weight,30);
 assert.throws(()=>adjust({historical:false},prior),/historical/);
 const feed=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../data/nba_games.json'))),report=run(feed);
 if(!report.matchedRows)throw Error('No matched validation observations');
 const out=JSON.stringify(report,null,2)+'\n';if(process.argv[2])fs.writeFileSync(process.argv[2],out);console.log(out);
}
module.exports={adjust,compare,run};
