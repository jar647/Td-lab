#!/usr/bin/env node
'use strict';
// Adapted from the supplied challenger. Preserves its workload formula;
// fixes feed schema, chronological cohort, candidate leakage and cap allocator.
const fs=require('node:fs'),crypto=require('node:crypto'),path=require('node:path'),assert=require('node:assert/strict');
const engine=require('../nba_possession_engine');
const EXPECTED_SHA256='2b6a277ababe7418f3c5e93b345619a6aa85c5b8cce925b8f8d1b3d5a61af338';
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const avg=a=>a.reduce((s,x)=>s+x,0)/a.length;
function parseMinutes(row){
 if(row.didNotPlay===true)return 0;
 const raw=row.stats?.MIN;
 if(raw==null||raw===''||raw==='--')return null;
 const parts=String(raw).split(':').map(Number);
 const n=parts.length===2?parts[0]+parts[1]/60:parts[0];
 return Number.isFinite(n)&&n>=0?n:null;
}
function roleHistory(history){
 const recent=history.slice(-10),n=recent.length;
 if(!n)return {pPlay:.55,conditionalMinutes:14,role:'fringe_bench',starterShare:0};
 const played=recent.filter(r=>r.minutes>0),starterShare=recent.filter(r=>r.started).length/n;
 const pPlay=clamp((played.length+1.4)/(n+2),.05,.99);
 const roleRows=played.filter(r=>r.started===(starterShare>=.5));
 const source=roleRows.length>=2?roleRows:played;
 const flat=source.length?avg(source.map(r=>r.minutes)):14;
 const weighted=source.length?source.reduce((s,r,i)=>s+r.minutes*(i+1),0)/(source.length*(source.length+1)/2):flat;
 const conditionalMinutes=.65*weighted+.35*flat;
 return {pPlay,conditionalMinutes,role:starterShare>=.6?'starter':conditionalMinutes>=16?'core_bench':'fringe_bench',starterShare};
}
function allocateTeam(candidates){
 const active=candidates.filter(c=>!c.confirmed_out);
 const caps=Object.fromEntries(active.map(c=>[c.player_id,Math.min(48,c.minute_cap??48)]));
 const weights=Object.fromEntries(active.map(c=>{
  const floor=c.role==='starter'?Math.max(c.conditionalMinutes,26):c.role==='core_bench'?Math.max(c.conditionalMinutes,12):c.conditionalMinutes;
  return [c.player_id,Math.max(.01,Math.min(c.pPlay*floor,caps[c.player_id]))];
 }));
 const minutes=engine.allocate(weights,240,caps);
 if(!minutes||Math.abs(Object.values(minutes).reduce((s,x)=>s+x,0)-240)>1e-6)throw Error('Infeasible 240-minute allocation');
 return candidates.map(c=>({game_id:c.game_id,player_id:c.player_id,team:c.team,projected_minutes:minutes[c.player_id]??0,participation_probability:c.confirmed_out?0:c.pPlay,conditional_minutes:c.conditionalMinutes,projected_role:c.role}));
}
function predictGame(game,prior){
 // Only target ID, teams and time are permitted here. Never read game.players.
 const cutoff=Date.parse(game.date)-4*3600000;
 const history=prior.filter(g=>g.status==='STATUS_FINAL'&&g.season_type===2&&Date.parse(g.date)<=cutoff).sort((a,b)=>Date.parse(b.date)-Date.parse(a.date)||String(a.id).localeCompare(String(b.id)));
 const latestTeam=new Map(),seen=new Set();
 const unique=history.filter(g=>{const id=String(g.id);if(seen.has(id))return false;seen.add(id);return true;});
 for(const g of unique)for(const row of g.players||[])if(row.id!=null&&row.team&&!latestTeam.has(String(row.id)))latestTeam.set(String(row.id),row.team);
 const predictions=[];
 for(const team of [game.home,game.away]){
  const recentGames=unique.filter(g=>g.home===team||g.away===team).slice(0,10);
  // Candidate pool is derived from earlier team records, not the target box.
  const ids=new Set(recentGames.flatMap(g=>(g.players||[]).filter(r=>r.team===team&&r.id!=null&&latestTeam.get(String(r.id))===team).map(r=>String(r.id))));
  const candidates=[];
  for(const id of ids){
   const observations=[];
   for(const g of unique){
    const row=(g.players||[]).find(r=>String(r.id)===id&&r.team===team);
    if(!row)continue; // Missing row is unknown, never an explicit DNP.
    const minutes=parseMinutes(row);
    if(minutes===null)continue;
    observations.push({minutes,started:row.starter===true&&minutes>0});
    if(observations.length===10)break;
   }
   // No archived pregame availability/limits on this frozen replay.
   candidates.push({game_id:String(game.id),player_id:id,team,confirmed_out:false,minute_cap:null,...roleHistory(observations.reverse())});
  }
  predictions.push(...allocateTeam(candidates));
 }
 return predictions;
}
function generate(feed,start=0,end=63){
 const games=engine.records(feed,Date.parse(feed.generated_at)).slice(start,end+1);
 if(games.length!==end-start+1)throw Error('Incomplete comparison game window');
 return games.flatMap(g=>predictGame({id:g.id,date:g.date,home:g.home,away:g.away},feed.games));
}
function selfTest(){
 const base=Array.from({length:8},(_,i)=>({game_id:'g',player_id:String(i),team:'A',pPlay:.9,conditionalMinutes:30,role:'starter',minute_cap:i===0?10:null}));
 const a=allocateTeam(base);
 assert(Math.abs(a.reduce((s,r)=>s+r.projected_minutes,0)-240)<1e-8);
 assert.equal(a[0].projected_minutes,10);
 assert(a.every(r=>r.projected_minutes<=48));
 assert.throws(()=>allocateTeam(base.slice(0,4)),/Infeasible/);
 assert.equal(parseMinutes({stats:{MIN:'12:30'}}),12.5);
 assert.equal(parseMinutes({didNotPlay:true}),0);
 assert.equal(parseMinutes({stats:{MIN:'--'}}),null);
 const rows=['A','B'].flatMap(team=>Array.from({length:8},(_,i)=>({id:team+i,team,starter:i<5,stats:{MIN:i<5?32:20}})));
 const prior=[{id:'p',date:'2026-11-01T00:00Z',status:'STATUS_FINAL',season_type:2,home:'A',away:'B',players:rows}];
 const g={id:'g',date:'2026-11-02T00:00Z',home:'A',away:'B'};
 assert.deepEqual(predictGame(g,prior),predictGame({...g,players:[{id:'leak'}]},prior));
 assert.deepEqual(predictGame(g,prior),predictGame(g,[...prior,{...prior[0],id:'late',date:'2026-11-01T23:00Z',players:[]}]));
 console.log('9 challenger adapter fixtures passed');
}
if(require.main===module){
 if(process.argv.includes('--self-test')){selfTest();process.exit(0);}
 const args=process.argv.slice(2),arg=(k,d)=>args.includes(k)?args[args.indexOf(k)+1]:d;
 const file=arg('--file','data/nba_games.json'),out=arg('--out','challenger_predictions.json');
 const bytes=fs.readFileSync(file),hash=crypto.createHash('sha256').update(bytes).digest('hex');
 assert.equal(hash,EXPECTED_SHA256,'Frozen feed hash mismatch');
 const result=generate(JSON.parse(bytes),Number(arg('--start',0)),Number(arg('--end',63)));
 assert(result.length>0,'Empty predictions');
 fs.mkdirSync(path.dirname(out),{recursive:true});fs.writeFileSync(out,JSON.stringify(result,null,2)+'\n');
 console.log(JSON.stringify({feed_sha256:hash,rows:result.length,games:new Set(result.map(r=>r.game_id)).size},null,2));
}
module.exports={generate,predictGame,allocateTeam,roleHistory,selfTest};
