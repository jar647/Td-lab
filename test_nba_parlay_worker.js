'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const clock=Date.parse('2026-11-18T17:00:00Z'),stamp=new Date(clock).toISOString(),messages=[],imports=[];
const context={console,Date,Math,Number,String,Object,Array,Set,Map,JSON,Uint8Array,postMessage:value=>messages.push(JSON.parse(JSON.stringify(value)))};
context.self=context;
context.importScripts=(...urls)=>{for(const url of urls){const file=url.replace(/^\.\//,'').split('?')[0];imports.push(file);vm.runInContext(fs.readFileSync(path.join(__dirname,file),'utf8'),context,{filename:file})}};
vm.createContext(context);vm.runInContext(fs.readFileSync(path.join(__dirname,'nba_parlay_worker.js'),'utf8'),context,{filename:'nba_parlay_worker.js'});
assert.deepEqual(imports,['nba_game_context.js','nba_possession_engine.js','nba_prop_evidence.js','nba_prop_lines.js','nba_matchup_discovery.js','nba_game_first.js','nba_parlay.js']);
const positions=['PG','SG','SF','PF','C','PG','SG','C'],rosters={generated_at:stamp,teams:{},players:{}};
function players(team){return positions.map((position,i)=>({id:team+i,name:team+' Player '+i,team,position,starter:i<5,didNotPlay:false,
 stats:{MIN:'30',FG:'4-10','3PT':'1-3',FT:'2-2',PTS:'11',OREB:'1',DREB:'4',REB:'5',AST:'3',STL:'2',BLK:'1',TO:'1'}}))}
for(const team of ['A','B']){const rows=players(team);rosters.teams[team]=rows.map(p=>p.id);for(const p of rows)rosters.players[p.id]={name:p.name,team,position:p.position}}
const feed={generated_at:stamp,games:Array.from({length:15},(_,i)=>({id:'history'+i,date:new Date(clock-(i+1)*86400000).toISOString(),status:'STATUS_FINAL',season_type:2,home:'A',away:'B',players:[...players('A'),...players('B')]}))};
const future={id:'upcoming',home:'A',away:'B',date:new Date(clock+6*3600000).toISOString(),status:'STATUS_SCHEDULED',season_type:2};
const closed={...future,id:'already-started',date:new Date(clock-3600000).toISOString()};
const injuries={generated_at:stamp,status:'ok',injuries:[]};
const lineupContext={generated_at:stamp,sources:{lineups:{retrieved_at:stamp}},games:{[future.id]:{tipoff:future.date,observed_at:stamp,teams:Object.fromEntries(['A','B'].map(team=>[team,{status:'PROJECTED',starters:players(team).slice(0,5).map(p=>({name:p.name}))}]))}}};
let draws=0,analyzed=0;const actualDraws=context.CookNBAPossessions.draws,actualAnalyze=context.CookNBAGameFirst.analyze;
let checkedDefensiveDraws=false;
context.CookNBAPossessions.draws=(model,count,...rest)=>{draws++;assert.equal(count,2000);
 const simulation=actualDraws(model,count,...rest),entry=Object.values(simulation.playerOutcomes||{})[0];
 assert(entry&&entry.steals.length===2000&&entry.blocks.length===2000&&entry.stocks.length===2000,
  'Defensive outcomes must use the same 2,000 game draws as the existing player props');
 assert(entry.stocks.every((v,i)=>v===entry.steals[i]+entry.blocks[i]),'Stocks must equal steals plus blocks within each same-game draw');
 assert(entry.steals.every(v=>Number.isInteger(v)&&v>=0)&&entry.blocks.every(v=>Number.isInteger(v)&&v>=0));
 checkedDefensiveDraws=true;return simulation};
context.CookNBAGameFirst.analyze=(game,...rest)=>{analyzed++;assert.equal(game.id,future.id,'Started games must be skipped before engine execution');assert.equal(rest.at(-1).recommendationRowsOnly,true,'User-facing slate uses compact recommendation mode');const result=actualAnalyze(game,...rest);assert(result.rows.every(r=>context.CookNBAPropLines.recommendationAllowed(r.market,r.side)));return result};
context.self.onmessage({data:{requestId:17,feed,rosters,injuries,context:lineupContext,games:[future,closed],now:clock}});
assert.equal(analyzed,1);assert.equal(draws,1,'The worker runs the existing shared-outcome simulation once for the fixture');
assert(checkedDefensiveDraws,'Defensive stats must be simulated from recorded STL and BLK counts');
assert(messages.some(m=>m.type==='progress'&&m.requestId===17&&m.completed===1&&m.total===2));
const result=messages.find(m=>m.type==='result');assert(result);assert.equal(result.requestId,17);assert.deepEqual(result.candidates,[]);
const workerOutcomes=result.gameOutcomes&&result.gameOutcomes[future.id];
assert(workerOutcomes,'The worker must include aligned full-game score draws for cross-market slips');
assert.equal(workerOutcomes.outcomeSetId!==undefined,true);
assert(Array.isArray(workerOutcomes.home)&&Array.isArray(workerOutcomes.away)&&workerOutcomes.home.length===2000&&workerOutcomes.away.length===2000);
assert(workerOutcomes.home.every(Number.isInteger)&&workerOutcomes.away.every(Number.isInteger));
assert.equal(workerOutcomes.homeTeam,'A');assert.equal(workerOutcomes.awayTeam,'B');
assert.equal(result.diagnostics.gamesAnalyzed,1);assert(result.diagnostics.modelRows>0);assert.equal(result.diagnostics.qualifiedRows,0);assert.equal(result.diagnostics.modelUnavailableGames,0);
assert.equal(result.held.length,1);assert.equal(result.held[0].gameId,future.id);assert.match(result.held[0].reason,/80\/100/);
assert(!messages.some(m=>m.type==='error'),'Valid evidence with no qualifying matchup is a supported PASS, not a worker failure');
const prior=messages.length;
context.self.onmessage({data:{requestId:18,feed,rosters,injuries,games:[future],now:'invalid'}});
assert.equal(messages.length,prior+1);assert.equal(messages.at(-1).type,'error');assert.equal(messages.at(-1).requestId,18);
assert.match(messages.at(-1).error,/Invalid NBA source inputs/);assert.equal(draws,1,'Invalid requests cannot start a simulation');
context.self.onmessage({data:{type:'ticket',candidates:[],settings:{now:clock,count:10,mode:'sgp',gameId:future.id}}});
assert.equal(messages.at(-1).type,'ticket');
assert.equal(messages.at(-1).result.requested,10);
assert.equal(messages.at(-1).result.legs.length,0);
assert.equal(draws,1,'Ticket search reuses outcomes instead of running another simulation');
// Exercise the actual worker ticket route with competing markets for the same player.
function ticketCandidate(playerId,market,score){
 return {key:playerId+'|'+market,playerId,name:playerId,gameId:future.id,game:future,team:'A',opponent:'B',market,side:'over',eligible:true,reviewRequired:false,score,line:market==='assists'?4.5:14.5,samples:Array.from({length:1000},(_,i)=>i<600?(market==='assists'?6:20):2),outcomeSetId:'shared',inputTimes:{games:stamp,injuries:stamp,rosters:stamp},roleEvidence:{playerId,team:'A',eligible:true,roleStatus:'SUPPORTED',status:'ACTIVE',projectedMinutes:30,minutesLow:30,minutesHigh:30,historyGames:10,holdReasons:[]}};
}
context.self.onmessage({data:{type:'ticket',candidates:[ticketCandidate('A0','points',99),ticketCandidate('A0','assists',98),ticketCandidate('A1','points',90)],settings:{now:clock,count:2,mode:'sgp',gameId:future.id}}});
const workerTicket=messages.at(-1);assert.equal(workerTicket.type,'ticket');assert.equal(workerTicket.result.legs.length,2);assert.equal(new Set(workerTicket.result.legs.map(c=>c.playerId)).size,2);
console.log('NBA parlay worker: real dependency imports, existing aligned 2,000-outcome engine, started-game exclusion, PASS/progress and request-scoped errors PASS');

 // Deep request uses one shared 100k run, never the synchronous main thread.
 // Stub the heavy engine here; the separate CI benchmark runs real 100k draws.
 const deepSamples=Array(100000).fill(12),deepRow={key:'upcoming|A0|points',market:'points',side:'over',eligible:true,reviewRequired:false,matchupRating:{score:90},samples:deepSamples,distribution:{sampleCount:100000}};
 let deepCalls=0;
 context.CookNBAGameFirst.analyze=(game,feed,injuries,rosters,ctx,now,opts)=>{
  deepCalls++;assert.equal(game.id,future.id);assert.equal(opts.count,100000);assert.equal(opts.recommendationRowsOnly,true);
  opts.onProgress(5000,100000);opts.onProgress(5500,100000);
  return {reason:null,rows:[deepRow,{...deepRow,key:'low',matchupRating:{score:79}},{...deepRow,key:'hold',reviewRequired:true},{...deepRow,key:'excluded',side:'under'}],players:[]};
 };
 context.self.onmessage({data:{type:'game-analysis',requestId:20,feed,rosters,injuries,games:[future],now:clock}});
 assert.equal(deepCalls,1);
 assert(messages.some(m=>m.type==='draw-progress'&&m.requestId===20&&m.completed===5000));
 assert(!messages.some(m=>m.type==='draw-progress'&&m.completed===5500));
 const deep=messages.at(-1);assert.equal(deep.type,'game-analysis');assert.equal(deep.requestId,20);
 assert.equal(deep.result.runCount,100000);assert.equal(deep.result.analyzedRows,4);assert.equal(deep.result.rows.length,1);
 assert.equal(deep.result.rows[0].key,deepRow.key);assert.equal(deep.result.rows[0].samples.length,100000);
 context.self.onmessage({data:{type:'game-analysis',requestId:21,feed,rosters,injuries,games:[closed],now:clock}});
 assert.equal(messages.at(-1).type,'error');assert.equal(deepCalls,1);
 console.log('NBA deep prop worker: exact depth, progress, eligibility and pregame cutoff PASS');
 
{
 const {exportProjections}=require('./scripts/export_nba_prop_projections');
 const {analyze,BOARD_RUNS}=require('./nba_game_first');
 const snapshot={game:future,feed,injuries,rosters,context:lineupContext,now:clock};
 const live=analyze(future,feed,injuries,rosters,lineupContext,clock,{count:BOARD_RUNS});
 const exported=exportProjections(snapshot);
 assert(live.players.length>0);
 assert.deepEqual(exported.players,live.players.map(({id,team,points,rebounds,assists,minutes})=>
  ({id,team,points,rebounds,assists,minutes})));
 assert.throws(()=>exportProjections({...snapshot,game:closed}),/pregame simulation closed/i);
 console.log('NBA shared prop projection export: exact player statistics and pregame cutoff PASS');
}
