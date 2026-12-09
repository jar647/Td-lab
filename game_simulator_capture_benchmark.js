'use strict';
const fs=require('node:fs'),path=require('node:path');
const engine=require('./game_odds_engine');
const {selectNFL}=require('./game_simulator_learning');
const read=(name,optional=false)=>{const f=path.join(__dirname,'data',name);if(optional&&!fs.existsSync(f))return null;return JSON.parse(fs.readFileSync(f,'utf8'));};
function benchmark(sport,gameId,build){
 const cpu=process.cpuUsage(),wall=performance.now();
 const model=build(),result=engine.simulate(model,{},100000,6472026);
 const elapsed=process.cpuUsage(cpu);
 if(result.runCount!==100000||result.detailedGameCount!==100000||result.audit?.passed!==true)throw Error('Benchmark integrity failed for '+sport);
 return {sport,gameId,draws:result.runCount,cpu_ms:(elapsed.user+elapsed.system)/1000,wall_ms:performance.now()-wall,rss_mb:process.memoryUsage().rss/1048576};
}
const now=Date.now(),rows=[];
const feed=read('nba_games.json'),injuries=read('nba_injuries.json'),rosters=read('nba_rosters.json'),gameContext=read('nba_game_context.json',true);
for(const g of feed.games.filter(g=>g.status==='STATUS_SCHEDULED'&&Date.parse(g.date)>now).slice(0,2)){
 try{rows.push(benchmark('NBA',String(g.id),()=>engine.nbaGame(g,feed,{injuries,rosters,gameContext,now,allowScoreFallback:true,integrateStrength:true})));}catch(e){rows.push({sport:'NBA',gameId:String(g.id),error:e.message});}
}
const slate=read('game_picks.json'),history=read('game_picks_backtest.json'),lineup=read('nfl_score_model_audit.json',true);
for(const g of slate.games.filter(g=>Date.parse(g.kickoff_at)>now).slice(0,2)){
 try{rows.push(benchmark('NFL',String(g.game_id),()=>selectNFL(g,slate,history,lineup).model));}catch(e){rows.push({sport:'NFL',gameId:String(g.game_id),error:e.message});}
}
console.log(JSON.stringify({purpose:'Hosting capacity diagnostic, not a production forecast or model change',edge_cpu_limit_ms:2000,rows},null,2));
if(!rows.some(r=>r.sport==='NBA'&&r.draws===100000)||!rows.some(r=>r.sport==='NFL'&&r.draws===100000))console.warn('Insufficient live benchmark coverage: do not infer capacity.');
