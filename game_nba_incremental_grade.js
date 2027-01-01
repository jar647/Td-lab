'use strict';
// Append-only research grading: immutable prior evidence plus new verified rows.
// No repeat summary pulls for retained games; no paid odds or production writes.
const fs=require('node:fs'),crypto=require('node:crypto');
const {verifyCohort}=require('./game_nba_cohort_grading');
const {run}=require('./game_nba_final_recovery');
const PIN='fa6b68a987875749150a02bb6d9817f46aea6d89edbdfd7f74732f5372ff9431';
const hash=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const mean=xs=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:null;
function validate(report,all,originalDigest,recoveryDigest){
 const {digest,...payload}=report;
 if(hash(payload)!==digest||!['nba-cohort-grading-v2','nba-cohort-incremental-v1'].includes(report.schema)||report.status!=='RESEARCH_ONLY'||
 report.original_receipt_digest!==originalDigest||report.recovery_digest!==recoveryDigest||
 report.promotion!==false||report.calibration_verified!==false||report.market_settlement!=='NOT_EVALUATED'||
 !Number.isFinite(Date.parse(report.graded_as_of))||report.provider_requests!==0||report.db_requests!==0||report.frozen!==all.length||report.draws!==all.reduce((n,r)=>n+r.draws,0)||
 !Array.isArray(report.games)||report.games.length!==all.length||new Set(report.games.map(g=>g.game_id)).size!==all.length)throw Error('Invalid grading checkpoint');
 const valid=new Map();
 for(const r of all){
  const g=report.games.find(g=>g.game_id===r.game_id);
  if(!g||g.home_team!==r.home_team||g.away_team!==r.away_team||g.starts_at!==r.starts_at||g.captured_at!==r.captured_at||
  !equal(g.forecast,r.forecast)||g.distribution_digest!==r.nba_score_distribution.digest)throw Error('Checkpoint forecast mismatch');
  if(g.status==='GRADED'){
   if(g.scoreboard_status!=='VERIFIED'||!Number.isInteger(g.actual?.home)||!Number.isInteger(g.actual?.away)||
   g.actual.home===g.actual.away||[g.actual.home,g.actual.away].some(x=>x<0)||
   !equal(g.errors,{home:r.forecast.home-g.actual.home,away:r.forecast.away-g.actual.away,margin:r.forecast.margin-(g.actual.home-g.actual.away),total:r.forecast.total-(g.actual.home+g.actual.away)})||
   !Object.values(g.errors).every(Number.isFinite)||
   g.home_win_brier!==(r.forecast.probabilities.home-Number(g.actual.home>g.actual.away))**2)throw Error('Unverified retained result');
   valid.set(g.game_id,g);
  }
 }
 if(report.coverage.graded!==valid.size||(report.schema==='nba-cohort-grading-v2'?
 report.scoreboard.verified!==valid.size:report.coverage.retained+report.coverage.newly_graded!==valid.size||
 report.coverage.awaiting_verified_final!==all.length-valid.size))throw Error('Checkpoint count mismatch');
 return valid;
}
function combine(prior,current,all,originalDigest,recoveryDigest,pin=PIN){
 if(prior.digest!==pin)throw Error('Prior evidence pin mismatch');
 if(current.schema!=='nba-cohort-grading-v2')throw Error('Invalid new grading attempt');
 const prev=validate(prior,all,originalDigest,recoveryDigest),next=validate(current,all,originalDigest,recoveryDigest);
 if(Date.parse(current.graded_as_of)<Date.parse(prior.graded_as_of))throw Error('Checkpoint chronology invalid');
 for(const id of next.keys())if(prev.has(id))throw Error('Duplicate grading of retained game');
 const games=current.games.map(g=>prev.get(g.game_id)??g),valid=games.filter(g=>g.status==='GRADED');
 const report={schema:'nba-cohort-incremental-v1',status:'RESEARCH_ONLY',original_receipt_digest:originalDigest,recovery_digest:recoveryDigest,
  prior_report_digest:prior.digest,current_report_digest:current.digest,graded_as_of:current.graded_as_of,frozen:all.length,draws:current.draws,
  coverage:{retained:prev.size,newly_graded:next.size,graded:valid.length,awaiting_verified_final:all.length-valid.length},
  games,summary:{margin_mae:mean(valid.map(g=>Math.abs(g.errors.margin))),total_mae:mean(valid.map(g=>Math.abs(g.errors.total))),
   home_win_brier:mean(valid.map(g=>g.home_win_brier)),
   winner_accuracy:mean(valid.filter(g=>g.forecast.probabilities.home!==g.forecast.probabilities.away).map(g=>Number((g.forecast.probabilities.home>g.forecast.probabilities.away)===(g.actual.home>g.actual.away))))},
  provider_requests:0,db_requests:0,calibration_verified:false,market_settlement:'NOT_EVALUATED',promotion:false};
 return {...report,digest:hash(report)};
}
async function incremental(original,recovery,prior,feed,commit,options={}){
 const all=verifyCohort(original,recovery);
 if(prior.digest!==PIN)throw Error('Prior evidence pin mismatch');
 const retained=validate(prior,all,original.digest,recovery.digest);
 const current=await run(original,recovery,feed,commit,{...options,retained});
 return {current,report:combine(prior,current,all,original.digest,recovery.digest)};
}
if(require.main===module)(async()=>{try{
 const [first,second,checkpoint,results,commit,attemptOut,reportOut]=process.argv.slice(2),read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
 const {current,report}=await incremental(read(first),read(second),read(checkpoint),read(results),commit);
 fs.writeFileSync(attemptOut,JSON.stringify(current,null,2)+'\n',{flag:'wx'});
 fs.writeFileSync(reportOut,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
 console.log('NBA_INCREMENTAL_GRADE',JSON.stringify({coverage:report.coverage,summary:report.summary,summary_requests:current.result_recovery?.requests??0,scoreboard_requests:current.scoreboard.requests,retained_ids:report.games.filter(g=>g.status==='GRADED'&&read(checkpoint).games.some(p=>p.game_id===g.game_id&&p.status==='GRADED')).map(g=>g.game_id),digest:report.digest,provider_requests:0,db_requests:0,promotion:false}));
}catch(e){console.log('NBA_INCREMENTAL_HELD',JSON.stringify({reason:e.message,promotion:false}));process.exitCode=1;}})();
module.exports={validate,combine,incremental,PIN};
