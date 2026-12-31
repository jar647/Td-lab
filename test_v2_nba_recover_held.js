'use strict';
// Recover exactly the missing fixture from the original immutable receipt.
// Only the availability snapshot is refreshed; no odds, DB, or production writes.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const engine=require('./game_odds_engine');
const {capture,RUNS}=require('./game_simulator_learning');
const {slate,privateFree,seal,verify}=require('./game_nba_slate_receipt');
const {testSameDraws}=require('./test_v2_nba_live_capture');
const INPUT='d7e2b078f554c1d530d30a6e938dabd24306e642';
const ORIGINAL='683e5d2f1a848afd643681d1d88a6cca69e0761f6fb167f9d7042b7850fdea1b';
const AT=Date.parse('2026-12-31T21:33:24.936Z');
const CAPTURED=new Set(['401910232','401910233','401910234']);
const MIN=60000,iso=t=>new Date(t).toISOString();
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const write=(p,v)=>fs.writeFileSync(p,JSON.stringify(v,null,2)+'\n',{flag:'wx'});
function inputs(dir){
 const f=n=>read(path.join(dir,n));
 return {feed:f('nba_games.json'),injuries:f('nba_injuries.json'),rosters:f('nba_rosters.json'),gameContext:f('nba_game_context.json')};
}
function selected(data){
 const games=slate(data.feed,AT);
 assert.equal(games.length,4);
 assert.equal(games.filter(g=>CAPTURED.has(String(g.id))).length,3);
 return games.find(g=>!CAPTURED.has(String(g.id)));
}
function build(data,g,injuries,now){
 const model=engine.nbaGame(g,data.feed,{injuries,rosters:data.rosters,gameContext:data.gameContext,now,integrateStrength:true,allowScoreFallback:false});
 assert(!model.rotationFallback&&!model.strengthError&&model.possessionModel?.strengthAnchor);
 return model;
}
function diagnose(data){
 const g=selected(data),model=build(data,g,data.injuries,AT);
 const times=model.possessionModel.inputTimes,tip=Date.parse(g.date);
 assert(tip-AT>20*MIN&&tip-AT<=90*MIN);
 assert(AT-Date.parse(times.injuries)>15*MIN);
 for(const [k,h] of [['games',12],['injuries',12],['rosters',72]]){
  const t=Date.parse(times[k]);assert(Number.isFinite(t)&&t<=AT+5*MIN&&AT-t<=h*60*MIN);
 }
 // Diagnostic only: reproduce the original guard at its original clock.
 // No draws occur, and this clock substitution is never used in recovery.
 const clock=Date.now;
 try{
  Date.now=()=>AT;
  assert.throws(()=>engine.simulate(model,{},1000,6472026),/Inside 90 minutes of tipoff, availability must be refreshed within 15 minutes/);
 }finally{Date.now=clock;}
 return {status:'STALE_NEAR_TIP_HOLD_VERIFIED',game_id:String(g.id),home_team:g.home,away_team:g.away,starts_at:g.date,
  original_started_at:iso(AT),original_receipt_digest:ORIGINAL,input_commit:INPUT,
  minutes_to_tip:(tip-AT)/MIN,injury_age_minutes:(AT-Date.parse(times.injuries))/MIN,injury_timestamp:times.injuries,
  odds_requests:0,db_requests:0,promotion:false};
}
function acceptFresh(f,now){
 assert.equal(f.source,'ESPN');assert.equal(f.status,'ok');
 const t=Date.parse(f.generated_at);
 assert(Number.isFinite(t)&&t<=now&&now-t<=15*MIN,'Invalid or stale refresh');
 assert(/^[a-f0-9]{64}$/.test(f.response_sha256));
 assert(Array.isArray(f.injuries)&&f.injuries.length>=5&&f.injuries.every(r=>typeof r.player==='string'&&r.player.trim()&&typeof r.status==='string'&&r.status.trim()));
}
function version(){
 return sha(['game_odds_engine.js','nba_possession_engine.js','nba_game_context.js','nba_spread_strength.js','nba_game_candidate.js'].map(f=>f+'\n'+fs.readFileSync(path.join(__dirname,f),'utf8')).join('\n'));
}
function recover(data,f,engineCommit){
 const g=selected(data),now=Date.now(),tip=Date.parse(g.date);
 assert(tip>now+20*MIN,'Outside safe pregame capture window');
 acceptFresh(f,now);
 const model=build(data,g,f,now);
 assert.equal(Date.parse(model.possessionModel.inputTimes.injuries),Date.parse(f.generated_at),'Model did not consume fresh availability');
 let sim;
 const row=capture([],{sport:'NBA',mode:'ui-strength',game_id:String(g.id),starts_at:g.date,model},version(),Date.now(),
  {simulate(...args){sim=engine.simulate(...args);return sim;}});
 assert.equal(testSameDraws(row,sim),9);
 assert(Date.now()<tip);
 const receipt=seal({input_commit:INPUT,engine_commit:engineCommit,started_at:iso(now)},
  [{game_id:String(g.id),starts_at:g.date,home_team:g.home,away_team:g.away,status:'CAPTURED'}],[privateFree(row)],iso(Date.now()));
 assert(verify(receipt));
 const payload={schema:'nba-held-recovery-v1',original_receipt_digest:ORIGINAL,availability:{source:f.source,retrieved_at:f.generated_at,response_sha256:f.response_sha256,normalized_snapshot_sha256:sha(JSON.stringify(f.injuries)),records:f.injuries.length,requests:1},receipt};
 return {...payload,digest:sha(JSON.stringify(payload))};
}
if(require.main===module){
 try{
  const [mode,dir,arg,out]=process.argv.slice(2),data=inputs(dir);
  if(mode==='diagnose'){const d=diagnose(data);write(arg,d);console.log('NBA_HOLD_DIAGNOSTIC',JSON.stringify(d));}
  else if(mode==='recover'){
   const r=recover(data,read(arg),process.env.GITHUB_SHA);write(out,r);
   console.log('NBA_HOLD_RECOVERY',JSON.stringify({status:'REAL_PREGAME_CAPTURE_VERIFIED',game:r.receipt.records[0].game_id,draws:RUNS,checks:9,availability_requests:1,odds_requests:0,db_requests:0,digest:r.digest,forecast:r.receipt.records[0].forecast,promotion:false}));
  }else throw Error('Invalid mode');
 }catch(e){console.log('NBA_HOLD_RECOVERY_ERROR',JSON.stringify({status:'HELD',reason:e.message.slice(0,200),promotion:false}));process.exitCode=1;}
}
module.exports={acceptFresh};
