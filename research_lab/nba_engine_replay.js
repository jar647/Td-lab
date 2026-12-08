'use strict';
const fs=require('node:fs');
const path=require('node:path');
const engine=require('../game_odds_engine');
const possession=require('../nba_possession_engine');
const source=JSON.parse(fs.readFileSync(path.join(__dirname,'../data/nba_games.json'),'utf8'));
const finals=source.games.filter(g=>g.status==='STATUS_FINAL'&&g.season_type===2&&engine.gamePoints(g)).sort((a,b)=>Date.parse(a.date)-Date.parse(b.date)||String(a.id).localeCompare(String(b.id)));
const selected=finals.slice(-100);
const variants=['baseline','possession','no_venue_split','no_fixed_home','no_venue_or_fixed','strength_anchor'];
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
  const results={baseline:record(b),possession:record(d)};
  // Modify copies only. Context = venueShift*.25 + strength +/- .004 - restPenalty.
  // Counterbalance the fixed term through venueShift, keeping every other input fixed.
  for(const name of variants.slice(2,5)){
   const model=structuredClone(detailed);
   for(const [team,t] of Object.entries(model.possessionModel.teams)){
    if(!Number.isFinite(t.venueShift))throw Error('Invalid venue shift');
    if(name==='no_venue_split'||name==='no_venue_or_fixed')t.venueShift=0;
    if(name==='no_fixed_home'||name==='no_venue_or_fixed')t.venueShift-=(team===target.home?.004:-.004)/.25;
   }
   results[name]=record(engine.simulate(model,{},draws,6472026));
  }
  // Exercise the existing strength integration, not a score-only postprocessing shortcut.
  const anchored=engine.nbaGame(target,prior,{injuries:{injuries:[]},rosters:{},now:tip-1,historical:true,integrateStrength:true});
  if(anchored.strengthError||!anchored.possessionModel?.strengthAnchor)throw Error('Strength anchor unavailable: '+(anchored.strengthError||'missing anchor'));
  results.strength_anchor=record(engine.simulate(anchored,{},draws,6472026));
  rows.push({game_id:String(game.id),date:game.date,...results});
 }catch(error){failures.push({game_id:String(game.id),reason:String(error.message||error)})}
}
function metrics(name,rows){
 const out={n:rows.length};
 for(const key of ['home_error','away_error','margin_error','total_error']){
  const xs=rows.map(r=>r[name][key]);
  out[key]={bias:xs.reduce((s,x)=>s+x,0)/xs.length,mae:xs.reduce((s,x)=>s+Math.abs(x),0)/xs.length,rmse:Math.sqrt(xs.reduce((s,x)=>s+x*x,0)/xs.length)};
 }
 out.brier=rows.reduce((s,r)=>s+r[name].brier,0)/rows.length;
 return out;
}
const report={kind:'historical existing NBA engine comparison',version:possession.VERSION,source_generated_at:source.generated_at,requested:selected.length,successful:rows.length,draws,models:Object.fromEntries(variants.map(v=>[v,metrics(v,rows)])),earlier_cohort:Object.fromEntries(variants.map(v=>[v,metrics(v,rows.filter(r=>selected.slice(0,50).some(g=>String(g.id)===r.game_id)))])),recent_cohort:Object.fromEntries(variants.map(v=>[v,metrics(v,rows.filter(r=>selected.slice(50).some(g=>String(g.id)===r.game_id)))])),failures,limitations:['Recent repository feed only; not full eight-season archive','Four-hour completion proxy, no certified historical publication times','Historical roster inferred from earlier appearances; no confirmed injury or starter snapshots','1000 research draws, not the production 100000','No historical market lines; existing strength-anchor path tested with prior-only data','Venue variants isolate context terms via cloned models; latest 50 already inspected; neither cohort is a certified holdout'],rows};
fs.mkdirSync(path.join(__dirname,'local'),{recursive:true});
fs.writeFileSync(path.join(__dirname,'local/nba_engine_replay.json'),JSON.stringify(report,null,2));
console.log(JSON.stringify({...report,rows:undefined},null,2));
if(selected.length<100||rows.length<95)process.exitCode=1;
