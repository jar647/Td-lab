'use strict';
// Same-outcome evaluation of pregame score-mean research candidates.
// No candidate probabilities, betting settlement, model changes or odds pulls.
const crypto=require('node:crypto'),fs=require('node:fs');
const {verify,gradeSlate}=require('./game_nba_slate_receipt');
const {crosscheck}=require('./game_nba_final_score_gate');
const {recoverProspective,staleNonfinal}=require('./game_nba_final_recovery');
const {verifySidecar}=require('./game_nba_prospective_learning');
const {grade}=require('./game_simulator_learning');
const {batch}=require('./game_nba_learning_observations');
const hash=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const stamp=Date.parse,finite=Number.isFinite,mean=xs=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:null;
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function prelim(receipt,feed,commit,asOf){
 if(!verify(receipt)||!Array.isArray(feed?.games)||!(/^[a-f0-9]{40}$/).test(commit)||!finite(asOf)||
 !finite(stamp(feed.generated_at))||stamp(feed.generated_at)>asOf||asOf<stamp(receipt.completed_at))throw Error('Invalid target grading inputs');
 const stale=stamp(feed.generated_at)<stamp(receipt.completed_at);
 const result=stale?{coverage:{awaiting_final:0,fixture_mismatch:0,invalid_final:0,graded:0},graded:[]}:gradeSlate(receipt,feed,asOf);
 const graded=new Map(result.graded.map(r=>[r.game_id,r]));
 const games=receipt.records.map(r=>{
  const g=graded.get(r.game_id);
  return {game_id:r.game_id,home_team:r.home_team,away_team:r.away_team,starts_at:r.starts_at,captured_at:r.captured_at,
   forecast:r.forecast,distribution_digest:r.nba_score_distribution.digest,status:g?'GRADED':stale?'AWAITING_FRESH_FEED':'AWAITING_VERIFIED_FINAL',
   actual:g?.grade.actual??null,errors:g?.grade.errors??null,home_win_brier:g?(r.forecast.probabilities.home-Number(g.grade.actual.home>g.grade.actual.away))**2:null};
 });
 const p={schema:'nba-cohort-grading-v1',status:'RESEARCH_ONLY',target_receipt_digest:receipt.digest,results_commit:commit,
  results_generated_at:feed.generated_at,graded_as_of:new Date(asOf).toISOString(),coverage:{...result.coverage,awaiting_fresh_feed:stale?games.length:0},games,
  summary:{},provider_requests:0,db_requests:0,market_settlement:'NOT_EVALUATED',calibration_verified:false,promotion:false};
 return {...p,digest:hash(p)};
}
// Only mature exact nonfinal entries from an aged feed may use the
// summary fallback. A reported final, mismatched or missing fixture is
// never replaced. Preserve successful app-feed grades in the same report.
async function prepareOutcome(target,feed,commit,{clock=Date.now,summaryLoad}={}){
 const now=clock(),base=prelim(target,feed,commit,now);
 const eligible=target.records.filter(r=>staleNonfinal([r],feed,now));
 if(!eligible.length)return base;
 const recovered=await recoverProspective(eligible,{clock,...(summaryLoad?{load:summaryLoad}:{})});
 const at=clock(),rescue=prelim(target,recovered.feed,commit,at);
 const found=new Map(rescue.games.filter(g=>g.status==='GRADED').map(g=>[g.game_id,g]));
 const games=base.games.map(g=>{
  const replacement=found.get(g.game_id);
  if(!replacement)return g;
  if(g.status==='GRADED')throw Error('Recovery cannot replace a final');
  return {...replacement,actual:{...replacement.actual,source:'ESPN summary player box score'}};
 });
 const {digest,...payload}=base,coverage={...payload.coverage};
 coverage.graded+=found.size;
 const held=coverage.awaiting_fresh_feed?'awaiting_fresh_feed':'awaiting_final';
 coverage[held]-=found.size;
 if(coverage[held]<0)throw Error('Recovery coverage mismatch');
 const p={...payload,results_generated_at:recovered.feed.generated_at,graded_as_of:new Date(at).toISOString(),
  results_source:'ESPN_SUMMARY_MIXED_FEED_RECOVERY',results_commit_role:'original_feed_reference',
  stale_feed_generated_at:feed.generated_at,result_recovery:recovered.evidence,games,coverage};
 return {...p,digest:hash(p)};
}
function pairedErrors(forecast,candidate,actual){
 if(!candidate||candidate.method!=='frozen-shrunk-score-bias-v1'||!Number.isInteger(candidate.training_games)||candidate.training_games<30||candidate.training_games>100||
 ![forecast.home,forecast.away,forecast.margin,forecast.total,candidate.home,candidate.away,candidate.margin,candidate.total,actual.home,actual.away].every(finite)||
 !Number.isInteger(actual.home)||!Number.isInteger(actual.away)||actual.home===actual.away||
 Math.abs(candidate.home-forecast.home)>3.000000001||Math.abs(candidate.away-forecast.away)>3.000000001||
 Math.abs(candidate.margin-(candidate.home-candidate.away))>1e-8||Math.abs(candidate.total-(candidate.home+candidate.away))>1e-8)throw Error('Invalid paired candidate');
 const err=f=>({home:f.home-actual.home,away:f.away-actual.away,margin:f.margin-(actual.home-actual.away),total:f.total-(actual.home+actual.away)});
 return {baseline:err(forecast),candidate:err(candidate)};
}
function aggregate(pairs){
 if(new Set(pairs.map(p=>p.game_id)).size!==pairs.length)throw Error('Duplicate paired game');
 const metrics=k=>Object.fromEntries(['home','away','margin','total'].map(m=>[m,{mae:mean(pairs.map(p=>Math.abs(p[k][m]))),bias:mean(pairs.map(p=>p[k][m]))}]));
 const baseline=metrics('baseline'),candidate=metrics('candidate');
 const improvement=k=>baseline[k].mae>0?(baseline[k].mae-candidate[k].mae)/baseline[k].mae:null;
 const margin=improvement('margin'),total=improvement('total');
 return {paired_games:pairs.length,baseline,candidate,margin_improvement:margin,total_improvement:total,
  status:pairs.length>=100&&margin>=.05&&total>=.05?'REVIEW_ONLY':'INSUFFICIENT_OR_NO_IMPROVEMENT',promotion:false};
}
async function evaluate(original,recovery,anchor,chain,target,historyArtifact,sidecar,publishedArtifact,feed,commit,{clock=Date.now,scoreboardLoad,summaryLoad}={}){
 // Before any network request, authenticate exact candidate decisions and
 // publication chronology from the trusted pregame artifact.
 const publication=verifySidecar(original,recovery,anchor,chain,target,historyArtifact,sidecar,publishedArtifact);
 const outcome=await crosscheck(await prepareOutcome(target,feed,commit,{clock,summaryLoad}),{clock,...(scoreboardLoad?{load:scoreboardLoad}:{})});
 const pairs=[],games=target.records.map(r=>{
  const d=sidecar.decisions.find(d=>d.game_id===r.game_id),g=outcome.games.find(g=>g.game_id===r.game_id);
  if(!d||!g)throw Error('Target decision coverage mismatch');
  if(g.status!=='GRADED')return {game_id:r.game_id,status:'AWAITING_VERIFIED_FINAL'};
  if(g.scoreboard_status!=='VERIFIED')throw Error('Unverified target final');
  const at=stamp(outcome.scoreboard.retrieved_at);
  if(!finite(at)||at<=stamp(r.starts_at))throw Error('Invalid verified outcome chronology');
  const recomputed=grade(r,g.actual,at);
  if(!recomputed.grade||!equal(recomputed.grade.errors,g.errors))throw Error('Target baseline grade mismatch');
  if(!d.candidate)return {game_id:r.game_id,status:'NO_FROZEN_CANDIDATE'};
  const p={game_id:r.game_id,group:r.group,...pairedErrors(r.forecast,d.candidate,g.actual)};
  pairs.push(p);
  return {game_id:r.game_id,status:'PAIRED',decision_digest:d.digest,outcome_report_digest:outcome.digest,...p};
 });
 const groups=[...new Set(target.records.map(r=>r.group))].map(group=>({group,...aggregate(pairs.filter(p=>p.group===group))}));
 const p={schema:'nba-prospective-candidate-evaluation-v1',status:'RESEARCH_ONLY',target_receipt_digest:target.digest,
  sidecar_digest:sidecar.digest,publication,outcome_report_digest:outcome.digest,graded_as_of:outcome.graded_as_of,
  coverage:{frozen:target.records.length,verified_finals:outcome.coverage.graded,paired:pairs.length,
   no_frozen_candidate:games.filter(g=>g.status==='NO_FROZEN_CANDIDATE').length,awaiting:games.filter(g=>g.status==='AWAITING_VERIFIED_FINAL').length},
  games,groups,probability_calibration:'NOT_EVALUATED_FOR_SCORE_MEAN_CANDIDATE',market_settlement:'NOT_EVALUATED',provider_requests:0,db_requests:0,promotion:false};
 const report={...p,digest:hash(p)};
 return {outcome,report,observations:batch(target,sidecar,publication,outcome,report)};
}
if(require.main===module)(async()=>{try{
 const args=process.argv.slice(2),read=p=>p===null?null:JSON.parse(fs.readFileSync(p,'utf8'));
 const [o,r,a,c,target,hm,sidecar,published,feed,commit,outcomeOut,reportOut,observationsOut]=args[0]==='archive'?[args[1],null,null,null,...args.slice(2)]:args;
 const {outcome,report,observations}=await evaluate(read(o),read(r),read(a),read(c),read(target),read(hm),read(sidecar),read(published),read(feed),commit);
 fs.writeFileSync(outcomeOut,JSON.stringify(outcome,null,2)+'\n',{flag:'wx'});
 fs.writeFileSync(reportOut,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
 if(observationsOut)fs.writeFileSync(observationsOut,JSON.stringify(observations,null,2)+'\n',{flag:'wx'});
 console.log('NBA_PROSPECTIVE_CANDIDATE_GRADE',JSON.stringify({coverage:report.coverage,groups:report.groups,scoreboard_requests:outcome.scoreboard.requests,summary_requests:outcome.result_recovery?.requests??0,provider_requests:0,db_requests:0,promotion:false}));
}catch(e){console.log('NBA_PROSPECTIVE_CANDIDATE_HELD',JSON.stringify({reason:e.message,promotion:false}));process.exitCode=1;}})();
module.exports={prelim,prepareOutcome,pairedErrors,aggregate,evaluate};
