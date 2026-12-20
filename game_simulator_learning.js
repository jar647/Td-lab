'use strict';
// Dedicated game-score learning only. Never write prop, parlay or production model state.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const engine=require('./game_odds_engine'),nba=require('./nba_possession_engine');
const residualMargin=require('./game_margin_residual_shadow');
const RUNS=100000,SEED=6472026,MODES=['matchup-lineup','matchup','lineup','baseline'];
const finite=Number.isFinite,mean=a=>a.length?a.reduce((s,x)=>s+x,0)/a.length:null;
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
const iso=t=>new Date(t).toISOString();
function codeVersion(root,sport){
 const files=sport==='NBA'?['game_odds_engine.js','nba_possession_engine.js','nba_game_context.js','nba_spread_strength.js','nba_game_candidate.js']:['game_odds_engine.js','nfl_matchup_scenario.js','game_picks.py','nfl_lineup_scenarios.py','nfl_matchup_research.py','game_context.py','game_trust.py','nfl_score_context.py','nfl_score_model.py','nfl_weather.py'];
 return hash(files.map(f=>f+'\n'+fs.readFileSync(path.join(root,f),'utf8')).join('\n'));
}
function selectNFL(game,slate,history,lineupHistory,api=engine){
 const meta={season:slate.season,week:slate.week,generatedAt:slate.generated_at,live:true};
 // Same mandatory baseline and preference order as prepareNFL in game-odds.html.
 const baseline=api.nflGame(game,history,meta),errors={};
 for(const mode of MODES){
  if(mode==='baseline')return {model:baseline,mode,errors};
  try{return {model:api.nflGame(game,history,{...meta,modelMode:mode,lineupHistory}),mode,errors};}
  catch(e){errors[mode]=String(e.message);}
 }
}
function grade(r,actual,now){
 if(!actual||!(Date.parse(r.captured_at)<Date.parse(r.starts_at)&&Date.parse(r.starts_at)<now)||![actual.home,actual.away].every(x=>Number.isInteger(x)&&x>=0))return r;
 // Final scores are immutable. Allow a later verified statistics feed to fill missing diagnostics only.
 if(r.grade){const previous=r.grade.actual;if(previous.home!==actual.home||previous.away!==actual.away)return r;
  const latePace=!finite(previous.pace)&&finite(actual.pace),lateStats=!previous.team_stats&&!!actual.team_stats,lateBox=!previous.team_box&&!!actual.team_box;
  if(!latePace&&!lateStats&&!lateBox)return r;
  const merged={...previous,...(latePace?{pace:actual.pace}:{}),...(lateStats?{team_stats:actual.team_stats,stats_source:actual.stats_source}:{}),...(lateBox?{team_box:actual.team_box}:{})};
  const added=grade({...r,grade:null},merged,now).grade;
  return {...r,grade:{...r.grade,actual:merged,pace_error:added.pace_error,team_errors:added.team_errors,stats_enriched_at:iso(now)}};
 }
 const h=actual.home,a=actual.away,tie=h===a,p=r.forecast.probabilities;
 const team_errors={};for(const [team,forecast] of Object.entries(r.forecast.team_stats||{})){const observed=actual.team_stats?.[team];if(observed)for(const [metric,value] of Object.entries(forecast))if(finite(value)&&finite(observed[metric]))team_errors[team+'|'+metric]=value-observed[metric];}
 const err=(f)=>({home:f.home-h,away:f.away-a,margin:f.margin-(h-a),total:f.total-(h+a)});
 const probabilityError=(p.home-Number(h>a))**2+(p.away-Number(a>h))**2+(p.tie-Number(tie))**2;
 return {...r,grade:{graded_at:iso(now),actual,errors:err(r.forecast),shadow_errors:r.shadow?err(r.shadow):null,margin_residual_error:residualMargin.verifiedFrozen(r)?r.margin_residual_shadow.margin-(h-a):null,team_errors,brier:probabilityError/3,pace_error:finite(r.forecast.pace)&&finite(actual.pace)?r.forecast.pace-actual.pace:null}};
}
// Keep all revisions in the ledger, but score a physical game only once per engine group.
function uniqueGames(rows){const out=new Map();for(const row of rows){const old=out.get(row.game_id);if(!old||Date.parse(row.captured_at)<Date.parse(old.captured_at))out.set(row.game_id,row);}return [...out.values()];}
function shadow(rows,r,now){
 // Frozen chronological candidate. Only outcomes actually observed before this capture.
 const past=rows.filter(x=>x.group===r.group&&x.game_id!==r.game_id&&x.grade&&Date.parse(x.grade.graded_at)<now&&Date.parse(x.starts_at)<now);
 const unique=uniqueGames(past).sort((a,b)=>Date.parse(b.starts_at)-Date.parse(a.starts_at)).slice(0,100);
 if(unique.length<30)return null;
 const correction=k=>clamp(-mean(unique.map(x=>clamp(x.grade.errors[k],-35,35)))*unique.length/(unique.length+50),-3,3);
 const home=r.forecast.home+correction('home'),away=r.forecast.away+correction('away');
 return {method:'frozen-shrunk-score-bias-v1',training_games:unique.length,home,away,margin:home-away,total:home+away};
}
function summarize(rows){
 const groups=new Map();
 for(const r of rows){if(!groups.has(r.group))groups.set(r.group,[]);groups.get(r.group).push(r);}
 const metrics=(xs,key)=>{const errors=xs.map(x=>x.grade[key]).filter(Boolean);
 return Object.fromEntries(['home','away','margin','total'].map(k=>[k,{bias:mean(errors.map(e=>e[k])),mae:mean(errors.map(e=>Math.abs(e[k]))),rmse:errors.length?Math.sqrt(mean(errors.map(e=>e[k]**2))):null}]));};
 return [...groups].map(([group,all])=>{
  const done=uniqueGames(all).filter(r=>r.grade),paired=done.filter(r=>r.grade.shadow_errors),raw=metrics(paired,'errors'),candidate=metrics(paired,'shadow_errors');
  // Reconstruct candidate corrections from already frozen same-version forecasts.
  // A historical replay is diagnostic only; it cannot qualify a production change.
  const replay=done.flatMap(r=>{const corrected=shadow(done,r,Date.parse(r.captured_at));if(!corrected)return [];const {home,away}=r.grade.actual;return [{...r,grade:{...r.grade,replay_errors:{home:corrected.home-home,away:corrected.away-away,margin:corrected.margin-(home-away),total:corrected.total-(home+away)}}}];});
  const historical_replay={status:'RECONSTRUCTED_RESEARCH_ONLY',games:replay.length,raw:metrics(replay,'errors'),candidate:metrics(replay,'replay_errors'),method:'Same-engine frozen records; earlier observed final results only; excluded from prospective approval count.'};
  const improve=k=>raw[k].mae>0?(raw[k].mae-candidate[k].mae)/raw[k].mae:null;
  const bins=Array.from({length:10},(_,i)=>{const xs=done.filter(r=>Math.min(9,Math.floor(r.forecast.probabilities.home*10))===i);return {low:i/10,high:(i+1)/10,games:xs.length,predicted:mean(xs.map(r=>r.forecast.probabilities.home)),observed:mean(xs.map(r=>Number(r.grade.actual.home>r.grade.actual.away)))};});
  const pace=done.map(r=>r.grade.pace_error).filter(finite);
  const teamMetrics={};for(const r of done)for(const [key,value] of Object.entries(r.grade.team_errors||{})){const metric=key.split('|')[1];(teamMetrics[metric]??=[]).push(value);}
  const team_stats=Object.fromEntries(Object.entries(teamMetrics).map(([k,v])=>[k,{team_games:v.length,bias:mean(v),mae:mean(v.map(Math.abs))}]));
  return {group,margin_residual_research:residualMargin.report(all),frozen:all.length,unique_games:uniqueGames(all).length,graded:done.length,historical_replay,errors:metrics(done,'errors'),brier_three_outcome_mean:mean(done.map(r=>r.grade.brier)),calibration:bins,team_stats,pace:{games:pace.length,bias:mean(pace),mae:mean(pace.map(Math.abs))},shadow:{games:paired.length,raw,candidate,margin_improvement:improve('margin'),total_improvement:improve('total'),status:paired.length>=100&&improve('margin')>=.05&&improve('total')>=.05?'REVIEW_ONLY':'INSUFFICIENT_OR_NO_IMPROVEMENT'}};
 });
}
// Freeze the actual empirical distributions, not a normal estimate based on means.
function settlementHistograms(sim,forecast){
 const out={version:'settlement-histograms-v1',draws:RUNS};
 for(const kind of ['margin','total']){
  const bins=Object.entries(sim.scoreBins?.[kind]||{});let n=0,weighted=0,positive=0,negative=0,ties=0;
  for(const [key,count] of bins){
   const value=Number(key);
   if(!Number.isSafeInteger(value)||String(value)!==key||(kind==='total'&&value<0)||!Number.isSafeInteger(count)||count<=0)throw Error('Invalid settlement histogram');
   n+=count;weighted+=value*count;
   if(value>0)positive+=count;else if(value<0)negative+=count;else ties+=count;
  }
  if(n!==RUNS||Math.abs(weighted/n-forecast[kind])>.101)throw Error('Settlement histogram does not reconcile with simulation');
  if(kind==='margin'&&[[positive,'home'],[negative,'away'],[ties,'tie']].some(([count,key])=>Math.abs(count/n-forecast.probabilities[key])>1e-8))throw Error('Settlement histogram win probabilities do not reconcile');
  out[kind]=Object.fromEntries(bins);
 }
 return out;
}
function capture(rows,task,version,now,api=engine){
 const start=Date.parse(task.starts_at);
 if(!(now<start))throw Error('Game is not pregame');
 const group=[task.sport,task.mode,version,task.model.modelVersion||task.model.possessionModel?.version||'fallback',RUNS,'simulated-score-v1'].join('|');
 const key=JSON.stringify([group,task.game_id,task.starts_at]);
 if(rows.some(r=>r.key===key))return null;
 const sim=api.simulate(task.model,{},RUNS,SEED);
 const captured=Math.max(now,Date.now());
 if(captured>=start)throw Error('Game started during simulation');
 if(sim.runCount!==RUNS||sim.detailedGameCount!==RUNS||!sim.audit?.passed)throw Error('Full simulation integrity failure');
 const p=sim.simulated,forecast={home:p.home,away:p.away,margin:Number((p.home-p.away).toFixed(1)),total:Number((p.home+p.away).toFixed(1)),simulated_home:p.home,simulated_away:p.away,underlying_projection:sim.projection,basis:'simulated-score-v1',probabilities:{home:p.homeWin,away:p.awayWin,tie:p.tie},pace:task.model.possessionModel?.pace??null,margin_interval:p.margin,total_interval:p.total};
 if(task.sport==='NFL'&&sim.rushing&&sim.passing){forecast.team_stats={};for(const team of [task.model.home,task.model.away]){const rush=sim.rushing[team],pass=sim.passing[team];if(rush&&pass)forecast.team_stats[team]={rush_yards:rush.mean,net_pass_yards:pass.mean,rush_attempts:rush.estimatedAttempts,pass_plays:pass.estimatedPassPlays,plays:rush.estimatedAttempts+pass.estimatedPassPlays};}const teams=Object.values(forecast.team_stats);if(teams.length===2&&teams.every(t=>finite(t.plays)))forecast.pace=teams.reduce((n,t)=>n+t.plays,0);}
 if(![forecast.home,forecast.away,forecast.margin,forecast.total,p.homeWin,p.awayWin,p.tie].every(finite)||Math.abs(p.homeWin+p.awayWin+p.tie-1)>1e-8)throw Error('Invalid forecast');
 forecast.settlement_histograms=settlementHistograms(sim,forecast);
 const r={key,group,sport:task.sport,mode:task.mode,engine_version:version,model_version:task.model.modelVersion||task.model.possessionModel?.version||'fallback',game_id:task.game_id,starts_at:task.starts_at,captured_at:iso(captured),home_team:task.model.home,away_team:task.model.away,draws:RUNS,seed:SEED,forecast,input_timestamps:task.model.possessionModel?.inputTimes||task.model.pregameInputTimes||{feed:task.model.feedGeneratedAt??null},candidate_diagnostics:task.model.gameCandidate||null,strength_error:task.model.strengthError||null,grade:null};
 r.shadow=shadow(rows,r,now);r.margin_residual_shadow=residualMargin.candidate(rows,r,now);return r;
}
function publish(root=__dirname,now=Date.now()){
 const read=(name,optional=false)=>{const f=path.join(root,'data',name);if(optional&&!fs.existsSync(f))return null;return JSON.parse(fs.readFileSync(f,'utf8'));};
 const filename='game_simulator_learning.json',prior=read(filename,true),rows=prior?.records||[],failures=[],coverage={NBA:{scheduled:0,captured:0,existing:0,held:0},NFL:{scheduled:0,captured:0,existing:0,held:0}};
 if(new Set(rows.map(r=>r.key)).size!==rows.length)throw Error('Duplicate immutable keys');
 const nf=read('game_score_results.json'),feed=read('nba_games.json'),finals=new Map(feed.games.filter(g=>g.status==='STATUS_FINAL').map(g=>[String(g.id),g])),boxes=new Map(nba.records(feed,now).map(g=>[String(g.id),g]));
 for(let i=0;i<rows.length;i++){
  const r=rows[i];let actual=null;
  if(r.sport==='NFL'){const f=nf.games?.[r.game_id];if(f&&(!f.home_team||f.home_team===r.home_team)&&(!f.away_team||f.away_team===r.away_team)){const stats=nf.team_statistics?.[r.game_id];actual={home:f.home,away:f.away,pace:stats?.pace??null,team_stats:stats?.teams??null,source:'existing NFL schedule finals feed',stats_source:stats?.source??null};}}
  else{const g=finals.get(r.game_id),f=engine.gamePoints(g),b=boxes.get(r.game_id);if(f&&g.home===r.home_team&&g.away===r.away_team)actual={home:f.homePoints,away:f.awayPoints,pace:b?.poss??null,team_box:b?{home:b.h,away:b.a}:null,source:'existing NBA final box-score feed'};}
  rows[i]=grade(r,actual,now);
 }
 const versions={NBA:codeVersion(root,'NBA'),NFL:codeVersion(root,'NFL')};
 function add(sport,g,mode,make){
  const game_id=String(sport==='NBA'?g.id:g.game_id),starts_at=sport==='NBA'?g.date:g.kickoff_at;
  try{const result=make(),actualMode=result.mode||mode,model=result.model||result;
   const row=capture(rows,{sport,game_id,starts_at,mode:actualMode,model},versions[sport],now);
   if(row){rows.push(row);coverage[sport].captured++;}else coverage[sport].existing++;
  }catch(e){coverage[sport].held++;failures.push({sport,game_id,mode,reason:String(e.message)});}
 }
 const context={injuries:read('nba_injuries.json'),rosters:read('nba_rosters.json'),gameContext:read('nba_game_context.json',true),now,allowScoreFallback:true};
 for(const g of feed.games.filter(g=>g.status==='STATUS_SCHEDULED'&&Date.parse(g.date)>now&&Date.parse(g.date)<now+48*3600000)){
  coverage.NBA.scheduled++;
  add('NBA',g,'ui-strength',()=>{const m=engine.nbaGame(g,feed,{...context,integrateStrength:true});return {model:m,mode:m.rotationFallback?'ui-fallback':m.strengthError?'ui-unanchored':'ui-strength'};});
  add('NBA',g,'candidate-shadow',()=>{const model=engine.nbaGame(g,feed,{...context,allowScoreFallback:false,integrateGameCandidate:true});if(!model.gameCandidate||!model.possessionModel)throw Error('Upgraded NBA candidate not available');return model;});
 }
 const slate=read('game_picks.json'),history=read('game_picks_backtest.json'),lineup=read('nfl_score_model_audit.json',true);
 for(const g of slate.games||[]){if(!(Date.parse(g.kickoff_at)>now))continue;coverage.NFL.scheduled++;
  add('NFL',g,'automatic',()=>selectNFL(g,slate,history,lineup));
 }
 const report={schema:1,generated_at:iso(Date.now()),mode:'GAME_ONLY_SHADOW_REVIEW',runs:RUNS,coverage,failures,groups:summarize(rows),records:rows,limits:['First immutable pregame capture per game/start/model version and mode; no postgame backfills.','NBA candidate remains separate from the UI strength model. NFL automatic selection mirrors both UIs. New simulated-score-v1 groups grade displayed simulated means; earlier immutable groups retain their original forecast basis. Later UI runs with refreshed inputs are not the first scheduled capture.','NFL pace compares pregame expected run/pass volume to full-game reconciled eligible PBP play counts; team yardage comes from the same play definitions. Missing statistics remain unknown. NBA pace is the regulation-normalized box-score estimate.','Score-bias candidate is evaluated prospectively; no auto-promotion or adjusted win probabilities. Reconstructed same-version score correction replay is diagnostic only; full historical engine replay with archived pregame inputs is separate. Team-residual margin candidates are frozen on new captures, independently graded, and never automatically enabled.']};
 const dest=path.join(root,'data',filename);fs.writeFileSync(dest+'.tmp',JSON.stringify(report,null,2)+'\n');fs.renameSync(dest+'.tmp',dest);return report;
}
if(require.main===module){const r=publish();console.log(JSON.stringify({coverage:r.coverage,groups:r.groups.map(g=>({group:g.group,frozen:g.frozen,graded:g.graded})),failures:r.failures}));}
module.exports={RUNS,selectNFL,grade,shadow,summarize,capture,publish};
