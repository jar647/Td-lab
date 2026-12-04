/* Market-specific retrospective evidence. Never promotes prop confidence. */
'use strict';
const fs=require('fs');
const {compare}=require('./compare_nba_projection_audits');
const markets=['points','rebounds','assists','minutes'];
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const avg=rows=>rows.length?rows.reduce((sum,x)=>sum+x,0)/rows.length:null;
function marketSummary(audit,market,fold){
 const rows=(audit.observations||[]).filter(r=>r.market===market&&r.fold===fold&&r.active&&[r.actual,r.prediction,r.baseline].every(finite));
 const errors=rows.map(r=>Math.abs(r.prediction-r.actual)),baselineErrors=rows.map(r=>Math.abs(r.baseline-r.actual));
 const grouped=new Map();
 for(const r of rows){if(!grouped.has(r.game))grouped.set(r.game,[]);grouped.get(r.game).push(Math.abs(r.baseline-r.actual)-Math.abs(r.prediction-r.actual));}
 const deltas=[...grouped.values()].map(avg);
 let state=6472026;
 const random=()=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state/4294967296;};
 const boot=deltas.length?Array.from({length:10000},()=>avg(deltas.map(()=>deltas[Math.floor(random()*deltas.length)]))).sort((a,b)=>a-b):[];
 const mae=avg(errors),baselineMae=avg(baselineErrors);
 return {observations:rows.length,games:grouped.size,playerGames:new Set(rows.map(r=>r.game+'|'+(r.playerId||r.player))).size,
  mae,recentAverageMae:baselineMae,bias:avg(rows.map(r=>r.prediction-r.actual)),maeReductionVersusRecentAverage:mae===null?null:baselineMae-mae,
  gameClusterMeanMaeReduction:avg(deltas),gameClusterInterval95:boot.length?[boot[250],boot[9749]]:[null,null],beatsRecentAverage:mae!==null&&mae<baselineMae,
  evidenceStatus:grouped.size<10?'INSUFFICIENT_MATCHED_GAMES':mae<baselineMae?'RETROSPECTIVE_POINT_ESTIMATE_ONLY':'RECENT_AVERAGE_BASELINE_NOT_BEATEN'};
}
// Use the same active players for simulated and official totals. These
// counterfactuals use final box scores to diagnose errors after the fact.
function reboundDecomposition(audit,fold){
 const key=r=>JSON.stringify([r.game,r.team,r.playerId||r.player]);
 const rows=(audit.observations||[]).filter(r=>r.fold===fold&&r.active&&r.team);
 const inactiveRebounds=(audit.observations||[]).filter(r=>r.fold===fold&&!r.active&&r.market==='rebounds'&&finite(r.prediction));
 const minutes=new Map(rows.filter(r=>r.market==='minutes').map(r=>[key(r),r]));
 const teams=new Map();
 for(const rebound of rows.filter(r=>r.market==='rebounds')){
  const minute=minutes.get(key(rebound));
  if(!minute||![rebound.actual,rebound.prediction,minute.actual,minute.prediction].every(x=>finite(x)&&x>=0)||minute.prediction<=0)continue;
  const id=JSON.stringify([rebound.game,rebound.team]);
  if(!teams.has(id))teams.set(id,[]);
  teams.get(id).push({rebound,minute});
 }
 const groups=[],errors=[];
 for(const team of teams.values()){
  const predicted=team.reduce((sum,{rebound})=>sum+rebound.prediction,0);
  const actual=team.reduce((sum,{rebound})=>sum+rebound.actual,0);
  const minuteAdjusted=team.map(({rebound,minute})=>rebound.prediction*minute.actual/minute.prediction);
  const adjustedTotal=minuteAdjusted.reduce((sum,value)=>sum+value,0);
  if(predicted<=0||adjustedTotal<=0)continue;
  groups.push({actual,predicted});
  team.forEach(({rebound},index)=>{
   const modeledShare=rebound.prediction/predicted;
   const adjustedShare=minuteAdjusted[index]/adjustedTotal;
   errors.push({
    modeled:Math.abs(rebound.prediction-rebound.actual),
    actualTeamVolume:Math.abs(actual*modeledShare-rebound.actual),
    actualMinutes:Math.abs(predicted*adjustedShare-rebound.actual),
    both:Math.abs(actual*adjustedShare-rebound.actual)
   });
  });
 }
 return {matchedTeamGames:groups.length,matchedPlayers:errors.length,
  modeledReboundsForInactivePlayers:inactiveRebounds.reduce((sum,r)=>sum+r.prediction,0),
  reboundsPerMatchedTeam:{predicted:avg(groups.map(r=>r.predicted)),actual:avg(groups.map(r=>r.actual)),
   bias:avg(groups.map(r=>r.predicted-r.actual))},
  playerMae:Object.fromEntries(['modeled','actualTeamVolume','actualMinutes','both'].map(name=>[name,avg(errors.map(row=>row[name]))]))};
}
function summarize(current,legacy,options={}){
 const comparison=legacy?compare(legacy,current):null;
 return {status:'UNVALIDATED_NO_CONFIDENCE_PROMOTION',model:current.model,sourceGeneratedAt:current.sourceGeneratedAt,
  splitDate:current.splitDate,runs:current.runs,sourceEvidence:options.sourceEvidence||null,
  markets:Object.fromEntries(markets.map(m=>[m,{development:marketSummary(current,m,'development'),validation:marketSummary(current,m,'validation')}])),
  reboundDecomposition:{development:reboundDecomposition(current,'development'),validation:reboundDecomposition(current,'validation'),
   interpretation:'Uses matched active players with positive modeled minutes. Actual team volume and minutes are diagnostic inputs available only after the game. Minutes adjustment preserves the modeled team rebound total and each player’s modeled per-minute rate before normalizing shares.'},
  legacyComparison:comparison?{beforeModel:comparison.beforeModel,afterModel:comparison.afterModel,matchedValidationGames:comparison.matchedValidationGames,
   reboundMaeImproved:comparison.checks.reboundMaeImproved,strictBenchmarkPassed:comparison.passed,metrics:comparison.metrics,gameClusterInterval95:comparison.reboundGameClusterBootstrap.interval95}:null,
  recommendationChangesApproved:false,probabilitiesCalibrated:false,
  method:'Existing walk-forward audit only: each prediction uses earlier box scores with a four-hour completion buffer; fixed chronological development/validation split. Compare each market separately against the earlier five-appearance mean and the unchanged historic simulator benchmark. No weights fitted or selected on the held-out results.',
  limits:['This audits stat forecast errors, not the hit rate of a selected alternate line.',
   'Historical injury announcements, confirmed lineups and true tracking opportunities are unavailable; this does not validate today’s injury-aware forecasts.',
   'Player/game outcomes are related; uncertainty is resampled by game, not by individual market row.',
   'A passing non-regression check for unchanged code is not a passing historic improvement benchmark or a calibrated betting probability.']};
}
if(require.main===module){
 const [currentFile,legacyFile,output,evidenceFile]=process.argv.slice(2);
 const report=summarize(JSON.parse(fs.readFileSync(currentFile)),legacyFile?JSON.parse(fs.readFileSync(legacyFile)):null,
  {sourceEvidence:evidenceFile?JSON.parse(fs.readFileSync(evidenceFile)):null});
 if(output)fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n');
 console.log(JSON.stringify(report,null,2));
}
module.exports={summarize,marketSummary};
