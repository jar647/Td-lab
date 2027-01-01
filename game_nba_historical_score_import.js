'use strict';
// Legacy score-only history: never pretend distributions or market receipts
// existed. Every original forecast must be found ungraded in an actual
// pre-tip published Git snapshot; finals are verified anew.
const fs=require('node:fs'),crypto=require('node:crypto');
const {gamePoints}=require('./game_odds_engine');
const {grade}=require('./game_simulator_learning');
const {crosscheck}=require('./game_nba_final_score_gate');
const hash=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const stamp=Date.parse,finite=Number.isFinite,eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const iso=n=>new Date(n).toISOString(),day=n=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(n));
const GROUP='NBA|ui-strength|79e40e6c93f43adc3bb55984f15df445ae013ab2ccb7317f2ef30fc85c6e269a|nba-possession-audit-v11-rebound-possession|100000|simulated-score-v1';
const PRE='1270b05ba57e3ac4a929e6093815df041a921484',POST='cd574b13e59df45bae19e46889d9fed73bbc8813';
const validScore=x=>Number.isInteger(x)&&x>0;
function proofValid(p){
 return p?.schema==='nba-v2-historical-pregame-publication-v1'&&p.commit===PRE&&p.run_id===52637850113&&
 p.job_id===162892319436&&finite(stamp(p.push_at))&&finite(stamp(p.workflow_completed_at))&&stamp(p.push_at)<=stamp(p.workflow_completed_at)&&
 /^[a-f0-9]{64}$/.test(p.log_sha256||'');
}
function project(r){
 const f=r.forecast;
 return {key:r.key,group:r.group,sport:r.sport,mode:r.mode,engine_version:r.engine_version,model_version:r.model_version,
  game_id:r.game_id,starts_at:r.starts_at,captured_at:r.captured_at,home_team:r.home_team,away_team:r.away_team,draws:r.draws,seed:r.seed,
  forecast:{basis:f.basis,home:f.home,away:f.away,margin:f.margin,total:f.total,probabilities:f.probabilities,
   margin_interval:f.margin_interval,total_interval:f.total_interval},grade:null};
}
function fixture(r){
 return [r.key,r.game_id,r.group,r.sport,r.mode,r.engine_version,r.model_version,r.starts_at,r.captured_at,r.home_team,r.away_team,r.draws,r.seed];
}
function prepare(pre,post,feed,proof,asOf){
 if(!proofValid(proof)||!finite(asOf)||![pre.generated_at,post.generated_at,feed.generated_at].every(x=>finite(stamp(x)))||
 stamp(pre.generated_at)>stamp(proof.push_at)||stamp(proof.workflow_completed_at)>asOf||
 stamp(post.generated_at)>asOf||stamp(feed.generated_at)>asOf)throw Error('Invalid historical input chronology');
 const old=pre.records.filter(r=>r.group===GROUP),graded=post.records.filter(r=>r.group===GROUP&&r.grade),seen=new Set();
 if(new Set(old.map(r=>r.key)).size!==old.length||new Set(graded.map(r=>r.game_id)).size!==graded.length)throw Error('Duplicate historical forecasts');
 const rows=[],held=[];
 for(const r of graded){
  const hold=reason=>held.push({game_id:r.game_id,reason});
  const p=old.find(x=>x.key===r.key),matches=feed.games.filter(g=>String(g.id)===r.game_id);
  if(!p||p.grade!==null||!eq(fixture(p),fixture(r))||!eq(p.forecast,r.forecast)||!eq(p.input_timestamps,r.input_timestamps)){hold('PREGAME_FORECAST_NOT_IDENTICAL');continue;}
  const captured=stamp(p.captured_at),tip=stamp(p.starts_at),originalGrade=stamp(r.grade.graded_at);
  if(![captured,tip,originalGrade].every(finite)||captured>stamp(pre.generated_at)||captured>=tip||
     stamp(proof.workflow_completed_at)+999>=tip||originalGrade<=tip||originalGrade>stamp(post.generated_at)||
     !p.input_timestamps||Object.values(p.input_timestamps).some(t=>!finite(stamp(t))||stamp(t)>captured)){hold('PREGAME_CHRONOLOGY_HELD');continue;}
  const f=p.forecast,pr=f?.probabilities;
  if(p.sport!=='NBA'||p.mode!=='ui-strength'||p.draws!==100000||p.strength_error!==null||f?.basis!=='simulated-score-v1'||
     ![f?.home,f?.away,f?.margin,f?.total,pr?.home,pr?.away,pr?.tie].every(finite)||
     [pr.home,pr.away,pr.tie].some(x=>x<0||x>1)||Math.abs(pr.home+pr.away+pr.tie-1)>1e-8){hold('INVALID_SCORE_FORECAST');continue;}
  const g=matches.length===1?matches[0]:null,actual=g&&g.status==='STATUS_FINAL'&&Number(g.season_type)===2&&
   g.home===p.home_team&&g.away===p.away_team&&stamp(g.date)===tip&&stamp(feed.generated_at)>tip?gamePoints(g):null;
  if(!actual||!validScore(actual.homePoints)||!validScore(actual.awayPoints)||actual.homePoints===actual.awayPoints||
     actual.homePoints!==r.grade.actual?.home||actual.awayPoints!==r.grade.actual?.away){hold('FINAL_BOX_SCORE_MISMATCH');continue;}
  const frozen=project(p),result=grade(frozen,{home:actual.homePoints,away:actual.awayPoints,source:'existing NBA final box-score feed'},asOf);
  if(!result.grade||!eq(result.grade.errors,r.grade.errors)){hold('GRADE_ARITHMETIC_MISMATCH');continue;}
  if(seen.has(p.game_id))throw Error('Duplicate physical game');
  seen.add(p.game_id);rows.push({frozen,result,original_grade_at:r.grade.graded_at,forecast_sha256:hash(p.forecast)});
 }
 return {eligible:graded.length,rows,held};
}
async function verifyHistory(pre,post,feed,proof,{clock=Date.now,scoreboardLoad}={}){
 const asOf=clock(),prepared=prepare(pre,post,feed,proof,asOf),groups=new Map();
 for(const x of prepared.rows){let key=day(stamp(x.frozen.starts_at));if(!groups.has(key))groups.set(key,[]);groups.get(key).push(x);}
 const rows=[],held=[...prepared.held],reports=[];
 for(const group of groups.values()){
  const games=group.map(({frozen:f,result:r})=>({game_id:f.game_id,home_team:f.home_team,away_team:f.away_team,starts_at:f.starts_at,captured_at:f.captured_at,
   forecast:f.forecast,status:'GRADED',actual:r.grade.actual,errors:r.grade.errors,home_win_brier:(f.forecast.probabilities.home-Number(r.grade.actual.home>r.grade.actual.away))**2}));
  const p={schema:'nba-cohort-grading-v1',status:'RESEARCH_ONLY',results_commit:POST,results_generated_at:feed.generated_at,graded_as_of:iso(clock()),
   coverage:{graded:games.length},games,provider_requests:0,db_requests:0,market_settlement:'NOT_EVALUATED',calibration_verified:false,promotion:false};
  const report=await crosscheck({...p,digest:hash(p)},{clock,...(scoreboardLoad?{load:scoreboardLoad}:{})});reports.push(report);
  for(const x of group){
   const f=x.frozen,g=report.games.find(v=>v.game_id===f.game_id);
   if(g.status!=='GRADED'||g.scoreboard_status!=='VERIFIED'){held.push({game_id:f.game_id,reason:g.scoreboard_status});continue;}
   const observed=stamp(report.scoreboard.retrieved_at),r=grade(f,g.actual,observed);
   if(!r.grade||!eq(r.grade.errors,g.errors)||observed<stamp(p.graded_as_of))throw Error('Verification chronology mismatch');
   rows.push({...r,verified_outcome:{observed_at:iso(observed),source_report_digest:report.digest},
    historical_score_only:{pregame_commit:PRE,published_at:proof.workflow_completed_at,original_forecast_sha256:x.forecast_sha256,original_graded_at:x.original_grade_at,
    score_report_digest:report.digest,distribution_evidence:false,market_settlement:false}});
  }
 }
 if(rows.length+held.length!==prepared.eligible)throw Error('Historical coverage mismatch');
 const payload={schema:'nba-v2-historical-score-observations-v1',status:'RESEARCH_ONLY',group:GROUP,pregame_commit:PRE,graded_commit:POST,publication:proof,
  audited_at:iso(clock()),coverage:{existing_graded:prepared.eligible,verified:rows.length,held:held.length},rows,held,reports,
  scoreboard_requests:reports.reduce((n,r)=>n+r.scoreboard.requests,0),provider_requests:0,db_requests:0,promotion:false};
 return {...payload,digest:hash(payload)};
}
if(require.main===module)(async()=>{try{
 const [pre,post,feed,proof,out]=process.argv.slice(2),read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
 const r=await verifyHistory(read(pre),read(post),read(feed),read(proof));
 fs.writeFileSync(out,JSON.stringify(r,null,2)+'\n',{flag:'wx'});
 console.log('NBA_HISTORICAL_SCORE_IMPORT',JSON.stringify({coverage:r.coverage,held:r.held,scoreboard_requests:r.scoreboard_requests,provider_requests:0,db_requests:0,promotion:false}));
 if(!r.rows.length)process.exitCode=1;
}catch(e){console.log('NBA_HISTORICAL_SCORE_IMPORT_HELD',JSON.stringify({reason:e.message,promotion:false}));process.exitCode=1;}})();
module.exports={prepare,verifyHistory,GROUP,PRE,POST};
