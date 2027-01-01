'use strict';
// Bridge the authenticated V2 pilot checkpoints into score-only learning.
// This is not the live learner: no model mutations, odds, DB or market settlement.
const fs=require('node:fs'),crypto=require('node:crypto');
const {verifyCohort}=require('./game_nba_cohort_grading');
const {replay}=require('./game_nba_checkpoint_chain');
const {grade,shadow}=require('./game_simulator_learning');
const stamp=x=>Date.parse(x),iso=x=>new Date(x).toISOString();
const hash=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const mean=xs=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:null;
const sha=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
function knowledgeTime(report,g){
 const score=report.scoreboard,t=stamp(score?.retrieved_at),graded=stamp(report.graded_as_of),feed=stamp(report.results_generated_at);
 if(g.status!=='GRADED'||g.scoreboard_status!=='VERIFIED'||score?.status!=='FETCHED'||score.requests!==1||!sha(score.response_sha256)||
 ![t,graded,feed,stamp(g.starts_at)].every(Number.isFinite)||t<graded||feed>graded||feed<=stamp(g.starts_at))throw Error('Invalid outcome verification chronology');
 let observed=t;
 const mixed=report.results_source==='ESPN_SUMMARY_MIXED_FEED_RECOVERY';
 const summary=mixed&&g.actual?.source==='ESPN summary player box score';
 if(mixed&&!summary){
  const original=stamp(report.stale_feed_generated_at);
  if(!Number.isFinite(original)||original<=stamp(g.starts_at)||original>graded||
   !Array.isArray(report.result_recovery?.games)||report.result_recovery.games.some(row=>row.game_id===g.game_id)||
   g.actual?.source!=='existing NBA final box-score feed')throw Error('Invalid mixed feed verification chronology');
 }
 if(report.results_source==='ESPN_SUMMARY_STALE_FEED_RECOVERY'||summary){
  const recovery=report.result_recovery,rows=recovery?.games?.filter(row=>row.game_id===g.game_id);
  const entry=rows?.length===1?rows[0]:null;
  const at=stamp(entry?.retrieved_at),start=stamp(recovery?.started_at),end=stamp(recovery?.completed_at);
  if(entry?.status!=='SUMMARY_FINAL_VALIDATED'||!sha(entry.response_sha256)||
   ![start,at,end].every(Number.isFinite)||start>at||at>end||end>graded||at<=stamp(g.starts_at))throw Error('Invalid summary verification chronology');
  observed=Math.max(observed,end,at);
 }
 return observed;
}
function bridge(original,recovery,anchor,chain,asOf){
 const all=verifyCohort(original,recovery),head=replay(anchor,chain,all,original.digest,recovery.digest);
 if(!Number.isFinite(asOf))throw Error('Invalid knowledge cutoff');
 const reports=[anchor,...chain.steps.map(s=>s.attempt)],seen=new Map();
 for(const report of reports)for(const g of report.games.filter(g=>g.status==='GRADED')){
  if(seen.has(g.game_id))throw Error('Duplicate learning observation');
  const observed=knowledgeTime(report,g);
  if(observed>asOf)throw Error('Outcome verified after audit cutoff');
  seen.set(g.game_id,{g,observed,digest:report.digest});
 }
 const rows=all.map(r=>{
  const item=seen.get(r.game_id);
  if(!item)return r;
  // Recompute from the immutable forecast, not from a mutable historical table.
  const row=grade(r,item.g.actual,item.observed);
  if(!row.grade||JSON.stringify(row.grade.errors)!==JSON.stringify(item.g.errors))throw Error('Learning grade mismatch');
  return {...row,verified_outcome:{observed_at:iso(item.observed),source_report_digest:item.digest}};
 });
 if(rows.filter(r=>r.grade).length!==head.coverage.graded)throw Error('Learning coverage mismatch');
 return {rows,head};
}
function auditRows(rows,asOf){
 if(!Number.isFinite(asOf)||new Set(rows.map(r=>r.game_id)).size!==rows.length||
 rows.some(r=>r.sport!=='NBA'||!Number.isFinite(stamp(r.captured_at))||!Number.isFinite(stamp(r.starts_at))||stamp(r.captured_at)>=stamp(r.starts_at)||stamp(r.captured_at)>asOf||
 (r.grade&&(!r.verified_outcome||stamp(r.verified_outcome.observed_at)!==stamp(r.grade.graded_at)||!sha(r.verified_outcome.source_report_digest)||
 !Number.isFinite(stamp(r.grade.graded_at))||stamp(r.grade.graded_at)<=stamp(r.starts_at)||stamp(r.grade.graded_at)>asOf))))throw Error('Invalid learning observations');
 const grouped=new Map();
 for(const row of rows){if(!grouped.has(row.group))grouped.set(row.group,[]);grouped.get(row.group).push(row);}
 return [...grouped].map(([group,all])=>{
  const graded=all.filter(r=>r.grade),byGame=all.map(r=>{
   const cutoff=stamp(r.captured_at);
   const past=graded.filter(x=>x.game_id!==r.game_id&&stamp(x.grade.graded_at)<cutoff);
   const candidate=shadow(past,r,cutoff);
   return {game_id:r.game_id,captured_at:r.captured_at,verified_at:r.verified_outcome?.observed_at??null,
    training_games_available:past.length,candidate_eligible:candidate!==null,
    candidate_status:candidate?'RECONSTRUCTED_RESEARCH_ONLY':'INSUFFICIENT_PRIOR_VERIFIED_GAMES'};
  });
  const bins=Array.from({length:10},(_,i)=>{
   const games=graded.filter(r=>Math.min(9,Math.floor(r.forecast.probabilities.home*10))===i);
   return {low:i/10,high:(i+1)/10,games:games.length,predicted:mean(games.map(r=>r.forecast.probabilities.home)),observed:mean(games.map(r=>Number(r.grade.actual.home>r.grade.actual.away)))};
  });
  return {group,frozen:all.length,graded:graded.length,awaiting:all.length-graded.length,
   score_errors:{home_bias:mean(graded.map(r=>r.grade.errors.home)),away_bias:mean(graded.map(r=>r.grade.errors.away)),
    margin_mae:mean(graded.map(r=>Math.abs(r.grade.errors.margin))),total_mae:mean(graded.map(r=>Math.abs(r.grade.errors.total)))},
   home_win_brier:mean(graded.map(r=>(r.forecast.probabilities.home-Number(r.grade.actual.home>r.grade.actual.away))**2)),
   calibration_bins:bins,training_minimum:30,prospective_review_minimum:100,prospective_candidate_games:0,
   replay_eligible:byGame.filter(r=>r.candidate_eligible).length,by_game:byGame,
   status:'RESEARCH_ONLY_NO_FROZEN_LEARNING_CANDIDATES',promotion:false};
 });
}
function report(original,recovery,anchor,chain,asOf){
 const {rows,head}=bridge(original,recovery,anchor,chain,asOf);
 const p={schema:'nba-verified-checkpoint-learning-v1',status:'RESEARCH_ONLY',checkpoint_head:head.digest,
  original_receipt_digest:original.digest,recovery_digest:recovery.digest,audited_as_of:iso(asOf),
  groups:auditRows(rows,asOf),market_settlement:'NOT_EVALUATED',calibration_verified:false,provider_requests:0,db_requests:0,promotion:false};
 return {...p,digest:hash(p)};
}
if(require.main===module){try{
 const [o,r,a,c,out]=process.argv.slice(2),read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
 const result=report(read(o),read(r),read(a),read(c),Date.now());
 fs.writeFileSync(out,JSON.stringify(result,null,2)+'\n',{flag:'wx'});
 console.log('NBA_CHECKPOINT_LEARNING',JSON.stringify({checkpoint_head:result.checkpoint_head,groups:result.groups.map(g=>({frozen:g.frozen,graded:g.graded,awaiting:g.awaiting,score_errors:g.score_errors,home_win_brier:g.home_win_brier,replay_eligible:g.replay_eligible,prospective_candidate_games:g.prospective_candidate_games,max_prior_training:Math.max(...g.by_game.map(x=>x.training_games_available)),status:g.status})),provider_requests:0,db_requests:0,promotion:false}));
}catch(e){console.log('NBA_CHECKPOINT_LEARNING_HELD',JSON.stringify({reason:e.message,promotion:false}));process.exitCode=1;}}
module.exports={knowledgeTime,auditRows,bridge,report};
