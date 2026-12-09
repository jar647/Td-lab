'use strict';
// Prospective, game-only research; no production recommendation changes.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const engine=require('./game_odds_engine'),{selectNFL}=require('./game_simulator_learning');
const RUNS=100000,SEED=6472026,VERSION='injury-shadow-v1',VARIANTS=['current','shrink32','shrink64','none'];
const round=x=>Number(x.toFixed(1)),finite=Number.isFinite;
function alternative(game,variant){
 if(!VARIANTS.includes(variant))throw Error('Unknown injury variant');
 const c=game.model_inputs?.lineup_scenario;
 if(!c?.available)return null;
 const units=[];
 for(const team of [game.home,game.away]){
  const list=c.injuries?.[team]?.units;
  if(!Array.isArray(list)||list.length!==2||new Set(list.map(u=>u.side)).size!==2)throw Error('Missing or duplicate injury units');
  for(const u of list){
   if(!['offense','defense'].includes(u.side)||!finite(u.shift))throw Error('Invalid unit shift');
   if(!u.applied){if(u.shift!==0)throw Error('Unapplied nonzero shift');continue;}
   if(![u.raw_difference,u.absent_games,u.present_games].every(finite)||Math.min(u.absent_games,u.present_games)<3)throw Error('Missing supported injury history');
   const n=Math.min(u.absent_games,u.present_games);
   const k=variant==='current'?8:variant==='shrink32'?32:64;
   // Keep the historical current column fixed at the old shrink-8 policy.
   // Production can change without corrupting paired research comparisons.
   const shift=variant==='none'?0:(u.shrink_games??8)===k?u.shift:Math.max(-6,Math.min(6,u.raw_difference*n/(n+k)));
   const affected=u.side==='offense'?team:team===game.home?game.away:game.home;
   units.push({team,affected,side:u.side,players:u.players,original:u.shift,shift:Number(shift.toFixed(2)),absent:u.absent_games,present:u.present_games});
  }
 }
 if(!units.some(u=>u.original!==0))return null;
 const before=c.before_absence_adjustment;
 if(![before?.home,before?.away,c.home,c.away].every(finite))throw Error('Missing original score inputs');
 const score=(label,original)=>round(Math.max(0,before[label]+units.filter(u=>u.affected===game[label]).reduce((s,u)=>s+u[original],0)));
 if(Math.abs(score('home','original')-c.home)>.11||Math.abs(score('away','original')-c.away)>.11)throw Error('Published injury arithmetic mismatch');
 // Clone only scoring scenario; do not modify source, quarterback, EPA or market data.
 const lineup={...c,home:score('home','shift'),away:score('away','shift')};
 return {game:{...game,model_inputs:{...game.model_inputs,lineup_scenario:lineup}},units,score:{home:lineup.home,away:lineup.away}};
}
function freeze(game,slate,history,lineupHistory,now=Date.now(),api=engine){
 const start=Date.parse(game.kickoff_at);
 if(!(now<start))return null;
 const current=alternative(game,'current');if(!current)return null;
 const selected=selectNFL(game,slate,history,lineupHistory,api);
 if(!['matchup-lineup','lineup'].includes(selected.mode))throw Error('Current simulator does not use supported injury scenario');
 const meta={season:slate.season,week:slate.week,generatedAt:slate.generated_at,live:true,lineupHistory,modelMode:selected.mode};
 const forecasts={};
 for(const variant of VARIANTS){
  const a=alternative(game,variant),model=api.nflGame(a.game,history,meta);
  const r=api.simulate(model,{},RUNS,SEED);
  if(r.runCount!==RUNS||r.detailedGameCount!==RUNS||!r.audit?.passed)throw Error('Invalid full-scale result');
  const s=r.simulated;
  if(![s.home,s.away,s.homeWin,s.awayWin,s.tie].every(finite)||Math.abs(s.homeWin+s.awayWin+s.tie-1)>1e-8)throw Error('Invalid forecast');
  forecasts[variant]={underlying:a.score,units:a.units,home:s.home,away:s.away,margin:round(s.home-s.away),total:round(s.home+s.away),probabilities:{home:s.homeWin,away:s.awayWin,tie:s.tie}};
 }
 const captured=Math.max(now,Date.now());if(captured>=start)throw Error('Game started before all variants finished');
 return {game_id:String(game.game_id),home_team:game.home,away_team:game.away,starts_at:game.kickoff_at,captured_at:new Date(captured).toISOString(),source_generated_at:slate.generated_at,mode:selected.mode,model_version:selected.model.modelVersion,version:VERSION,production_injury_shrink_games:game.model_inputs?.lineup_scenario?.non_qb_injury_policy?.shrink_games??8,draws:RUNS,seed:SEED,forecasts,grade:null};
}
function grade(record,final,now=Date.now()){
 if(record.grade||!final||!(Date.parse(record.captured_at)<Date.parse(record.starts_at)&&Date.parse(record.starts_at)<now)||![final.home,final.away].every(x=>Number.isInteger(x)&&x>=0)||final.home_team!==record.home_team||final.away_team!==record.away_team)return record;
 const scores={};
 for(const [k,f] of Object.entries(record.forecasts)){
  scores[k]={home_error:f.home-final.home,away_error:f.away-final.away,margin_error:f.margin-(final.home-final.away),total_error:f.total-(final.home+final.away),brier:((f.probabilities.home-Number(final.home>final.away))**2+(f.probabilities.away-Number(final.away>final.home))**2+(f.probabilities.tie-Number(final.home===final.away))**2)/3};
 }
 return {...record,grade:{actual:{home:final.home,away:final.away},graded_at:new Date(now).toISOString(),scores}};
}
function summarize(rows){
 const seen=new Set();const done=rows.filter(r=>r.grade).sort((a,b)=>Date.parse(a.captured_at)-Date.parse(b.captured_at)).filter(r=>!seen.has(r.game_id)&&seen.add(r.game_id));
 const mean=x=>x.length?x.reduce((s,v)=>s+v,0)/x.length:null;
 const results=Object.fromEntries(VARIANTS.map(k=>[k,{games:done.length,margin_mae:mean(done.map(r=>Math.abs(r.grade.scores[k].margin_error))),total_mae:mean(done.map(r=>Math.abs(r.grade.scores[k].total_error))),brier:mean(done.map(r=>r.grade.scores[k].brier))}]));
 return {games:done.length,results,status:'RESEARCH_ONLY_NO_AUTO_PROMOTION'};
}
function run(root=__dirname,now=Date.now(),prior=[]){
 const read=f=>JSON.parse(fs.readFileSync(path.join(root,'data',f),'utf8'));
 const slate=read('game_picks.json'),history=read('game_picks_backtest.json'),lineup=read('nfl_score_model_audit.json'),finals=read('game_score_results.json');
 if(!Array.isArray(prior)||new Set(prior.map(r=>r.game_id+'|'+r.starts_at)).size!==prior.length)throw Error('Invalid or duplicate immutable injury forecast records');
 const records=prior.map(r=>grade(r,finals.games?.[r.game_id],now)),failures=[];
 const seen=new Set(records.map(r=>r.game_id+'|'+r.starts_at));
 const engineFingerprint=crypto.createHash('sha256').update(['game_odds_engine.js','nfl_matchup_scenario.js','nfl_injury_shadow.js','game_picks.py','nfl_lineup_scenarios.py','nfl_score_model.py','nfl_matchup_research.py'].map(f=>fs.readFileSync(path.join(root,f),'utf8')).join('\n')).digest('hex');
 for(const g of slate.games||[]){
  if(seen.has(String(g.game_id)+'|'+g.kickoff_at))continue;
  try{const r=freeze(g,slate,history,lineup,now);if(r){records.push({...r,engine_fingerprint:engineFingerprint});seen.add(r.game_id+'|'+r.starts_at);}}
  catch(e){failures.push({game_id:g.game_id,reason:String(e.message)});}
 }
 return {version:VERSION,generated_at:new Date().toISOString(),records,failures,summary:summarize(records),groups:Object.fromEntries([...new Set(records.map(r=>r.engine_fingerprint+'|'+r.model_version+'|'+r.mode))].map(key=>[key,summarize(records.filter(r=>r.engine_fingerprint+'|'+r.model_version+'|'+r.mode===key))])),limits:['All variants use identical inputs, mode, 100000 draws and seed; only non-QB injury point adjustments differ.','Historical current column always means shrink-8, even after production changes to shrink-64. Production policy is recorded separately for new captures. No postgame capture or retrospective replacements.','No automatic approval; full game margin, total and probability metrics must be reviewed.']};
}
module.exports={alternative,freeze,grade,summarize,run};
if(require.main===module){
 const priorPath=process.argv[2];let prior=[];
 if(priorPath&&fs.existsSync(priorPath)){const saved=JSON.parse(fs.readFileSync(priorPath,'utf8'));if(saved.version!==VERSION||!Array.isArray(saved.records))throw Error('Unrecognized injury ledger; refusing to overwrite');prior=saved.records;}
 console.log(JSON.stringify(run(__dirname,Date.now(),prior),null,2));
}
