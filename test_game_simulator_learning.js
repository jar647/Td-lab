'use strict';
const assert=require('node:assert/strict');
const {RUNS,selectNFL,capture,grade,shadow,summarize}=require('./game_simulator_learning');
const now=Date.now(),start=new Date(now+3600000).toISOString(),end=now+7200000;
const requested=[];
const api={nflGame(g,h,meta){requested.push(meta.modelMode||'baseline');if(meta.modelMode==='matchup-lineup')throw Error('missing lineup');return {modelVersion:meta.modelMode||'baseline'};}};
assert.equal(selectNFL({}, {}, {}, {}, api).mode,'matchup');
assert.deepEqual(requested,['baseline','matchup-lineup','matchup']);
const calls=[];
const fake={simulate(model,market,n,seed){calls.push([n,seed,market]);return {runCount:n,detailedGameCount:n,audit:{passed:true},projection:{home:110,away:105,margin:5,total:215},simulated:{home:110,away:105,homeWin:.6,awayWin:.4,tie:0,margin:{p10:-9,p90:19},total:{p10:190,p90:240}}};}};
const task={sport:'NBA',mode:'candidate-shadow',game_id:'a',starts_at:start,model:{home:'H',away:'A',possessionModel:{version:'v1',pace:100}}};
const a=capture([],task,'hash1',now,fake);
// Deliberately divergent score inputs: grade the displayed simulation, not its underlying scoring assumptions.
const divergent={simulate(model,market,n,seed){const r=fake.simulate(model,market,n,seed);return {...r,projection:{home:21.5,away:20.8,margin:.7,total:42.3},simulated:{...r.simulated,home:25.6,away:21.6}};}};
const nflCapture=capture([], {...task,sport:'NFL',mode:'matchup-lineup'},'hash1',now,divergent);
assert.equal(nflCapture.forecast.home,25.6);
assert.equal(nflCapture.forecast.away,21.6);
assert.equal(nflCapture.forecast.margin,4);
assert.equal(nflCapture.forecast.total,47.2);
assert.equal(nflCapture.forecast.underlying_projection.total,42.3);
assert.equal(nflCapture.forecast.basis,'simulated-score-v1');
assert(nflCapture.group.endsWith('|simulated-score-v1'));
const assistTask={...task,sport:'NFL',mode:'matchup-lineup',model:{...task.model,scoreCandidate:{version:'opponent-score-ridge-v1',margin:3},lineupScenario:{available:true}}};
const assist=capture([],assistTask,'hash1',now,divergent);
assert.deepEqual(assist.scheduled_assist_context,{version:'scheduled-nfl-assist-v1',frozen_at:assist.captured_at,score_candidate:{version:'opponent-score-ridge-v1',margin:3},lineup_available:true});
for(const variant of [{...assistTask,mode:'matchup'},{...assistTask,model:{...assistTask.model,lineupScenario:{available:false}}},{...assistTask,model:{...assistTask.model,scoreCandidate:{version:'opponent-score-ridge-v1',margin:Infinity}}}]){
 assert.equal(capture([],variant,'hash1',now,divergent).scheduled_assist_context,undefined);
}
assert.equal(nflCapture.scheduled_assist_context,undefined,'legacy and fallback inputs cannot be reconstructed');
assert.equal(capture([nflCapture],assistTask,'hash1',now,divergent),null,'never overwrite older frozen forecast');
const legacy=JSON.parse(JSON.stringify(nflCapture));
legacy.group=legacy.group.replace('|simulated-score-v1','');
legacy.key=JSON.stringify([legacy.group,legacy.game_id,legacy.starts_at]);
legacy.forecast={...legacy.forecast,home:21.5,away:20.8,margin:.7,total:42.3};
const oldCopy=JSON.stringify(legacy);
assert(capture([legacy],{...task,sport:'NFL',mode:'matchup-lineup'},'hash1',now,divergent));
assert.equal(JSON.stringify(legacy),oldCopy,'old immutable forecast cannot be rewritten');
assert.equal(grade(nflCapture,{home:24,away:21},end).grade.errors.margin,1);
assert(Math.abs(grade(nflCapture,{home:24,away:21},end).grade.errors.total-2.2)<1e-9);
assert.equal(grade(legacy,{home:24,away:21},end).grade.errors.margin,-2.3);
assert.equal(a.draws,100000);assert.equal(RUNS,100000);assert.deepEqual(calls[0],[100000,6472026,{}]);
assert.equal(capture([a],task,'hash1',now,fake),null);
assert.notEqual(capture([a],task,'hash2',now,fake).key,a.key);
assert.notEqual(capture([a],{...task,mode:'ui-strength'},'hash1',now,fake).key,a.key);
assert.throws(()=>capture([],task,'hash1',end,fake),/pregame/);
assert.throws(()=>capture([],task,'hash1',now,{simulate(){return {runCount:10000}}}),/integrity/);
assert.equal(grade(a,{home:100,away:105},now),a);
const graded=grade(a,{home:100,away:105,pace:98},end);
assert.deepEqual(graded.grade.errors,{home:10,away:0,margin:10,total:10});
assert.equal(graded.grade.pace_error,2);
assert.equal(grade(graded,{home:200,away:80},end+1),graded);
const late=grade(grade(a,{home:100,away:105},end),{home:100,away:105,pace:98},end+1000);
assert.equal(late.grade.graded_at,new Date(end).toISOString());
assert.equal(late.grade.pace_error,2);
assert.deepEqual(late.grade.errors,graded.grade.errors);
const nfl={...a,forecast:{...a.forecast,pace:120,team_stats:{H:{rush_yards:100,plays:60},A:{net_pass_yards:200,plays:60}}}};
const nflGrade=grade(nfl,{home:100,away:105,pace:125,team_stats:{H:{rush_yards:110,plays:65},A:{net_pass_yards:190,plays:60}}},end);
assert.deepEqual(nflGrade.grade.team_errors,{'H|rush_yards':-10,'H|plays':-5,'A|net_pass_yards':10,'A|plays':0});
assert.equal(summarize([nflGrade])[0].team_stats.rush_yards.mae,10);
const history=Array.from({length:30},(_,i)=>({...graded,game_id:'prior'+i,starts_at:new Date(now-7200000).toISOString(),grade:{...graded.grade,graded_at:new Date(now-3600000).toISOString()}}));
assert.equal(shadow(history.slice(0,29),a,now),null);
const candidate=shadow(history,a,now);
assert.equal(candidate.training_games,30);assert(candidate.home<110);assert(candidate.home>=107);
assert.equal(shadow(history.map(r=>({...r,grade:{...r.grade,graded_at:new Date(now+1000).toISOString()}})),a,now),null);
const result=summarize([graded])[0];
assert.equal(result.graded,1);assert.equal(result.errors.margin.mae,10);assert.equal(result.shadow.status,'INSUFFICIENT_OR_NO_IMPROVEMENT');
const duplicate={...graded,key:'rescheduled',captured_at:new Date(now+1000).toISOString()};
assert.equal(summarize([duplicate,graded])[0].unique_games,1);
assert.equal(summarize([duplicate,graded])[0].graded,1);
assert.equal(shadow([...history.slice(0,29),{...history[29],game_id:a.game_id}],a,now),null);
const replay=summarize([...history,graded])[0];
assert.equal(replay.historical_replay.games,1);
assert.equal(replay.historical_replay.raw.margin.mae,10);
assert(replay.historical_replay.candidate.margin.mae<10);
assert.equal(replay.shadow.games,0,'reconstructed forecasts cannot qualify promotion');
console.log('Game-only ledger: full draws, exact mode, immutable versions, chronological candidate and grading passed');

const marginResidual=require('./game_margin_residual_shadow');
const dayMs=86400000;
function residualGame(i,sport='NBA',overrides={}){
 const tip=now-(40-i)*dayMs,t=tip-3600000;
 const row={sport,mode:sport==='NBA'?'ui-strength':'matchup-lineup',group:sport+'-same',engine_version:'engine1',model_version:'same',game_id:'game'+i,
  home_team:i%2?'A':'B',away_team:i%2?'B':'A',draws:100000,captured_at:new Date(t).toISOString(),starts_at:new Date(tip).toISOString(),
  forecast:{basis:'simulated-score-v1',home:100,away:100,margin:0,total:200,probabilities:{home:.5,away:.5,tie:0}},
  grade:{graded_at:new Date(tip+3600000).toISOString(),actual:{home:i%2?104:96,away:i%2?96:104},errors:{home:i%2?-4:4,away:i%2?4:-4,margin:i%2?-8:8,total:0}}};
 return {...row,...overrides};
}
const prior=Array.from({length:36},(_,i)=>residualGame(i));
const target={...residualGame(40),game_id:'future',grade:null,home_team:'A',away_team:'B',captured_at:new Date(now).toISOString(),starts_at:start};
assert.equal(marginResidual.candidate(prior.slice(0,29),target,now),null);
const fitted=marginResidual.candidate(prior,target,now);
assert.equal(fitted.training_games,36);
assert(fitted.margin>0&&fitted.margin<=6);
assert.equal(fitted.home+fitted.away,fitted.total);
assert.equal(fitted.total,target.forecast.total);
const reverse=marginResidual.candidate(prior,{...target,home_team:'B',away_team:'A'},now);
assert(reverse.margin<0&&reverse.margin>=-6);
const laterGrade={...prior[0],game_id:'late',grade:{...prior[0].grade,graded_at:new Date(now+1).toISOString()}};
const wrongEngine={...prior[0],game_id:'different',engine_version:'engine2'};
const sameTarget={...prior[0],game_id:target.game_id};
assert.equal(marginResidual.trainingRows([...prior,wrongEngine,laterGrade,sameTarget],target,now).length,36);
const ungradedFirst={...prior[1],grade:null,captured_at:new Date(Date.parse(prior[1].captured_at)-1).toISOString()};
assert.equal(marginResidual.trainingRows([...prior,ungradedFirst],target,now).length,35);
assert.equal(marginResidual.candidate(prior,{...target,mode:'candidate-shadow'},now),null);
assert.equal(marginResidual.candidate(prior,target,now+1),null);
const nflPrior=Array.from({length:36},(_,i)=>residualGame(i,'NFL'));
const nflTarget={...target,...residualGame(40,'NFL'),game_id:'next-nfl',grade:null,captured_at:new Date(now).toISOString(),starts_at:start};
assert(Math.abs(marginResidual.candidate(nflPrior,nflTarget,now).adjustment)<=4);
const matchupTarget={...nflTarget,mode:'matchup',group:'nfl-matchup'};
assert.equal(marginResidual.candidate(nflPrior,matchupTarget,now),null);
const matchupPrior=nflPrior.map(r=>({...r,mode:'matchup',group:'nfl-matchup'}));
assert(marginResidual.candidate(matchupPrior,matchupTarget,now));
const frozenTarget={...target,margin_residual_shadow:fitted};
assert.equal(marginResidual.verifiedFrozen(frozenTarget),true);
assert.equal(marginResidual.verifiedFrozen({...frozenTarget,captured_at:new Date(now+1).toISOString()}),false);
const evaluated=grade(frozenTarget,{home:104,away:96},end);
assert.equal(evaluated.grade.margin_residual_error,fitted.margin-8);
const residualSummary=marginResidual.report([...prior,evaluated]);
assert.equal(residualSummary.prospective.games,1);
assert.equal(residualSummary.prospective.status,'INSUFFICIENT_PROSPECTIVE_GAMES');
assert(residualSummary.retrospective.games>1);
assert.equal(residualSummary.retrospective.status,'RETROSPECTIVE_DIAGNOSTIC_ONLY');
assert.equal(marginResidual.report(prior).prospective.games,0);
const primaryTask={...task,mode:'ui-strength'};
const firstPrimary=capture([],primaryTask,'hash1',now,fake);
const captureTraining=prior.map(r=>({...r,group:firstPrimary.group,mode:firstPrimary.mode,engine_version:firstPrimary.engine_version,model_version:firstPrimary.model_version,home_team:r.home_team==='A'?'H':'A',away_team:r.away_team==='A'?'H':'A'}));
const trainingCopy=JSON.stringify(captureTraining),frozenCapture=capture(captureTraining,primaryTask,'hash1',now,fake);
assert.equal(frozenCapture.margin_residual_shadow.version,marginResidual.VERSION);
assert.equal(frozenCapture.margin_residual_shadow.recorded_at,frozenCapture.captured_at);
assert.equal(frozenCapture.margin_residual_shadow.total,frozenCapture.forecast.total);
assert.equal(JSON.stringify(captureTraining),trainingCopy);
console.log('Team-residual margin shadow: prior-only, exact group, mirrored teams, bounded corrections, frozen grading and no automatic promotion PASS');

const ratingAnchor={version:'nba-possession-strength-events-v3',historyGames:240,ratingMargin:8,referenceMargin:3,originalMargin:2,targetMargin:7,pilotMargin:5};
const ratingTask={...primaryTask,model:{...primaryTask.model,possessionModel:{...primaryTask.model.possessionModel,strengthAnchor:ratingAnchor}}};
const ratingCapture=capture([],ratingTask,'hash1',now,fake);
assert.equal(ratingCapture.forecast.margin,5);
assert.equal(ratingCapture.opponent_strength_margin_shadow.margin,8);
assert.equal(ratingCapture.opponent_strength_margin_shadow.total,ratingCapture.forecast.total);
assert.equal(summarize([grade(ratingCapture,{home:114,away:106},end)])[0].opponent_strength_margin_research.rating_margin_mae,0);
assert.equal(summarize([grade(ratingCapture,{home:114,away:106},end)])[0].opponent_strength_margin_research.promotion,false);
console.log('Opponent-strength comparator: actual pregame capture and separate grading PASS');


const distribution=require('./game_nba_distribution_shadow');
const scoreBins={joint:{'115,105':60000,'100,105':40000},
 margin:{10:60000,'-5':40000},total:{220:60000,205:40000},
 homePoints:{115:60000,100:40000},awayPoints:{105:100000}};
const distributionApi={simulate(model,market,n,seed){const r=fake.simulate(model,market,n,seed);
 return {...r,scoreBins,simulated:{...r.simulated,home:109,away:105,homeWin:.6,awayWin:.4,tie:0}};
}};
const full=capture([],primaryTask,'hash1',now,distributionApi);
assert(distribution.verified(full));
assert.equal(full.nba_score_distribution.draws,100000);
assert.equal(full.nba_score_distribution.captured_at,full.captured_at);
assert.equal(full.forecast.margin,4);
assert.deepEqual(distribution.countsAtLine(full,'spread',-10).first,{win:0,loss:40000,push:60000});
assert.deepEqual(distribution.countsAtLine(full,'spread',-9.5).first,{win:60000,loss:40000,push:0});
assert.deepEqual(distribution.countsAtLine(full,'spread',5).first,{win:60000,loss:0,push:40000});
assert.deepEqual(distribution.countsAtLine(full,'spread',5).second,{win:0,loss:60000,push:40000});
// Every legal half-point spread agrees with independent final-score arithmetic.
const {spreadArithmetic}=require('./game_nba_spread_completion');
for(let half=-120;half<=120;half++){
 const line=half/2,counts={win:0,loss:0,push:0};
 for(const [score,n] of Object.entries(scoreBins.joint)){
  const [home,away]=score.split(',').map(Number);
  counts[spreadArithmetic({home,away},line).home.toLowerCase()]+=n;
 }
 assert.deepEqual(distribution.countsAtLine(full,'spread',line).first,counts);
}
console.log('NBA 241 exact spread lines agree with completed-score win/loss/push arithmetic PASS');

assert.deepEqual(distribution.countsAtLine(full,'moneyline',null).first,{win:60000,loss:40000,push:0});
assert.deepEqual(distribution.countsAtLine(full,'total',220).first,{win:0,loss:40000,push:60000});
assert.deepEqual(distribution.countsAtLine(full,'total',219.5).second,{win:40000,loss:60000,push:0});
assert.throws(()=>distribution.countsAtLine(full,'spread',1.25),/Invalid market line/);
assert.throws(()=>distribution.countsAtLine(firstPrimary,'spread',-5),/No verified/);
const bad=JSON.parse(JSON.stringify(full));bad.nba_score_distribution.margin[0][1]--;
assert(!distribution.verified(bad));
assert(!distribution.verified({...full,game_id:'wrong'}));
assert(!distribution.verified({...full,captured_at:full.starts_at}));
assert(!distribution.verified({...full,forecast:{...full.forecast,probabilities:{home:.7,away:.3,tie:0}}}));
const corruptApi={simulate(...args){const r=distributionApi.simulate(...args);return {...r,scoreBins:{...scoreBins,margin:{10:50000,'-5':50000}}};}};
assert.equal(capture([],primaryTask,'hash1',now,corruptApi).nba_score_distribution,null);
const wrongJointApi={simulate(...args){const r=distributionApi.simulate(...args);return {...r,scoreBins:{...scoreBins,joint:{'115,105':59999,'100,105':40001}}};}};
assert.equal(capture([],primaryTask,'hash1',now,wrongJointApi).nba_score_distribution,null);
assert.equal(capture([], {...primaryTask,sport:'NFL'},'hash1',now,distributionApi).nba_score_distribution,undefined);
const post=grade(full,{home:115,away:105},end);
assert.deepEqual(post.nba_score_distribution,full.nba_score_distribution);
assert.equal(distribution.report([full,post]).frozen_distributions,1);
assert.equal(distribution.report([firstPrimary,{...full,captured_at:new Date(Date.parse(firstPrimary.captured_at)+1000).toISOString()}]).frozen_distributions,0);
assert.equal(summarize([post])[0].nba_distribution_research.promotion,false);
console.log('NBA frozen score distributions: joint reconciliation, exact home spread orientation, pushes, totals, moneyline, immutable pregame evidence, NFL untouched PASS');

const atsValidation=require('./game_nba_ats_validation');
const asOf=new Date(end+1000).toISOString();
function atsEntry(r,overrides={}){
 const f=Date.parse(r.captured_at),o=new Date(f+60000).toISOString(),b=new Date(f+90000).toISOString(),x=new Date(f+120000).toISOString();
 return {entry_key:'synthetic-entry-'+r.game_id,sport:'NBA',cohort:r.mode==='candidate-shadow'?'scheduled_candidate':'scheduled_primary',
  game_id:r.game_id,forecast_ref:r.key,model_version:r.model_version,provider_event_id:'synthetic-'+r.game_id,market:'spreads',
  forecast_at:r.captured_at,forecast_start:r.starts_at,tipoff:r.starts_at,board_fetched_at:b,observed_at:o,last_observed_at:o,recorded_at:x,
  model_value:r.forecast.margin,market_value:9.5,first_line:-9.5,second_line:9.5,first_price:-110,second_price:-110,...overrides};
}
const forward=atsEntry(post);
const review=(rows,entries)=>atsValidation.audit(rows,entries,{asOf,settlementVerified:true});
let ar=review([post],[forward]);
assert.equal(ar.coverage.eligible,1);
assert.equal(ar.groups[0].favorite_more_likely,1);
assert.equal(ar.groups[0].predicted_favorite_cover_rate,.6);
assert.equal(ar.groups[0].observed_favorite_cover_rate,1);
assert.equal(ar.groups[0].observed_underdog_cover_rate,0);
assert(Math.abs(ar.groups[0].model_conditional_brier-.16)<1e-9);
assert.equal(ar.groups[0].market_conditional_brier,.25);
assert.equal(ar.groups[0].promotion,false);
let push=review([post],[atsEntry(post,{market_value:10,first_line:-10,second_line:10})]).groups[0];
assert.equal(push.push_games,1);assert.equal(push.decisive_favorite_games,0);assert.equal(push.model_conditional_brier,null);
let awayFav=review([grade(full,{home:100,away:105},end)],[atsEntry(full,{market_value:-4.5,first_line:4.5,second_line:-4.5})]).groups[0];
assert.equal(awayFav.underdog_more_likely,1);assert.equal(awayFav.predicted_favorite_cover_rate,.4);assert.equal(awayFav.observed_favorite_cover_rate,1);
let pickem=review([post],[atsEntry(post,{market_value:0,first_line:0,second_line:0})]).groups[0];
assert.equal(pickem.pickem_games,1);assert.equal(pickem.decisive_favorite_games,0);
assert.equal(review([post],[forward,{...forward,entry_key:'revision'}]).coverage.duplicate_or_ambiguous,2);
assert.equal(review([post],[{...forward,forecast_ref:'missing'}]).coverage.missing_forecast,1);
assert.equal(review([post],[{...forward,model_version:'other'}]).coverage.forecast_mismatch,1);
assert.equal(review([post],[{...forward,second_line:8}]).coverage.invalid_pair_or_timing,1);
assert.equal(review([post],[{...forward,recorded_at:post.starts_at}]).coverage.invalid_pair_or_timing,1);
assert.equal(review([post],[{...forward,forecast_start:new Date(Date.parse(post.starts_at)+1).toISOString()}]).coverage.forecast_mismatch,1);
assert.equal(review([firstPrimary],[atsEntry(firstPrimary)]).coverage.missing_distribution,1);
assert.equal(review([full],[atsEntry(full)]).coverage.awaiting_grade,1);
assert.equal(review([{...post,grade:{...post.grade,graded_at:new Date(end+2000).toISOString()}}],[forward]).coverage.invalid_grade,1);
assert.equal(review([post],[{...forward,market_value:-9.5}]).coverage.invalid_pair_or_timing,1);
const blocked=atsValidation.audit([post],[forward],{asOf});
assert.equal(blocked.status,'SETTLEMENT_UNVERIFIED');assert.equal(blocked.groups.length,0);
assert(!JSON.stringify(ar).includes(forward.entry_key));assert(!JSON.stringify(ar).includes(forward.provider_event_id));
console.log('NBA ATS calibration: exact forecast/quote join, strict chronology, favorite/underdog and push grading, no raw odds exported PASS');

const slateReceipt=require('./game_nba_slate_receipt');
const item=slateReceipt.privateFree(full),provenance={input_commit:'a'.repeat(40),engine_commit:'b'.repeat(40),started_at:new Date(now-1000).toISOString()};
const cov=[{game_id:item.game_id,home_team:item.home_team,away_team:item.away_team,starts_at:item.starts_at,status:'CAPTURED'}];
const receipt=slateReceipt.seal(provenance,cov,[item],new Date(Date.parse(item.captured_at)+1000).toISOString());
assert(slateReceipt.verify(receipt));
assert(!slateReceipt.verify({...receipt,records:[{...item,forecast:{...item.forecast,margin:100}}]}));
assert.throws(()=>slateReceipt.seal(provenance,cov.concat(cov),[item],receipt.completed_at),/Invalid receipt/);
assert.throws(()=>slateReceipt.seal(provenance,cov,[{...item,grade:post.grade}],receipt.completed_at),/Invalid receipt/);
assert.throws(()=>slateReceipt.seal(provenance,[{...cov[0],status:'PREGAME_MODEL_HELD'}],[item],receipt.completed_at),/Invalid receipt/);
const finalGame={id:item.game_id,home:item.home_team,away:item.away_team,date:item.starts_at,season_type:2,status:'STATUS_FINAL',
 players:[...Array.from({length:8},(_,i)=>({team:item.home_team,stats:{PTS:i===0?17:14}})),
          ...Array.from({length:8},(_,i)=>({team:item.away_team,stats:{PTS:i===0?14:13}}))]};
const gradeFeed={generated_at:new Date(end-1).toISOString(),games:[finalGame]};
const resultSlate=slateReceipt.gradeSlate(receipt,gradeFeed,end);
assert.equal(resultSlate.coverage.graded,1);
assert.equal(resultSlate.graded[0].grade.actual.home,115);
assert.equal(resultSlate.graded[0].grade.actual.away,105);
assert.equal(resultSlate.receipt_digest,receipt.digest);
assert.equal(receipt.records[0].grade,null);
assert.equal(slateReceipt.gradeSlate(receipt,{...gradeFeed,games:[{...finalGame,status:'STATUS_SCHEDULED'}]},end).coverage.awaiting_final,1);
assert.equal(slateReceipt.gradeSlate(receipt,{...gradeFeed,games:[{...finalGame,home:'other'}]},end).coverage.fixture_mismatch,1);
assert.throws(()=>slateReceipt.gradeSlate(receipt,{...gradeFeed,generated_at:new Date(end+1).toISOString()},end),/Invalid grading input/);
console.log('NBA prospective slate receipt: verified independent forecasts, immutable evidence, strict final grading, no raw odds PASS');
// Automatic refresh gating: no live network use in regressions.
{
 const minute=60000,base=Date.parse('2026-12-31T20:00:00Z'),ts=t=>new Date(t).toISOString();
 let clock=base,calls=0;
 const old={status:'ok',generated_at:ts(base-180*minute),injuries:[]};
 const fresh=()=>({source:'ESPN',status:'ok',generated_at:ts(clock),response_sha256:'d'.repeat(64),injuries:Array.from({length:5},(_,i)=>({player:'Synthetic '+i,status:'Out'}))});
 const data={feed:{generated_at:ts(base)},rosters:{generated_at:ts(base)},injuries:old,gameContext:{}};
 const game=(mins,id='fixture')=>({id,date:ts(base+mins*minute),home:'Home',away:'Away'});
 const gate=slateReceipt.availabilityGate(data,()=>{calls++;return fresh();},()=>clock);
 assert.equal(gate.select(game(91)).status,'READY');assert.equal(calls,0);
 assert.equal(gate.select(game(20)).status,'TOO_CLOSE_TO_TIP');assert.equal(calls,0);
 assert.equal(gate.select(game(90)).source,'ESPN_REFRESH');assert.equal(calls,1);
 assert.equal(gate.select(game(80,'other')).source,'ESPN_REFRESH');assert.equal(calls,1);
 assert.equal(gate.evidence().status,'REFRESHED');assert.equal(gate.evidence().records,5);
 clock=base+16*minute;
 assert.equal(gate.select(game(80)).status,'STALE_AVAILABILITY_HELD');assert.equal(calls,1);
 assert.equal(gate.select(game(120)).status,'READY');assert.equal(calls,1);
 clock=base;calls=0;
 const failed=slateReceipt.availabilityGate(data,()=>{calls++;throw Error('offline');},()=>clock);
 assert.equal(failed.select(game(80)).status,'AVAILABILITY_REFRESH_FAILED');
 assert.equal(failed.select(game(75)).status,'AVAILABILITY_REFRESH_FAILED');assert.equal(calls,1);
 assert.equal(failed.select(game(100)).status,'READY');assert.deepEqual(failed.evidence(),{status:'FAILED',attempts:1});
 const staleOther=slateReceipt.availabilityGate({...data,rosters:{generated_at:ts(base-73*60*minute)}},()=>{throw Error('must not pull');},()=>clock);
 assert.equal(staleOther.select(game(80)).status,'PREGAME_MODEL_HELD');assert.equal(staleOther.evidence().attempts,0);
 const current=slateReceipt.availabilityGate({...data,gameContext:{availability:{...old,generated_at:ts(base-15*minute)}}},()=>{throw Error('must not pull');},()=>clock);
 assert.equal(current.select(game(80)).status,'READY');assert.equal(current.evidence().attempts,0);
 const invalids=[()=>({...fresh(),generated_at:ts(base+1)}),()=>({...fresh(),generated_at:ts(base-1)}),()=>({...fresh(),injuries:[]}),()=>({...fresh(),response_sha256:'bad'})];
 for(const loader of invalids){
  const invalid=slateReceipt.availabilityGate(data,loader,()=>clock);
  assert.equal(invalid.select(game(80)).status,'AVAILABILITY_REFRESH_FAILED');
 }
 const late=slateReceipt.availabilityGate(data,()=>{clock=base+61*minute;return fresh();},()=>clock);
 assert.equal(late.select(game(80)).status,'TOO_CLOSE_TO_TIP');assert.equal(late.evidence().attempts,1);
 // Old receipts remain valid; refreshed version uses explicit per-game provenance.
 const started=Date.parse(item.captured_at),p2={...provenance,availability_refresh:{status:'NOT_NEEDED',attempts:0}};
 const c2={...cov[0],simulation_started_at:ts(started),availability_timestamp:ts(started-1000),availability_source:'PINNED_FEED'};
 const r2=slateReceipt.seal(p2,[c2],[item],receipt.completed_at);
 assert(slateReceipt.verify(r2));assert(slateReceipt.verify(receipt));
 assert.equal(slateReceipt.gradeSlate(r2,gradeFeed,end).coverage.graded,1);
 assert.throws(()=>slateReceipt.seal(p2,[{...c2,availability_source:'ESPN_REFRESH'}],[item],receipt.completed_at),/Invalid receipt/);
 assert.throws(()=>slateReceipt.seal(p2,[{...c2,availability_timestamp:ts(started+1)}],[item],receipt.completed_at),/Invalid receipt/);
 assert.throws(()=>slateReceipt.seal({...p2,availability_refresh:{status:'FAILED',attempts:2}},[c2],[item],receipt.completed_at),/Invalid receipt/);
 const refreshProof={status:'REFRESHED',attempts:1,source:'ESPN',retrieved_at:ts(started),response_sha256:'a'.repeat(64),normalized_snapshot_sha256:'b'.repeat(64),records:5};
 assert(slateReceipt.verify(slateReceipt.seal({...p2,availability_refresh:refreshProof},[{...c2,availability_source:'ESPN_REFRESH',availability_timestamp:ts(started)}],[item],receipt.completed_at)));
 assert.throws(()=>slateReceipt.seal({...p2,availability_refresh:refreshProof},[{...c2,availability_source:'ESPN_REFRESH'}],[item],receipt.completed_at),/Invalid receipt/);
 console.log('NBA automatic availability recovery: one-attempt cap, freshness boundaries, context reuse, failure/expiry holds, prior receipt compatibility, provenance PASS');
}
{
 // Exercise the entire automatic capture path (synthetic scores, real receipt
 // and distribution validators). Never call a provider from a regression.
 const clock=Date.now,base=Date.parse('2026-12-31T20:00:00Z'),minute=60000,ts=t=>new Date(t).toISOString();
 const games=[20,60,80,120].map((m,i)=>({id:'auto-'+i,date:ts(base+m*minute),home:'H',away:'A',status:'STATUS_SCHEDULED',season_type:2}));
 const stale={status:'ok',generated_at:ts(base-180*minute),injuries:[]};
 const data={feed:{generated_at:ts(base),games},injuries:stale,rosters:{generated_at:ts(base)},gameContext:{}};
 const fresh={source:'ESPN',status:'ok',generated_at:ts(base),response_sha256:'d'.repeat(64),injuries:Array.from({length:5},(_,i)=>({player:'Synthetic '+i,status:'Out'}))};
 let pulls=0,builds=[],draws=0;
 const api={
  nbaGame(g,feed,options){
   builds.push([g.id,options.injuries.generated_at]);
   return {home:g.home,away:g.away,possessionModel:{version:'synthetic',strengthAnchor:ratingAnchor,inputTimes:{injuries:options.injuries.generated_at}}};
  },
  simulate(...args){
   draws++;const s=distributionApi.simulate(...args);
   return {...s,audit:{passed:true,calibrationVerified:false},market:{homeSpread:null,total:null}};
  }
 };
 try{
  Date.now=()=>base;
  const r=slateReceipt.runData(data,'a'.repeat(40),'b'.repeat(40),{loader:()=>{pulls++;return fresh;},api,engineVersion:'synthetic'});
  assert(slateReceipt.verify(r));assert.equal(r.records.length,3);assert.equal(draws,3);assert.equal(pulls,1);
  assert.deepEqual(r.coverage.map(c=>c.status),['TOO_CLOSE_TO_TIP','CAPTURED','CAPTURED','CAPTURED']);
  assert(r.coverage.slice(1).every(c=>c.availability_source==='ESPN_REFRESH'&&c.availability_timestamp===fresh.generated_at));
  assert(builds.every(([,t])=>t===fresh.generated_at));assert.equal(r.provider_requests,0);assert.equal(r.db_requests,0);
  assert(!JSON.stringify(r).includes('Synthetic 0'));
  pulls=0;builds=[];draws=0;
  const held=slateReceipt.runData(data,'a'.repeat(40),'b'.repeat(40),{loader:()=>{pulls++;throw Error('offline');},api,engineVersion:'synthetic'});
  assert(slateReceipt.verify(held));assert.equal(pulls,1);assert.equal(draws,1);
  assert.deepEqual(held.coverage.map(c=>c.status),['TOO_CLOSE_TO_TIP','AVAILABILITY_REFRESH_FAILED','AVAILABILITY_REFRESH_FAILED','CAPTURED']);
  assert.equal(held.coverage[3].availability_source,'PINNED_FEED');
  assert.deepEqual(builds,[['auto-3',stale.generated_at]]);
 }finally{Date.now=clock;}
 console.log('NBA automatic availability orchestration: full synthetic capture/receipt route and failed-source holds PASS');
}
{
 // Verify the exact original/recovery join and honest grading states.
 const cohort=require('./game_nba_cohort_grading'),hash=x=>require('node:crypto').createHash('sha256').update(JSON.stringify(x)).digest('hex');
 const realClock=Date.now,base=Date.parse('2026-12-31T20:00:00Z'),minute=60000,ts=t=>new Date(t).toISOString();
 let a,b,original,recovery;
 const mk=(id,tip,at)=>{Date.now=()=>at;return slateReceipt.privateFree(capture([],{...primaryTask,game_id:id,starts_at:ts(tip)},'same-engine',at,distributionApi));};
 const fx=(r,status)=>({game_id:r.game_id,home_team:r.home_team,away_team:r.away_team,starts_at:r.starts_at,status});
 try{
  a=mk('cohort-a',base+120*minute,base+minute);
  b=mk('cohort-b',base+90*minute,base+20*minute);
  original=slateReceipt.seal({input_commit:'a'.repeat(40),engine_commit:'b'.repeat(40),started_at:ts(base)},[fx(a,'CAPTURED'),fx(b,'FULL_SIMULATION_HELD')],[a],ts(base+2*minute));
  const rr=slateReceipt.seal({input_commit:'a'.repeat(40),engine_commit:'c'.repeat(40),started_at:ts(base+19*minute)},[fx(b,'CAPTURED')],[b],ts(base+21*minute));
  const payload={schema:'nba-held-recovery-v1',original_receipt_digest:original.digest,availability:{source:'ESPN',retrieved_at:ts(base+18*minute),response_sha256:'d'.repeat(64),normalized_snapshot_sha256:'e'.repeat(64),records:5,requests:1},receipt:rr};
  recovery={...payload,digest:hash(payload)};
 }finally{Date.now=realClock;}
 const expected={original:original.digest,recovery:recovery.digest,ids:[a.game_id,b.game_id]},asOf=base+5*60*minute,commit='f'.repeat(40);
 const final=r=>({id:r.game_id,home:r.home_team,away:r.away_team,date:r.starts_at,season_type:2,status:'STATUS_FINAL',players:finalGame.players});
 const feed={generated_at:ts(asOf-1),games:[final(a),final(b)]};
 const frozen=JSON.stringify([original,recovery]);
 const report=cohort.gradeCohort(original,recovery,feed,commit,asOf,expected);
 assert.equal(report.frozen,2);assert.equal(report.draws,200000);assert.equal(report.coverage.graded,2);
 assert.equal(report.summary.margin_mae,6);assert.equal(report.summary.total_mae,6);assert.equal(report.summary.winner_accuracy,1);assert(Math.abs(report.summary.home_win_brier-.16)<1e-9);
 assert.equal(report.promotion,false);assert.equal(report.market_settlement,'NOT_EVALUATED');assert.equal(JSON.stringify([original,recovery]),frozen);
 const partial=cohort.gradeCohort(original,recovery,{...feed,games:[final(a),{...final(b),status:'STATUS_IN_PROGRESS'}]},commit,asOf,expected);
 assert.equal(partial.coverage.graded,1);assert.equal(partial.coverage.awaiting_final,1);
 const waiting=cohort.gradeCohort(original,recovery,{...feed,generated_at:ts(base+minute)},commit,asOf,expected);
 assert.equal(waiting.coverage.awaiting_fresh_feed,2);assert.equal(waiting.summary.margin_mae,null);
 const mismatch=cohort.gradeCohort(original,recovery,{...feed,games:[final(a),{...final(b),home:'wrong'}]},commit,asOf,expected);
 assert.equal(mismatch.coverage.fixture_mismatch,1);
 const duplicates=cohort.gradeCohort(original,recovery,{...feed,games:[final(a),final(a),final(b)]},commit,asOf,expected);
 assert.equal(duplicates.coverage.fixture_mismatch,1);assert.equal(duplicates.coverage.graded,1);
 const early=cohort.gradeCohort(original,recovery,{...feed,generated_at:ts(base+30*minute)},commit,base+30*minute,expected);
 assert.equal(early.coverage.invalid_final,2);
 assert.throws(()=>cohort.gradeCohort(original,recovery,{...feed,generated_at:ts(asOf+1)},commit,asOf,expected),/provenance/);
 assert.throws(()=>cohort.gradeCohort(original,{...recovery,original_receipt_digest:'0'.repeat(64)},feed,commit,asOf,expected),/provenance/);
 assert.throws(()=>cohort.gradeCohort(original,recovery,feed,commit,asOf,{...expected,ids:[a.game_id]}),/cohort/);
 assert.throws(()=>cohort.gradeCohort(original,recovery,feed,commit,asOf,{...expected,recovery:'0'.repeat(64)}),/verification/);
 const marketCoverage=require('./game_nba_cohort_market_coverage').coverage,at=ts(asOf);
 const q=atsEntry(a),qb=atsEntry(b);
 const empty=marketCoverage(original,recovery,[],at,expected);
 assert.equal(empty.exact_pregame_pairs,0);assert.equal(empty.missing_exact_pairs,2);
 const complete=marketCoverage(original,recovery,[q,qb],at,expected);
 assert.equal(complete.exact_pregame_pairs,2);assert.equal(complete.coverage.awaiting_grade,2);assert.equal(complete.settlement_verified,false);
 assert.equal(complete.status,'EXACT_PAIRS_AWAITING_VERIFIED_SETTLEMENT');
 assert(!JSON.stringify(complete).includes(q.entry_key));assert(!JSON.stringify(complete).includes('first_price'));
 assert.equal(marketCoverage(original,recovery,[{...q,forecast_ref:'another-model'}],at,expected).exact_pregame_pairs,0);
 assert.equal(marketCoverage(original,recovery,[q,{...q,entry_key:'duplicate'}],at,expected).coverage.duplicate_or_ambiguous,2);
 assert.equal(marketCoverage(original,recovery,[{...q,observed_at:ts(base-60*minute)}],at,expected).coverage.invalid_pair_or_timing,1);
 assert.throws(()=>marketCoverage(original,recovery,[{...q,game_id:'other-game'}],at,expected),/scope/);
 assert.throws(()=>marketCoverage(original,recovery,[{...q,cohort:'scheduled_candidate'}],at,expected),/scope/);
 console.log('NBA frozen cohort private market evidence: exact references only, no stale or duplicate pairs, aggregate-only and settlement held PASS');
 console.log('NBA frozen cohort grading: exact digests, recovered identity, no duplicate/replay, verified finals, stale/partial/future holds, metrics and immutable research-only evidence PASS');
}
{
 const {bind}=require('./game_nba_board_binding'),minute=60000,t=Date.parse(receipt.completed_at)+minute,ts=x=>new Date(x).toISOString();
 const row=(side,line,odds)=>({provider_event_id:'synthetic-board-event',home:item.home_team,away:item.away_team,commence_time:item.starts_at,
  market:'spreads',provider_market:'spreads',line_type:'main',player_name:null,threshold:null,side,line,american_odds:odds,observed_at:ts(t-1000)});
 const quotes=[row(item.home_team,-4.5,-110),row(item.away_team,4.5,-110)];
 const manifest={sport:'basketball_nba',fetched_at:ts(t),quote_count:2};
 const chunk=(rows,index=0,event='synthetic-board-event')=>({sport:manifest.sport,fetched_at:manifest.fetched_at,provider_event_id:event,chunk_index:index,quote_count:rows.length,markets:rows});
 const valid=bind(receipt,manifest,[chunk(quotes)],t);
 assert.equal(valid.report.coverage.bound,1);
 assert.equal(valid.privateEntries[0].forecast_ref,item.key);assert.equal(valid.privateEntries[0].first_line,-4.5);
 assert.equal(valid.privateEntries[0].market_value,4.5);assert.equal(valid.privateEntries[0].model_value,item.forecast.margin);
 assert.equal(valid.report.settlement_verified,false);assert.equal(valid.report.provider_requests,0);assert.equal(valid.report.db_writes,0);
 assert(!JSON.stringify(valid.report).includes('synthetic-board-event'));assert(!JSON.stringify(valid.report).includes('first_price'));
 assert.equal(bind(receipt,manifest,[chunk(quotes)],Date.parse(item.starts_at)).report.coverage.not_pregame,1);
 assert.equal(bind(receipt,{...manifest,fetched_at:ts(t-6*minute)},[],t).report.coverage.stale_board,1);
 assert.equal(bind(receipt,manifest,[chunk(quotes.map(q=>({...q,observed_at:ts(Date.parse(item.captured_at)-1)})))],t).report.coverage.quote_precedes_forecast,1);
 assert.equal(bind(receipt,manifest,[chunk(quotes.map(q=>({...q,home:'Other'})))],t).report.coverage.missing_fixture,1);
 assert.equal(bind(receipt,manifest,[chunk([quotes[0],{...quotes[1],line_type:'alternate'}])],t).report.coverage.missing_or_ambiguous_pair,1);
 assert.equal(bind(receipt,manifest,[chunk([quotes[0],{...quotes[1],line:5}])],t).report.coverage.invalid_quote,1);
 assert.equal(bind(receipt,manifest,[chunk([quotes[0],{...quotes[1],observed_at:ts(t+1)}])],t).report.coverage.invalid_quote,1);
 assert.equal(bind(receipt,{...manifest,quote_count:4},[chunk(quotes),chunk(quotes.map(q=>({...q,provider_event_id:'second'})),0,'second')],t).report.coverage.ambiguous_fixture,1);
 assert.equal(bind(receipt,manifest,[chunk([quotes[0]]),chunk([quotes[1]],1)],t).report.coverage.bound,1);
 assert.throws(()=>bind(receipt,manifest,[chunk([quotes[0]])],t),/count mismatch/);
 assert.throws(()=>bind(receipt,manifest,[chunk([quotes[0]]),chunk([quotes[1]])],t),/Duplicate board/);
 assert.throws(()=>bind(receipt,manifest,[{...chunk(quotes),fetched_at:ts(t-1)}],t),/Incomplete board/);
 assert.throws(()=>bind({...receipt,digest:'bad'},manifest,[chunk(quotes)],t),/Unverified/);
 console.log('NBA private board binding: complete generation, exact home/away/tip, post-freeze fresh main pair, no odds output, no settlement promotion PASS');
}

{
 const {gameMarketCoverage}=require('./game_nba_board_binding'),minute=60000,t=Date.parse(receipt.completed_at)+minute,ts=x=>new Date(x).toISOString();
 const row=(market,side,line)=>({provider_event_id:'synthetic-coverage-event',home:item.home_team,away:item.away_team,commence_time:item.starts_at,
  market,provider_market:market,line_type:'main',player_name:null,threshold:null,side,line,american_odds:-110,observed_at:ts(t-1000)});
 const rows=[row('spreads',item.home_team,-4.5),row('spreads',item.away_team,4.5),row('h2h',item.home_team,null),row('h2h',item.away_team,null),row('totals','Over',220.5),row('totals','Under',220.5)];
 const manifest={sport:'basketball_nba',fetched_at:ts(t),quote_count:rows.length};
 const chunk=(marketRows,index=0)=>({sport:manifest.sport,fetched_at:manifest.fetched_at,provider_event_id:'synthetic-coverage-event',chunk_index:index,quote_count:marketRows.length,markets:marketRows});
 const run=rs=>gameMarketCoverage(receipt,{...manifest,quote_count:rs.length},[chunk(rs)],t);
 const all=run(rows);
 assert.equal(all.frozen,1);
 for(const market of ['spreads','h2h','totals'])assert.equal(all.coverage[market].bound,1);
 assert.equal(all.promotion,false);assert.equal(all.settlement_verified,false);
 assert(!JSON.stringify(all).includes('synthetic-coverage-event'));assert(!JSON.stringify(all).includes('american_odds'));
 const change=(i,p)=>rows.map((x,j)=>j===i?{...x,...p}:x);
 assert.equal(run(change(3,{line:0})).coverage.h2h.invalid_quote,1);
 assert.equal(run(change(5,{line:221.5})).coverage.totals.invalid_quote,1);
 assert.equal(run(change(5,{line_type:'alternate'})).coverage.totals.missing_or_ambiguous_pair,1);
 assert.equal(run([...rows,rows[4]]).coverage.totals.missing_or_ambiguous_pair,1);
 assert.equal(run(change(2,{observed_at:ts(Date.parse(item.captured_at)-1)})).coverage.h2h.quote_precedes_forecast,1);
 assert.equal(run(change(4,{observed_at:ts(t+1)})).coverage.totals.invalid_quote,1);
 assert.equal(run(change(4,{observed_at:ts(t-121001)})).coverage.totals.invalid_quote,1);
 assert.equal(run(change(2,{american_odds:0})).coverage.h2h.invalid_quote,1);
 assert.equal(run(change(4,{player_name:'not game total'})).coverage.totals.invalid_quote,1);
 assert.equal(run(change(5,{line:221.5})).coverage.spreads.bound,1);
 assert.equal(gameMarketCoverage(receipt,manifest,[chunk(rows)],Date.parse(item.starts_at)).coverage.h2h.not_pregame,1);
 assert.equal(gameMarketCoverage(receipt,{...manifest,fetched_at:ts(t-6*minute)},[],t).coverage.totals.stale_board,1);
 assert.throws(()=>gameMarketCoverage(receipt,manifest,[chunk(rows.slice(1))],t),/count mismatch/);
 assert.throws(()=>gameMarketCoverage({...receipt,digest:'bad'},manifest,[chunk(rows)],t),/Unverified/);
 console.log('NBA exact game market coverage: spreads, moneyline and totals; chronology, alternate rejection, isolated market failures, aggregate-only PASS');
}

{
 const crypto=require('node:crypto'),D=require('./game_nba_distribution_shadow');
 const game_id=full.game_id;
 const leg=(market,side,line)=>({game_id,market,side,line});
 const ml=leg('h2h','home',null),over=leg('totals','over',210.5),under=leg('totals','under',210.5);
 assert.equal(full.nba_score_distribution.version,D.JOINT_VERSION);
 assert.deepEqual(full.nba_score_distribution.joint,[[100,105,40000],[115,105,60000]]);
 const positive=D.jointGameCounts(full,[ml,over]);
 assert.equal(positive.all_win_count,60000);assert.equal(positive.all_win_probability,.6);
 assert.notEqual(positive.all_win_probability,.6*.6);
 assert(positive.monte_carlo_lower_bound<.6);
 assert.equal(D.jointGameCounts(full,[ml,under]).all_win_count,0);
 const push=D.jointGameCounts(full,[leg('spreads','home',-10),over]);
 assert.deepEqual(push.outcome_counts,[{outcomes:['loss','loss'],count:40000},{outcomes:['push','win'],count:60000}]);
 assert.equal(push.all_win_count,0);
 const away=D.jointGameCounts(full,[leg('spreads','away',4.5),under]);
 assert.equal(away.all_win_count,40000);
 const triple=D.jointGameCounts(full,[ml,leg('spreads','home',-9.5),over]);
 assert.equal(triple.all_win_count,60000);
 assert.equal(triple.settlement_verified,false);assert.equal(triple.validated,false);assert.equal(triple.promotion,false);
 assert.equal(triple.outcome_counts.reduce((s,x)=>s+x.count,0),100000);
 assert.throws(()=>D.jointGameCounts(full,[ml,{...over,game_id:'other'}]),/Invalid or duplicate/);
 assert.throws(()=>D.jointGameCounts(full,[ml,,over]),/Invalid or duplicate/);
 assert.throws(()=>D.jointGameCounts(full,[ml,leg('h2h','away',null)]),/Invalid or duplicate/);
 assert.throws(()=>D.jointGameCounts(full,[ml,leg('totals','over',210.25)]),/Invalid same-game/);
 assert.throws(()=>D.jointGameCounts(full,[ml,leg('player_points','over',20.5)]),/Invalid same-game/);
 const tampered=JSON.parse(JSON.stringify(full));tampered.nba_score_distribution.joint[0][2]++;
 assert(!D.verified(tampered));
 const {joint,digest,...oldFields}=full.nba_score_distribution;
 const old={...oldFields,version:D.VERSION};
 const legacy={...full,nba_score_distribution:{...old,digest:crypto.createHash('sha256').update(JSON.stringify(old)).digest('hex')}};
 assert(D.verified(legacy),'original marginal-only receipts remain readable');
 assert.deepEqual(D.countsAtLine(legacy,'spread',-9.5),D.countsAtLine(full,'spread',-9.5));
 assert.throws(()=>D.jointGameCounts(legacy,[ml,over]),/No verified frozen joint/);
 // Re-seal an old-style receipt using the original field contract; never
 // mutate an existing receipt or pretend the old marginals encode joint draws.
 const oldReceipt=slateReceipt.seal(provenance,cov,[slateReceipt.privateFree(legacy)],receipt.completed_at);
 assert(slateReceipt.verify(oldReceipt));assert(slateReceipt.verify(receipt));
 assert(!JSON.stringify(triple).includes('american_odds'));
 console.log('NBA joint game outcomes: authentic same-draw correlation, oriented spread pushes, legacy receipt compatibility, no promotion PASS');
}
