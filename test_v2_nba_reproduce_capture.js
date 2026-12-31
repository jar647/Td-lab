'use strict';
// Reproduce the first real acceptance run with the same public input commit,
// same engine, and same 100k seed. This is a fresh rerun, not the original log.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const engine=require('./game_odds_engine');
const {capture}=require('./game_simulator_learning');
const {selectGames,testSameDraws}=require('./test_v2_nba_live_capture');
const INPUT_COMMIT='d7e2b078f554c1d530d30a6e938dabd24306e642';
const ORIGINAL_RUN_START='2026-12-31T20:54:05.731Z';
function run(dir){
 const read=name=>JSON.parse(fs.readFileSync(path.join(dir,name),'utf8'));
 const feed=read('nba_games.json'),injuries=read('nba_injuries.json'),rosters=read('nba_rosters.json'),gameContext=read('nba_game_context.json');
 const asOf=Date.parse(ORIGINAL_RUN_START),games=selectGames(feed,asOf);
 // Original verified log: four candidates; first model accepted.
 if(games.length!==4||Date.now()>=Date.parse(games[0].date))throw Error('Original pregame fixture unavailable');
 const g=games[0],model=engine.nbaGame(g,feed,{injuries,rosters,gameContext,now:asOf,integrateStrength:true,allowScoreFallback:false});
 if(model.rotationFallback||model.strengthError||!model.possessionModel?.strengthAnchor)throw Error('Original model unavailable');
 const files=['game_odds_engine.js','nba_possession_engine.js','nba_game_context.js','nba_spread_strength.js','nba_game_candidate.js'];
 const version=crypto.createHash('sha256').update(files.map(f=>f+'\n'+fs.readFileSync(path.join(__dirname,f),'utf8')).join('\n')).digest('hex');
 let sim;const api={simulate(...args){sim=engine.simulate(...args);return sim;}};
 const r=capture([],{sport:'NBA',game_id:String(g.id),starts_at:g.date,mode:'ui-strength',model},version,Date.now(),api);
 const checks=testSameDraws(r,sim);
 return {status:'REPRODUCED_PREGAME_RESEARCH_ONLY',input_commit:INPUT_COMMIT,original_start:ORIGINAL_RUN_START,
  home:r.home_team,away:r.away_team,tipoff:r.starts_at,draws:r.draws,seed:r.seed,
  projected_home:r.forecast.home,projected_away:r.forecast.away,projected_home_margin:r.forecast.margin,projected_total:r.forecast.total,
  home_win_probability:r.forecast.probabilities.home,away_win_probability:r.forecast.probabilities.away,
  margin_interval:r.forecast.margin_interval,total_interval:r.forecast.total_interval,
  threshold_checks:checks,provider_requests:0,db_requests:0,promotion:false};
}
try{console.log('NBA_REPRODUCED_CAPTURE',JSON.stringify(run(process.argv[2])));}
catch{console.log('NBA_REPRODUCED_CAPTURE {"status":"REPRODUCTION_HELD","provider_requests":0,"db_requests":0}');process.exitCode=1;}
