'use strict';
// Research replay adapter: project lineup from PRIOR records, never target box.
const engine=require('../nba_possession_engine');
const challenger=require('./challenger_starter_average');
const matchup=require('../nba_matchup_discovery');
const assert=require('node:assert/strict');
function build(game,feed,injuries,rosters,now,options={}){
 const model=engine.build(game,feed,injuries,rosters,now,options);
 const forecast=challenger.predictGame(game,feed.games);
 for(const [team,t] of Object.entries(model.teams)){
  const ids=new Set(forecast.filter(r=>r.team===team&&r.projected_role==='starter').map(r=>r.player_id));
  for(const p of t.players)p.starting=ids.has(String(p.id));
  if(t.players.filter(p=>p.starting).length!==5)continue;
  const plan=engine.starterFirstMinutes(t.players,Object.fromEntries(t.players.map(p=>[p.id,p.weight])));
  if(!plan)continue;
  t.starters=t.players.filter(p=>p.starting).map(p=>p.name);
  t.starterFirst=true;t.minutes=plan;
  for(const p of t.players)p.weight=plan[p.id];
 }
 return model;
}
function selfTest(){
 const players=Array.from({length:12},(_,i)=>({id:String(i),starting:i<5,minutesLimit:i===0?24:null,statHistory:[{starter:i<5,minutes:32},{starter:i<5,minutes:34},{starter:false,minutes:8}]}));
 const plan=engine.starterFirstMinutes(players,Object.fromEntries(players.map(p=>[p.id,12])));
 assert.equal(plan['0'],24);assert.equal(plan['1'],33);
 assert(Math.abs(Object.values(plan).reduce((s,x)=>s+x,0)-240)<1e-8);
 assert.equal(engine.starterFirstMinutes(players.slice(0,5),{}),null);
 assert.equal(matchup.matchupProjection(8,10,8).projected,8.5);
 assert.equal(matchup.matchupProjection(8,8,8).projected,8);
 assert.equal(matchup.matchupProjection(8,6,8).projected,7.5);
 assert.equal(matchup.matchupProjection(8,12,0),null);
 const historical=Array.from({length:12},(_,i)=>({starter:true,minutes:40+i%3}));
 const evidence=engine.starterMinuteEvidence([{starter:false,minutes:8},...historical]);
 assert.equal(evidence.games,12);assert.equal(evidence.last5,40.8);assert.equal(evidence.last10,40.9);
 const long=players.map(p=>p.id==='1'?{...p,starterMinuteHistory:historical}:p);
 const uncapped=engine.starterFirstMinutes(long,Object.fromEntries(long.map(p=>[p.id,12])));
 assert.equal(uncapped['1'],40.9);
 const weights={...uncapped,'1':43};
 const sampled=engine.starterFirstMinutes(long,weights,true);
 assert.equal(sampled['1'],43);
 assert(Math.abs(Object.values(sampled).reduce((s,x)=>s+x,0)-240)<1e-8);
 console.log('14 starter-first and matchup projection fixtures passed');
}
if(require.main===module)selfTest();
module.exports={...engine,build,selfTest};
