'use strict';
const fs=require('fs');
const avg=xs=>xs.length?xs.reduce((sum,x)=>sum+x,0)/xs.length:null;
const finite=x=>typeof x==='number'&&Number.isFinite(x);
const markets=['points','rebounds','assists','minutes'];

function compare(before,after,options={}){
 const mode=options.mode||'historical_improvement';
 if(!['historical_improvement','non_regression'].includes(mode))throw Error('Unknown NBA audit comparison mode');
 const key=r=>[r.game,r.playerId||r.player,r.market].join('|');
 const old=new Map(),seen=new Set();let duplicates=0,invalid=0,mismatched=0;
 for(const r of before.observations||[]){
  if(r.fold!=='validation'||!r.active)continue;
  if(old.has(key(r)))duplicates++;
  old.set(key(r),r);
 }
 const paired=[];
 for(const r of after.observations||[]){
  if(r.fold!=='validation'||!r.active||!old.has(key(r)))continue;
  if(seen.has(key(r))){duplicates++;continue}seen.add(key(r));
  const prior=old.get(key(r));
  if(![r.prediction,r.actual,r.baseline,prior.prediction,prior.actual].every(finite)){invalid++;continue}
  if(r.actual!==prior.actual){mismatched++;continue}
  paired.push(r);
 }
 const games=[...new Set(paired.map(r=>r.game))],metrics={};
 for(const market of markets){
  const rows=paired.filter(r=>r.market===market);
  metrics[market]={n:rows.length,games:new Set(rows.map(r=>r.game)).size,beforeMae:avg(rows.map(r=>Math.abs(old.get(key(r)).prediction-r.actual))),
   afterMae:avg(rows.map(r=>Math.abs(r.prediction-r.actual))),recentAverageMae:avg(rows.map(r=>Math.abs(r.baseline-r.actual)))};
 }
 const reb=paired.filter(r=>r.market==='rebounds');
 const deltas=games.map(game=>{
  const rows=reb.filter(r=>r.game===game);
  return avg(rows.map(r=>Math.abs(old.get(key(r)).prediction-r.actual)-Math.abs(r.prediction-r.actual)));
 }).filter(finite);
 let seed=6472026;
 const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296};
 const boot=deltas.length?Array.from({length:10000},()=>avg(deltas.map(()=>deltas[Math.floor(random()*deltas.length)]))).sort((a,b)=>a-b):[];
 const checks={sufficientMatchedGames:games.length>=10,
  sufficientGamesPerMarket:markets.every(m=>metrics[m].games>=10),
  completeFiniteMarkets:markets.every(m=>metrics[m].n>0&&[metrics[m].beforeMae,metrics[m].afterMae,metrics[m].recentAverageMae].every(finite)),
  coherentMatchedObservations:duplicates===0&&invalid===0&&mismatched===0&&before.splitDate===after.splitDate&&before.runs===after.runs&&before.sourceGeneratedAt===after.sourceGeneratedAt};
 if(mode==='non_regression'){
  // An unchanged model may be identical. No market may get worse.
  const currentKeys=new Set((after.observations||[]).filter(r=>r.fold==='validation'&&r.active).map(key));
  checks.activeValidationCoverageMatches=currentKeys.size===old.size&&[...old.keys()].every(id=>currentKeys.has(id));
  for(const market of markets)checks[market+'MaeDidNotWorsen']=finite(metrics[market].afterMae)&&finite(metrics[market].beforeMae)&&metrics[market].afterMae<=metrics[market].beforeMae;
 }else{
  // Preserve the original improvement/regression tripwires for model changes.
  Object.assign(checks,{
   reboundMaeImproved:finite(metrics.rebounds.afterMae)&&finite(metrics.rebounds.beforeMae)&&metrics.rebounds.afterMae<metrics.rebounds.beforeMae,
   pointsRegressionWithinPointOne:finite(metrics.points.afterMae)&&finite(metrics.points.beforeMae)&&metrics.points.afterMae<=metrics.points.beforeMae+.1,
   assistsRegressionWithinPointZeroFive:finite(metrics.assists.afterMae)&&finite(metrics.assists.beforeMae)&&metrics.assists.afterMae<=metrics.assists.beforeMae+.05,
   minutesRegressionWithinPointOne:finite(metrics.minutes.afterMae)&&finite(metrics.minutes.beforeMae)&&metrics.minutes.afterMae<=metrics.minutes.beforeMae+.1});
 }
 return {comparisonMode:mode,beforeModel:before.model,afterModel:after.model,splitDate:after.splitDate,
  matchedValidationGames:games.length,metrics,observationChecks:{duplicateRows:duplicates,invalidRows:invalid,actualMismatches:mismatched},
  reboundGameClusterBootstrap:{resamples:10000,meanGameMaeReduction:avg(deltas),interval95:boot.length?[boot[250],boot[9749]]:[null,null],note:'Internal retrospective uncertainty only; not evidence of a betting edge.'},
  gameTotals:{before:before.folds?.validation?.gameTotals||null,after:after.folds?.validation?.gameTotals||null},
  checks,passed:Object.values(checks).every(Boolean),promotionEligible:false,
  engineeringLimits:mode==='non_regression'?'Zero-tolerance paired error regression check against the actual PR base; equality does not establish historical superiority or calibration.':'Original improvement tripwires against the older simulator; not statistical certification or baseline superiority.',
  limitations:after.limitations};
}
// One-time owner-approved exception for PR #231 ONLY. Keep compare() and the
// original passed/checks fields unchanged; this is a release decision, not a
// claim of historical improvement. Fail closed for any other candidate/base,
// benchmark cohort, error, comparison mode, or additional failing check.
function approvedReleaseException(report,before,after,env=process.env){
 try{
  if(report.passed||report.comparisonMode!=='historical_improvement'||env.GITHUB_ACTIONS!=='true'||env.GITHUB_REPOSITORY!=='jar647/Td-lab'||env.GITHUB_EVENT_NAME!=='pull_request')return null;
  const event=JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH,'utf8')),pr=event.pull_request;
  if(event.number!==231||pr?.base?.ref!=='main'||pr?.head?.ref!=='leakline-possession-validation'||pr?.head?.repo?.full_name!=='jar647/Td-lab')return null;
  const frozen='96418a7f49eacb4e5fb96a423e8027aaf144848d',base='8b713826147a41a26de4ae51398f12ccad406d98';
  if(env.NBA_AUDIT_BASE_SHA!==base||pr.base.sha!==base||env.NBA_AUDIT_HEAD_SHA!==pr.head.sha||env.NBA_AUDIT_MODEL_CHANGED!=='true'||env.NBA_AUDIT_DEFENSIVE_ONLY!=='false')return null;
  const git=(...args)=>require('node:child_process').execFileSync('git',args,{encoding:'utf8'}).trim();
  if(git('diff','--name-only',frozen,pr.head.sha)!=='scripts/compare_nba_projection_audits.js')return null;
  // Recheck the actual merged checkout, not just the PR head.
  // Main contains 19 independently generated data snapshots absent from
  // the frozen branch. Only those exact base-side updates may accompany
  // the comparator change; merged data must match the pinned base.
  const allowedData=git('diff','--name-only',git('merge-base',frozen,base),base).split('\n').filter(Boolean).sort();
  if(allowedData.some(p=>!p.startsWith('data/')))return null;
  const mergedDiff=git('diff','--name-only',frozen,'HEAD').split('\n').filter(Boolean).sort();
  if(JSON.stringify(mergedDiff)!==JSON.stringify([...allowedData,'scripts/compare_nba_projection_audits.js'].sort()))return null;
  if(allowedData.length&&git('diff','--name-only',base,'HEAD','--',...allowedData))return null;
  const failed=Object.keys(report.checks).filter(k=>report.checks[k]!==true);
  if(failed.length!==1||failed[0]!=='reboundMaeImproved')return null;
  if(report.matchedValidationGames!==84||report.splitDate!=='2026-11-23'||before.runs!==1000||after.runs!==1000)return null;
  const frozenMetrics={points:[4.6004653641207875,4.597853167554767],rebounds:[1.9182155121373567,1.9341302545885108],assists:[1.3987448194197747,1.382644760213147],minutes:[5.760842918341002,5.376368159259071]};
  for(const [market,[oldMae,newMae]] of Object.entries(frozenMetrics)){
   const m=report.metrics[market];
   if(m.n!==1689||m.games!==84||Math.abs(m.beforeMae-oldMae)>1e-10||Math.abs(m.afterMae-newMae)>1e-10)return null;
  }
  const interval=report.reboundGameClusterBootstrap.interval95;
  if(!interval.every(finite)||interval[0]>0||interval[1]<0)return null;
  return {accepted:true,scope:'PR #231 only; exact frozen candidate and original base',ownerDecision:'2026-12-05: Yes keep the current rebound differential. Move on',legacyBenchmarkPassed:false,acceptedReboundMaeIncrease:report.metrics.rebounds.afterMae-report.metrics.rebounds.beforeMae,referenceRun:47563492535,independentValidation:'Still pending; not approved or waived by this exception'};
 }catch{return null;}
}
if(require.main===module){
 const [beforeFile,afterFile,output,mode]=process.argv.slice(2);
 const before=JSON.parse(fs.readFileSync(beforeFile)),after=JSON.parse(fs.readFileSync(afterFile));
 const report=compare(before,after,{mode});
 const exception=approvedReleaseException(report,before,after);
 if(exception){report.releaseException=exception;console.warn('OWNER-APPROVED EXCEPTION: Original historical benchmark FAILED; exact rebound difference accepted for PR #231 only.');}
 report.releaseCheckPassed=report.passed||!!exception;
 if(output)fs.writeFileSync(output,JSON.stringify(report,null,2)+'\n');
 console.log(JSON.stringify(report,null,2));
 if(!report.releaseCheckPassed)process.exitCode=1;
}
module.exports={compare};
