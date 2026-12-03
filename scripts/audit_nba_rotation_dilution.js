/* Research only: explain minutes dilution and evaluate prior-only rotation alternatives.
 * No production engine, selection thresholds or betting probabilities are modified. */
'use strict';
const fs=require('fs'), path=require('path'), engine=require('../nba_possession_engine');
const avg=xs=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:null;
function minutes(p){const [m,s=0]=String(p?.stats?.MIN??'0').split(':').map(Number);return Number.isFinite(m)&&Number.isFinite(s)?m+s/60:0;}
const active=p=>!!p&&!p.didNotPlay&&minutes(p)>0;
function attendance(player,prior){
 const rows=prior.slice(0,8), played=g=>(g.players||[]).some(p=>String(p.id)===String(player.id)&&p.team===player.team&&active(p));
 const appearances=rows.filter(played).length;
 let missed=0;for(const g of rows){if(played(g))break;missed++;}
 return {rate:rows.length?appearances/rows.length:1,missed};
}
function variants(players,prior){
 const a=Object.fromEntries(players.map(p=>[p.id,attendance(p,prior)]));
 const allocate=fn=>engine.allocate(Object.fromEntries(players.map(p=>[p.id,Math.max(.01,fn(p,a[p.id]))])),240);
 return {currentWeight:allocate(p=>p.weight),recentFive:allocate(p=>p.baseline),
  recentFiveAttendance:allocate((p,x)=>p.baseline*(.5+.5*x.rate)),
  roleWeightAbsenceSensitivity:allocate((p,x)=>p.weight*(x.missed>=3?.5:1)),
  unallocatedRecentFive:Object.fromEntries(players.map(p=>[p.id,p.baseline]))};
}
function audit(feed){
 const history=feed.games.filter(g=>g.status==='STATUS_FINAL'&&g.season_type===2).sort((a,b)=>Date.parse(a.date)-Date.parse(b.date));
 const dates=[...new Set(history.map(g=>g.date.slice(0,10)))],split=dates[Math.floor(dates.length*.65)];
 const rows=[],excluded=[];let games=0;
 for(const g of history.filter(g=>g.date.slice(0,10)<split)){
  const cutoff=Date.parse(g.date)-1,prior=history.filter(h=>Date.parse(h.date)+4*3600000<=cutoff);
  let model;try{model=engine.build({id:g.id,home:g.home,away:g.away,date:g.date,status:'STATUS_SCHEDULED'},{...feed,games:prior},{injuries:[]},{},cutoff,{historical:true,rotationAbsenceSensitivity:false});}catch(e){excluded.push({game:g.id,reason:e.message});continue;}
  games++;
  for(const [team,t] of Object.entries(model.teams)){
   const teamPrior=prior.filter(h=>h.home===team||h.away===team).reverse();
   const alternatives=variants(t.players,teamPrior);
   if(Object.values(alternatives).some(x=>!x))throw Error('Unsupported allocation '+g.id+' '+team);
   for(const [name,allocation] of Object.entries(alternatives)){
    const budget=Object.values(allocation).reduce((a,b)=>a+b,0);
    if(name!=='unallocatedRecentFive'&&Math.abs(budget-240)>1e-6)throw Error('Minute budget mismatch '+name);
    for(const p of t.players){
     const actual=g.players.find(x=>String(x.id)===String(p.id)&&x.team===team),played=active(actual);
     rows.push({variant:name,game:g.id,actual:played?minutes(actual):0,predicted:allocation[p.id],played,core:p.baseline>=28,starter:p.recentStarterRate>=.6});
    }
   }
  }
 }
 function summarize(rs){return {observations:rs.length,games:new Set(rs.map(r=>r.game)).size,mae:avg(rs.map(r=>Math.abs(r.predicted-r.actual))),bias:avg(rs.map(r=>r.predicted-r.actual)),meanMinutes:avg(rs.map(r=>r.predicted)),actualMean:avg(rs.map(r=>r.actual))};}
 const metrics={};
 for(const name of new Set(rows.map(r=>r.variant))){
  const rs=rows.filter(r=>r.variant===name);
  metrics[name]={allRotation:summarize(rs),active:summarize(rs.filter(r=>r.played)),inactive:summarize(rs.filter(r=>!r.played)),activeCore:summarize(rs.filter(r=>r.played&&r.core)),activeStarters:summarize(rs.filter(r=>r.played&&r.starter)),activeBench:summarize(rs.filter(r=>r.played&&!r.starter))};
 }
 return {model:engine.VERSION,mode:'DEVELOPMENT_ONLY_RESEARCH',splitDate:split,games,excludedGames:excluded.length,metrics,limits:['Only prior completed box scores enter any allocation. Target participation is used only for grading.','No historical injury announcements; active-only and full rotation results answer different questions.','Allocation-only diagnostics, not simulated game outcomes; overtime and blowout adjustments are not modeled here.','No validation-fold selection, no probability or production promotion. A fresh holdout is required before selecting a changed model.']};
}
if(require.main===module){
 const assert=require('assert/strict'),p={id:'1',team:'A',weight:30,baseline:30};
 assert.deepEqual(attendance(p,[{players:[]},{players:[{id:'1',team:'A',stats:{MIN:'20:30'}}]}]),{rate:.5,missed:1});
 const sample=Array.from({length:8},(_,i)=>({...p,id:String(i)})),v=variants(sample,[]);
 assert(Math.abs(Object.values(v.recentFiveAttendance).reduce((a,b)=>a+b,0)-240)<1e-6);
 const feed=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../data/nba_games.json'))),report=audit(feed);
 if(!report.games)throw Error('No eligible development games');
 const output=JSON.stringify(report,null,2)+'\n';if(process.argv[2])fs.writeFileSync(process.argv[2],output);console.log(output);
}
module.exports={audit,attendance,variants};
