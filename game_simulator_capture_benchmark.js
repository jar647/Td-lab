'use strict';
const fs=require('node:fs'),path=require('node:path');
const engine=require('./game_odds_engine');
const {selectNFL}=require('./game_simulator_learning');
const {fingerprint,forecast,verify}=require('./game_simulator_capture_replay');
const {engineVersion}=require('./game_simulator_capture_replay_job');
const {canonical}=require('./game_simulator_capture_gateway');
const checked=new Set();
const vm=require('node:vm');
function browserWorkerReplay(model,seed,issuedAt){
 // Exercise the actual classic-worker import graph with no CommonJS globals.
 // This catches missing browser imports and serialization differences, but
 // does not substitute for testing on a real Safari/Chrome device.
 let response;
 const context=vm.createContext({console,Math,postMessage:data=>{if(!data.progress)response=data;}});
 vm.runInContext('self=globalThis;Date.now=()=>'+JSON.stringify(Date.parse(issuedAt)),context);
 context.importScripts=(...urls)=>{for(const url of urls){
  const file=url.split('?')[0];
  if(!/^\.\/[a-z0-9_]+\.js$/i.test(file))throw Error('Unexpected worker import');
  vm.runInContext(fs.readFileSync(path.join(__dirname,file),'utf8'),context,{filename:file});
 }};
 vm.runInContext(fs.readFileSync(path.join(__dirname,'game_odds_worker.js'),'utf8'),context,{filename:'game_odds_worker.js'});
 context.payload=JSON.stringify({requestId:1,game:model,market:{},count:100000,seed});
 vm.runInContext('self.onmessage({data:JSON.parse(payload)})',context,{timeout:180000});
 if(!response||response.error)throw Error(response?.error||'Missing browser worker result');
 return response.result;
}
const read=(name,optional=false)=>{const f=path.join(__dirname,'data',name);if(optional&&!fs.existsSync(f))return null;return JSON.parse(fs.readFileSync(f,'utf8'));};
function benchmark(sport,gameId,build){
 const cpu=process.cpuUsage(),wall=performance.now();
 const model=canonical(JSON.parse(JSON.stringify(build()))),issuedAt=new Date().toISOString();
 const prep=process.cpuUsage(cpu),issuePreparationCpuMs=(prep.user+prep.system)/1000;
 const result=engine.simulate(engine.completeNBA(model),{},100000,6472026);
 const elapsed=process.cpuUsage(cpu);
 if(result.runCount!==100000||result.detailedGameCount!==100000||result.audit?.passed!==true)throw Error('Benchmark integrity failed for '+sport);
 let verifiedReplay=null,browserWorkerMatched=null;
 if(!checked.has(sport)){
  const ticket={id:'benchmark-'+gameId,engineVersion:engineVersion(),model,modelHash:fingerprint(model),seed:6472026,issuedAt,startsAt:model.date};
  const browser=browserWorkerReplay(model,ticket.seed,issuedAt);
  if(fingerprint(forecast(browser))!==fingerprint(forecast(result)))throw Error('Browser worker forecast differs from trusted Node forecast');
  const verdict=verify({issued:ticket,submission:{ticketId:ticket.id,receivedAt:new Date().toISOString(),forecast:forecast(browser)},engineVersion:ticket.engineVersion});
  if(!verdict.verified)throw Error('Full replay did not verify');
  checked.add(sport);verifiedReplay=true;browserWorkerMatched=true;
 }
 return {sport,gameId,draws:result.runCount,issuePreparationCpuMs,verifiedReplay,browserWorkerMatched,cpu_ms:(elapsed.user+elapsed.system)/1000,wall_ms:performance.now()-wall,rss_mb:process.memoryUsage().rss/1048576};
}
const now=Date.now(),rows=[];
const feed=read('nba_games.json'),injuries=read('nba_injuries.json'),rosters=read('nba_rosters.json'),gameContext=read('nba_game_context.json',true);
// Capacity diagnostics must keep the production freshness gate intact. Select
// games with an eligible injury snapshot rather than stale imminent tipoffs.
const injuryTime=Date.parse(injuries.generated_at);
const nbaEligible=feed.games.filter(g=>g.status==='STATUS_SCHEDULED'&&Date.parse(g.date)>now&&(Date.parse(g.date)-now>90*60000||Number.isFinite(injuryTime)&&injuryTime<=now&&now-injuryTime<=15*60000));
for(const g of nbaEligible.slice(0,2)){
 try{rows.push(benchmark('NBA',String(g.id),()=>engine.nbaGame(g,feed,{injuries,rosters,gameContext,now,allowScoreFallback:true,integrateStrength:true,deferPilot:true})));}catch(e){rows.push({sport:'NBA',gameId:String(g.id),error:e.message});}
}
const slate=read('game_picks.json'),history=read('game_picks_backtest.json'),lineup=read('nfl_score_model_audit.json',true);
for(const g of slate.games.filter(g=>Date.parse(g.kickoff_at)>now).slice(0,2)){
 try{rows.push(benchmark('NFL',String(g.game_id),()=>selectNFL(g,slate,history,lineup).model));}catch(e){rows.push({sport:'NFL',gameId:String(g.game_id),error:e.message});}
}
console.log(JSON.stringify({purpose:'Hosting capacity diagnostic, not a production forecast or model change',edge_cpu_limit_ms:2000,rows},null,2));
if(!rows.some(r=>r.sport==='NBA'&&r.draws===100000)||!rows.some(r=>r.sport==='NFL'&&r.draws===100000))throw Error('Insufficient live benchmark coverage: do not enable capture.');
if(!checked.has('NBA')||!checked.has('NFL'))throw Error('Both sports require a successful full-scale independent replay.');

