'use strict';
// One real, pregame, 100k-draw NBA acceptance run using only the existing
// checked-out public basketball inputs. No database, odds API, or writes.
// Diagnostic lines are arbitrary test thresholds, not bookmaker lines.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const assert=require('node:assert/strict');
const engine=require('./game_odds_engine');
const {RUNS,capture}=require('./game_simulator_learning');
const distribution=require('./game_nba_distribution_shadow');
const WINDOW=24*3600000,BUFFER=20*60000;
const diagnostics=[['moneyline',null],['spread',-12],['spread',-4.5],['spread',0],['spread',4.5],['spread',12],['total',200],['total',220.5],['total',240]];
function selectGames(feed,now){
 return (feed.games||[]).filter(g=>g.status==='STATUS_SCHEDULED'&&g.season_type===2&&
   Date.parse(g.date)>now+BUFFER&&Date.parse(g.date)<=now+WINDOW)
   .sort((a,b)=>Date.parse(a.date)-Date.parse(b.date)||String(a.id).localeCompare(String(b.id)));
}
function directJoint(joint,market,line){
 const result={win:0,loss:0,push:0};
 for(const [key,n] of Object.entries(joint)){
  const [h,a]=key.split(',').map(Number);
  const v=market==='total'?h+a-line:market==='spread'?h-a+line:h-a;
  result[v>0?'win':v<0?'loss':'push']+=n;
 }
 return result;
}
function testSameDraws(row,sim){
 assert.equal(row.draws,RUNS);
 assert.equal(sim.runCount,RUNS);assert.equal(sim.detailedGameCount,RUNS);
 assert.equal(sim.audit.passed,true);
 assert.equal(sim.audit.calibrationVerified,false,'Unvalidated model must remain unvalidated');
 assert.equal(sim.market.homeSpread,null);assert.equal(sim.market.total,null);
 assert(distribution.verified(row),'Missing or invalid frozen score distribution');
 let checked=0;
 for(const [market,line] of diagnostics){
  const {first,second,draws}=distribution.countsAtLine(row,market,line);
  assert.equal(draws,RUNS);
  assert.deepEqual(first,directJoint(sim.scoreBins.joint,market,line));
  assert.deepEqual(second,{win:first.loss,loss:first.win,push:first.push});
  assert.equal(first.win+first.loss+first.push,RUNS);
  checked++;
 }
 // Validate exact combined game outcomes directly from the retained sim bins.
 // Diagnostic lines are arbitrary; this is not a sportsbook ticket.
 const legs=[{game_id:row.game_id,market:'h2h',side:'home',line:null},
  {game_id:row.game_id,market:'spreads',side:'home',line:-4.5},
  {game_id:row.game_id,market:'totals',side:'over',line:220.5}];
 const joint=distribution.jointGameCounts(row,legs);
 const direct={};
 for(const [key,n] of Object.entries(sim.scoreBins.joint)){
  const [h,a]=key.split(',').map(Number);
  const k=[h-a,h-a-4.5,h+a-220.5].map(v=>v>0?'win':v<0?'loss':'push').join(',');
  direct[k]=(direct[k]||0)+n;
 }
 assert.deepEqual(Object.fromEntries(joint.outcome_counts.map(x=>[x.outcomes.join(','),x.count])),direct);
 assert.equal(joint.all_win_count,direct['win,win,win']||0);
 assert.equal(joint.validated,false);
 // All thresholds must be monotone in the expected home/over direction.
 const spreads=diagnostics.filter(([m])=>m==='spread').map(([m,l])=>distribution.countsAtLine(row,m,l).first.win);
 const totals=diagnostics.filter(([m])=>m==='total').map(([m,l])=>distribution.countsAtLine(row,m,l).first.win);
 assert(spreads.every((n,i)=>!i||n>=spreads[i-1]));
 assert(totals.every((n,i)=>!i||n<=totals[i-1]));
 assert.equal(row.grade,null);
 assert.equal(distribution.report([row]).promotion,false);
 assert.equal(distribution.report([row]).frozen_distributions,1);
 return checked;
}
function version(){
 const files=['game_odds_engine.js','nba_possession_engine.js','nba_game_context.js','nba_spread_strength.js','nba_game_candidate.js'];
 return crypto.createHash('sha256').update(files.map(f=>f+'\n'+fs.readFileSync(path.join(__dirname,f),'utf8')).join('\n')).digest('hex');
}
function run(feedDir){
 const read=name=>JSON.parse(fs.readFileSync(path.join(feedDir,name),'utf8'));
 const feed=read('nba_games.json'),injuries=read('nba_injuries.json'),rosters=read('nba_rosters.json'),gameContext=read('nba_game_context.json');
 const now=Date.now(),games=selectGames(feed,now),out={status:'HELD',scheduled_candidates:games.length,
  preflight_attempts:0,preflight_held:0,draws:0,thresholds_checked:0,joint_tickets_checked:0,provider_requests:0,db_requests:0,promotion:false};
 if(!games.length)return {...out,status:'NO_UPCOMING_GAME'};
 // Try in schedule order only; never select on odds, simulation output, or
 // results. Limit preflight attempts; simulate only the first supported game.
 let selected=null;
 for(const game of games.slice(0,3)){
  out.preflight_attempts++;
  try{
   const model=engine.nbaGame(game,feed,{injuries,rosters,gameContext,now:Date.now(),integrateStrength:true,allowScoreFallback:false});
   if(model.rotationFallback||model.strengthError||!model.possessionModel?.strengthAnchor)throw Error('Anchored rotation unavailable');
   selected={game,model};break;
  }catch{out.preflight_held++;}
 }
 if(!selected)return {...out,status:'PREGAME_MODEL_HELD'};
 let sim;
 const api={simulate(model,market,n,seed){sim=engine.simulate(model,market,n,seed);return sim;}};
 let row;
 try{row=capture([],{sport:'NBA',game_id:String(selected.game.id),starts_at:selected.game.date,mode:'ui-strength',
   model:selected.model},version(),Date.now(),api);}
 catch{return {...out,status:'FULL_SIMULATION_HELD'};}
 if(!row)return {...out,status:'NO_CAPTURE'};
 out.draws=row.draws;
 try{out.thresholds_checked=testSameDraws(row,sim);out.joint_tickets_checked=1;}
 catch{return {...out,status:'DISTRIBUTION_ACCEPTANCE_FAILED'};}
 return {...out,status:'REAL_PREGAME_CAPTURE_VERIFIED'};
}
if(require.main===module){
 try{const result=run(process.argv[2]);console.log('NBA_REAL_CAPTURE_ACCEPTANCE',JSON.stringify(result));if(result.status!=='REAL_PREGAME_CAPTURE_VERIFIED')process.exitCode=1;}
 catch{console.log('NBA_REAL_CAPTURE_ACCEPTANCE {"status":"INPUT_OR_RUNTIME_UNAVAILABLE","provider_requests":0,"db_requests":0}');process.exitCode=1;}
}
module.exports={selectGames,directJoint,testSameDraws};
