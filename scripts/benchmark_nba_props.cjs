/* Read-only end-to-end NBA prop workload benchmark, not an accuracy audit. */
'use strict';
const assert=require('node:assert/strict'),{performance}=require('node:perf_hooks');
const engine=require('../nba_game_first');
const now=Date.parse('2026-11-18T12:00:00Z'),stamp=new Date(now).toISOString();
const teams=['A','B'],positions=['PG','SG','SF','PF','C','PG','SF','C'];
const rosters={generated_at:stamp,teams:{},players:{}};
for(const team of teams){
 rosters.teams[team]=positions.map((_,i)=>team+i);
 for(let i=0;i<positions.length;i++)rosters.players[team+i]={team,name:team+' Player '+i,position:positions[i]};
}
const player=(team,i)=>({id:team+i,name:team+' Player '+i,team,position:positions[i],starter:i<5,didNotPlay:false,stats:{MIN:'30',FG:'4-10','3PT':'1-3',FT:'2-2',PTS:'11',OREB:'1',DREB:'4',REB:'5',AST:'3',TO:'1',STL:'1',BLK:'1'}});
const feed={generated_at:stamp,games:Array.from({length:12},(_,i)=>({id:'g'+i,date:new Date(now-(i+1)*86400000).toISOString(),home:'A',away:'B',status:'STATUS_FINAL',season_type:2,players:teams.flatMap(t=>positions.map((_,j)=>player(t,j)))}))};
const game={id:'benchmark',home:'A',away:'B',date:new Date(now+6*3600000).toISOString(),status:'STATUS_SCHEDULED',season_type:2};
const injuries={generated_at:stamp,status:'ok',injuries:[]};
function benchmark(count,recommendationRowsOnly=false){
 if(global.gc)global.gc();
 const before=process.memoryUsage(),start=performance.now();
 const result=engine.analyze(game,feed,injuries,rosters,null,now,{count,recommendationRowsOnly});
 const elapsed=performance.now()-start,after=process.memoryUsage();
 assert.equal(result.reason,null);assert(result.rows.length>0,'Expected modeled player rows');
 for(const r of result.rows){
  assert.equal(r.samples.length,count);assert.equal(r.distribution.sampleCount,count);
  assert(Number.isFinite(r.median));assert(r.distribution.p10<=r.median&&r.median<=r.distribution.p90);
  assert(Math.abs(r.forecast-r.samples.reduce((a,b)=>a+b,0)/count)<1e-8,'Forecast and shared outcomes disagree');
 }
 const unique=new Set(result.rows.map(r=>r.samples));
 const ticketStart=performance.now(),ticket=engine.build(result.rows),ticketMs=performance.now()-ticketStart;
 return {count,recommendationRowsOnly,elapsedMs:Math.round(elapsed),drawsPerSecond:Math.round(count*1000/elapsed),rows:result.rows.length,uniqueOutcomeArrays:unique.size,retainedSampleValues:[...unique].reduce((n,a)=>n+a.length,0),heapDeltaBytes:after.heapUsed-before.heapUsed,rssDeltaBytes:after.rss-before.rss,ticketMs:Math.round(ticketMs),qualified:ticket.qualifying.length,fixture:'synthetic balanced 16-player rotation; not a historical accuracy or mobile performance test'};
}
// Ensure the compact view retains exactly the same allowed rows, draws,
 // scores and evidence. No recommendation eligibility rule is relaxed.
const full=engine.analyze(game,feed,injuries,rosters,null,now,{count:1000});
const compact=engine.analyze(game,feed,injuries,rosters,null,now,{count:1000,recommendationRowsOnly:true});
const lines=require('../nba_prop_lines');
assert.equal(full.reason,null);assert.equal(compact.reason,null);
assert.deepStrictEqual(compact.rows,full.rows.filter(r=>lines.recommendationAllowed(r.market,r.side)));
assert.deepStrictEqual(engine.build(compact.rows),engine.build(full.rows));
assert.deepStrictEqual(compact.scoreBands,full.scoreBands);
const reports=[benchmark(1000),benchmark(100000),benchmark(100000,true)];
console.log(JSON.stringify({benchmark:'nba-prop-full-path-v1',node:process.version,reports},null,2));
