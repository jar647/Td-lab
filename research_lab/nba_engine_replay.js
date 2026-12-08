'use strict';
const fs=require('node:fs');
const path=require('node:path');
const engine=require('../game_odds_engine');
const possession=require('../nba_possession_engine');
const source=JSON.parse(fs.readFileSync(path.join(__dirname,'../data/nba_games.json'),'utf8'));
const finals=source.games.filter(g=>g.status==='STATUS_FINAL'&&g.season_type===2&&engine.gamePoints(g)).sort((a,b)=>Date.parse(a.date)-Date.parse(b.date)||String(a.id).localeCompare(String(b.id)));
const selected=finals.slice(-50);
const rows=[],failures=[];
const draws=1000;
for(const game of selected){
 const tip=Date.parse(game.date),cutoff=tip-4*3600000;
 // Target fixture includes no realized scores, participants, rotations or shot data.
 const target={id:String(game.id),home:game.home,away:game.away,date:game.date,status:'STATUS_SCHEDULED',season_type:2};
 const prior={games:finals.filter(g=>Date.parse(g.date)<cutoff)};
 try{
  const baseline=engine.nbaGame(target,prior);
  const detailed=engine.nbaGame(target,prior,{injuries:{injuries:[]},rosters:{},now:tip-1,historical:true});
  if(!detailed.possessionModel)throw Error('No historical possession model');
  const b=engine.simulate(baseline,{},draws,6472026);
  const d=engine.simulate(detailed,{},draws,6472026);
  const actual=engine.gamePoints(game);
  function record(r){
   const h=r.simulated.home,a=r.simulated.away,p=r.simulated.homeWin;
   if(![h,a,p].every(Number.isFinite)||p<0||p>1)throw Error('Invalid forecast');
   return {home_error:h-actual.homePoints,away_error:a-actual.awayPoints,margin_error:h-a-actual.homePoints+actual.awayPoints,total_error:h+a-actual.homePoints-actual.awayPoints,brier:(p-Number(actual.homePoints>actual.awayPoints))**2};
  }
  rows.push({game_id:String(game.id),date:game.date,baseline:record(b),possession:record(d)});
 }catch(error){failures.push({game_id:String(game.id),reason:String(error.message||error)})}
}
function metrics(name){
 const out={n:rows.length};
 for(const key of ['home_error','away_error','margin_error','total_error']){
  const xs=rows.map(r=>r[name][key]);
  out[key]={bias:xs.reduce((s,x)=>s+x,0)/xs.length,mae:xs.reduce((s,x)=>s+Math.abs(x),0)/xs.length,rmse:Math.sqrt(xs.reduce((s,x)=>s+x*x,0)/xs.length)};
 }
 out.brier=rows.reduce((s,r)=>s+r[name].brier,0)/rows.length;
 return out;
}
const report={kind:'historical existing NBA engine comparison',version:possession.VERSION,source_generated_at:source.generated_at,requested:selected.length,successful:rows.length,draws,models:{baseline:metrics('baseline'),possession:metrics('possession')},failures,limitations:['Recent repository feed only; not full eight-season archive','Four-hour completion proxy, no certified historical publication times','Historical roster inferred from earlier appearances; no confirmed injury or starter snapshots','1000 research draws, not the production 100000','No market lines or advanced strength-anchor experiment'],rows};
fs.mkdirSync(path.join(__dirname,'local'),{recursive:true});
fs.writeFileSync(path.join(__dirname,'local/nba_engine_replay.json'),JSON.stringify(report,null,2));
console.log(JSON.stringify({...report,rows:undefined},null,2));
if(selected.length<50||rows.length<45)process.exitCode=1;
