'use strict';
// Grade only genuine, previously frozen research receipts. No odds, re-simulation,
// model changes, or production writes. Recovery may fill a held fixture once.
const fs=require('node:fs'),crypto=require('node:crypto');
const {verify,gradeSlate}=require('./game_nba_slate_receipt');
const stamp=Date.parse,hash=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const sha256=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const gitSha=x=>typeof x==='string'&&/^[a-f0-9]{40}$/.test(x);
const same=(a,b)=>a.game_id===b.game_id&&a.home_team===b.home_team&&a.away_team===b.away_team&&stamp(a.starts_at)===stamp(b.starts_at);
const mean=x=>x.length?x.reduce((a,b)=>a+b,0)/x.length:null;
const EXACT={original:'683e5d2f1a848afd643681d1d88a6cca69e0761f6fb167f9d7042b7850fdea1b',
 recovery:'19893daf5d21a3022fcb543c3c3da2fc249eea6cc9ee4d0ad860fa941dce70e7',
 ids:['401910231','401910232','401910233','401910234']};
function verifyCohort(original,recovery,expected=EXACT){
 if(!verify(original)||!verify(recovery?.receipt)||original.digest!==expected.original||recovery.digest!==expected.recovery)throw Error('Pinned receipt verification failed');
 const {digest,...payload}=recovery,receipt=recovery.receipt,a=recovery.availability;
 if(hash(payload)!==digest||payload.schema!=='nba-held-recovery-v1'||payload.original_receipt_digest!==original.digest||
  Object.keys(payload).length!==4||receipt.input_commit!==original.input_commit||
  stamp(receipt.started_at)<stamp(original.completed_at)||receipt.records.length!==1||receipt.coverage.length!==1||
  !a||Object.keys(a).length!==6||a.source!=='ESPN'||a.requests!==1||
  !sha256(a.response_sha256)||!sha256(a.normalized_snapshot_sha256)||!Number.isInteger(a.records)||a.records<5||
  !Number.isFinite(stamp(a.retrieved_at))||stamp(a.retrieved_at)>stamp(receipt.started_at)||
  stamp(receipt.started_at)-stamp(a.retrieved_at)>15*60000)throw Error('Recovery provenance invalid');
 const recovered=receipt.records[0],held=original.coverage.filter(c=>c.status==='FULL_SIMULATION_HELD'&&same(c,recovered));
 if(held.length!==1||original.records.some(r=>r.game_id===recovered.game_id)||
  original.records.some(r=>r.engine_version!==recovered.engine_version||r.model_version!==recovered.model_version||r.mode!==recovered.mode))throw Error('Recovery is not the original held fixture/model');
 const ids=original.coverage.map(c=>c.game_id).sort(),all=[...original.records,recovered];
 if(JSON.stringify(ids)!==JSON.stringify([...expected.ids].sort())||new Set(all.map(r=>r.game_id)).size!==ids.length||
  all.length!==ids.length||all.some(r=>!ids.includes(r.game_id))||original.coverage.filter(c=>c.status!=='CAPTURED').length!==1)throw Error('Incomplete or duplicate cohort');
 return all.sort((a,b)=>stamp(a.starts_at)-stamp(b.starts_at)||a.game_id.localeCompare(b.game_id));
}
function gradeCohort(original,recovery,feed,resultsCommit,asOf,expected=EXACT){
 const all=verifyCohort(original,recovery,expected),latest=stamp(recovery.receipt.completed_at),observed=stamp(feed?.generated_at);
 if(!gitSha(resultsCommit)||!Number.isFinite(asOf)||asOf<latest||!Number.isFinite(observed)||observed>asOf||!Array.isArray(feed.games))throw Error('Invalid final feed provenance');
 const coverage={awaiting_fresh_feed:0,awaiting_final:0,fixture_mismatch:0,invalid_final:0,graded:0};
 const graded=new Map();
 if(observed<latest)coverage.awaiting_fresh_feed=all.length;
 else for(const receipt of [original,recovery.receipt]){
  const result=gradeSlate(receipt,feed,asOf);
  for(const k of Object.keys(result.coverage))coverage[k]+=result.coverage[k];
  for(const r of result.graded)graded.set(r.game_id,r);
 }
 const games=all.map(r=>{
  const g=graded.get(r.game_id);
  return {game_id:r.game_id,home_team:r.home_team,away_team:r.away_team,starts_at:r.starts_at,captured_at:r.captured_at,
   forecast:r.forecast,distribution_digest:r.nba_score_distribution.digest,
   status:g?'GRADED':coverage.awaiting_fresh_feed?'AWAITING_FRESH_FEED':'AWAITING_VERIFIED_FINAL',
   actual:g?.grade.actual??null,errors:g?.grade.errors??null,
   home_win_brier:g?(r.forecast.probabilities.home-Number(g.grade.actual.home>g.grade.actual.away))**2:null};
 });
 const valid=games.filter(g=>g.status==='GRADED');
 const report={schema:'nba-cohort-grading-v1',status:'RESEARCH_ONLY',original_receipt_digest:original.digest,recovery_digest:recovery.digest,
  results_commit:resultsCommit,results_generated_at:feed.generated_at,graded_as_of:new Date(asOf).toISOString(),
  frozen:all.length,draws:all.reduce((n,r)=>n+r.draws,0),coverage,games,
  summary:{margin_mae:mean(valid.map(g=>Math.abs(g.errors.margin))),total_mae:mean(valid.map(g=>Math.abs(g.errors.total))),
   home_win_brier:mean(valid.map(g=>g.home_win_brier)),
   winner_accuracy:mean(valid.filter(g=>g.forecast.probabilities.home!==g.forecast.probabilities.away).map(g=>Number((g.forecast.probabilities.home>g.forecast.probabilities.away)===(g.actual.home>g.actual.away))))},
  calibration_verified:false,market_settlement:'NOT_EVALUATED',provider_requests:0,db_requests:0,promotion:false};
 return {...report,digest:hash(report)};
}
if(require.main===module){
 (async()=>{try{
  const [first,second,results,commit,out]=process.argv.slice(2),read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
  const preliminary=gradeCohort(read(first),read(second),read(results),commit,Date.now());
  const report=await require('./game_nba_final_score_gate').crosscheck(preliminary);
  fs.writeFileSync(out,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  console.log('NBA_COHORT_GRADE',JSON.stringify({frozen:report.frozen,draws:report.draws,coverage:report.coverage,summary:report.summary,scoreboard:report.scoreboard,digest:report.digest,provider_requests:0,db_requests:0,promotion:false}));
 }catch(e){console.log('NBA_COHORT_GRADE_HELD',JSON.stringify({reason:e.message,promotion:false}));process.exitCode=1;}})();
}
module.exports={verifyCohort,gradeCohort};
