#!/usr/bin/env node
'use strict';
// Development-only starter-first workload benchmark. Same candidate pool as
// the adapted challenger; no actual target starters or target box scores.
const fs=require('node:fs'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const engine=require('../nba_possession_engine');
const control=require('./challenger_workload_adapter');
const HASH='2b6a277ababe7418f3c5e93b345619a6aa85c5b8cce925b8f8d1b3d5a61af338';
const mean=a=>a.length?a.reduce((s,x)=>s+x,0)/a.length:null;
const sum=a=>a.reduce((s,x)=>s+x,0);
function minutes(r){
 if(r?.didNotPlay===true)return 0;
 const raw=r?.stats?.MIN;
 if(raw==null||raw===''||raw==='--')return null;
 const p=String(raw).split(':').map(Number);
 const x=p.length===2?p[0]+p[1]/60:p[0];
 return Number.isFinite(x)&&x>=0?x:null;
}
function teamPrior(game,feed,team){
 const cutoff=Date.parse(game.date)-4*3600000,seen=new Set();
 return feed.filter(g=>g.status==='STATUS_FINAL'&&g.season_type===2&&Date.parse(g.date)<=cutoff&&(g.home===team||g.away===team))
 .sort((a,b)=>Date.parse(b.date)-Date.parse(a.date)||String(a.id).localeCompare(String(b.id)))
 .filter(g=>{const id=String(g.id);if(seen.has(id))return false;seen.add(id);return true;});
}
function evidence(c,prior){
 const history=prior.map(g=>{const r=(g.players||[]).find(r=>String(r.id)===c.player_id&&r.team===c.team);return {minutes:minutes(r),starter:r?.starter===true};});
 const starts=history.filter(r=>r.starter&&r.minutes>0).map(r=>r.minutes);
 const played=history.filter(r=>r.minutes>0).map(r=>r.minutes);
 return {...c,recent_starts:history.slice(0,5).filter(r=>r.starter&&r.minutes>0).length,last_start_index:history.findIndex(r=>r.starter&&r.minutes>0),starts_count:starts.length,last5_start_minutes:mean(starts.slice(0,5)),last10_start_minutes:mean(starts.slice(0,10)),season_start_minutes:mean(starts),recent_played_minutes:mean(played.slice(0,10))};
}
function allocateStarterFirst(candidates){
 if(candidates.length<6)throw Error('Starter-first allocation requires at least six candidates');
 const ranked=[...candidates].sort((a,b)=>b.recent_starts-a.recent_starts||
 (a.last_start_index<0?Infinity:a.last_start_index)-(b.last_start_index<0?Infinity:b.last_start_index)||
 (b.last10_start_minutes??b.recent_played_minutes??0)-(a.last10_start_minutes??a.recent_played_minutes??0)||a.player_id.localeCompare(b.player_id));
 const starters=ranked.slice(0,5),bench=ranked.slice(5);
 // Keep starter averages fixed; use the control's expected workload weights
 // for the residual bench pool. No participation multiplier on starter minutes.
 const fixed=Object.fromEntries(starters.map(p=>[p.player_id,Math.min(48,p.starts_count>=2?p.last10_start_minutes:p.recent_played_minutes??p.conditional_minutes)]));
 const residual=240-sum(Object.values(fixed));
 const weights=Object.fromEntries(bench.map(p=>{
 const floor=p.projected_role==='starter'?Math.max(p.conditional_minutes,26):p.projected_role==='core_bench'?Math.max(p.conditional_minutes,12):p.conditional_minutes;
 return [p.player_id,Math.max(.01,Math.min(48,p.participation_probability*floor))];
 }));
 const assigned=engine.allocate(weights,residual,48);
 if(!assigned||residual<0||Math.abs(sum(Object.values(fixed))+sum(Object.values(assigned))-240)>1e-6)throw Error('Infeasible starter-first budget');
 return candidates.map(p=>({...p,projected_role:Object.hasOwn(fixed,p.player_id)?'starter':'bench',projected_minutes:fixed[p.player_id]??assigned[p.player_id],starter_first:true}));
}
function predictGame(game,feed){
 const base=control.predictGame({id:game.id,date:game.date,home:game.home,away:game.away},feed);
 return [game.home,game.away].flatMap(team=>allocateStarterFirst(base.filter(p=>p.team===team).map(p=>evidence(p,teamPrior(game,feed,team)))));
}
function generate(feed){
 return engine.records(feed,Date.parse(feed.generated_at)).slice(0,64).flatMap(g=>predictGame(g,feed.games));
}
function selfTest(){
 const rows=Array.from({length:12},(_,i)=>({game_id:'g',player_id:String(i),team:'A',recent_starts:i<5?5:0,last_start_index:i<5?0:-1,starts_count:i<5?10:0,last10_start_minutes:i<5?32:null,recent_played_minutes:12,conditional_minutes:12,participation_probability:.8,projected_role:'fringe_bench'}));
 const out=allocateStarterFirst(rows);
 assert.equal(out.filter(p=>p.projected_role==='starter').length,5);
 assert.equal(sum(out.filter(p=>p.projected_role==='starter').map(p=>p.projected_minutes)),160);
 assert(Math.abs(sum(out.map(p=>p.projected_minutes))-240)<1e-8);
 assert(out.every(p=>p.projected_minutes>=0&&p.projected_minutes<=48));
 assert.equal(minutes({stats:{MIN:'33:30'}}),33.5);
 assert.equal(minutes({didNotPlay:true}),0);
 console.log('6 starter-first fixtures passed');
}
if(require.main===module){
 if(process.argv.includes('--self-test')){selfTest();process.exit(0);}
 const [file,out]=process.argv.slice(2),bytes=fs.readFileSync(file);
 assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),HASH);
 const rows=generate(JSON.parse(bytes));
 assert.equal(new Set(rows.map(p=>p.game_id)).size,64);
 fs.writeFileSync(out,JSON.stringify(rows,null,2));
 console.log(JSON.stringify({rows:rows.length,gameCount:64,method:'last10 prior starts fixed; bench residual via unchanged control weights'}));
}
module.exports={generate,predictGame,allocateStarterFirst,selfTest};
