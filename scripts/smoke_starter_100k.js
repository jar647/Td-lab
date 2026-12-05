'use strict';
const fs=require('node:fs'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const api=require('./starter_matchup_replay_engine');
const file=process.argv[2]||'data/nba_games.json',buf=fs.readFileSync(file);
assert.equal(crypto.createHash('sha256').update(buf).digest('hex'),'2b6a277ababe7418f3c5e93b345619a6aa85c5b8cce925b8f8d1b3d5a61af338');
// One 53-minute game and one regulation game, same observed workload.
const synthetic=[{minutes:35,starter:true,gameDuration:48},{minutes:40,starter:true,gameDuration:53}];
const evidence=api.starterMinuteEvidence(synthetic);
assert.equal(evidence.last10,37.5);
assert(Math.abs(evidence.referenceMinutes-(35+40*48/53)/2)<1e-10);
assert.equal(evidence.overtimeGames,1);
assert.equal(evidence.unknownDurationGames,0);
const unknown=api.starterMinuteEvidence([{minutes:34,starter:true}]);
assert.equal(unknown.referenceMinutes,34);
assert.equal(unknown.unknownDurationGames,1);
const feed=JSON.parse(buf),games=api.records(feed,Date.parse(feed.generated_at)).slice(0,64);
let model;
for(const g of games){
 const now=Date.parse(g.date)-1,prior={...feed,games:feed.games.filter(x=>Date.parse(x.date)+4*3600000<=now&&x.status==='STATUS_FINAL')};
 try{const m=api.build({id:g.id,date:g.date,home:g.home,away:g.away,season_type:g.season_type,status:'STATUS_SCHEDULED'},prior,{injuries:[]},{},now,{historical:true,propRecentRates:true,rotationAbsenceSensitivity:false});if(Object.values(m.teams).every(t=>t.starterFirst&&t.players.filter(p=>p.starting).length===5)){model=m;break;}}catch(e){console.log('Skipped unsupported fixture',g.id,e.message);}
}
assert(model,'No supported two-team starter-first fixture');
for(const t of Object.values(model.teams)){assert(Math.abs(Object.values(t.minutes).reduce((s,v)=>s+v,0)-240)<1e-7);for(const p of t.players.filter(p=>p.starting)){const e=api.starterMinuteEvidence(p.starterMinuteHistory||p.statHistory);assert(Math.abs(t.minutes[p.id]-Math.min(p.minutesLimit??48,e.referenceMinutes))<1e-8);}}
const count=100000,start=Date.now(),sim=api.draws(model,count,6472026,{collectPlayerOutcomes:true,collectPlayerMinutes:true,playerWorkloadVariation:true});
const report=[];
for(const [team,t] of Object.entries(model.teams)){
 const total=t.players.reduce((s,p)=>s+sim.players.find(x=>x.id===p.id).minutes,0);
 assert(Math.abs(total-(240+25*sim.overtimePeriods))<1e-5,'Team minute budget');
 const reg=t.players.reduce((s,p)=>s+sim.players.find(x=>x.id===p.id).regulationMinutes,0),ot=t.players.reduce((s,p)=>s+sim.players.find(x=>x.id===p.id).overtimeMinutes,0);
 assert(Math.abs(reg-240)<1e-5,'Regulation minutes must equal 240');assert(Math.abs(ot-25*sim.overtimePeriods)<1e-5,'Overtime minutes counted once');
 for(const p of t.players.filter(p=>p.starting)){
  const avg=sim.players.find(x=>x.id===p.id),samples=sim.playerOutcomes[p.id],e=api.starterMinuteEvidence(p.starterMinuteHistory||p.statHistory);
  for(const k of ['minutes','points','rebounds','assists','threes']){assert.equal(samples[k].length,count);assert(samples[k].every(x=>Number.isFinite(x)&&x>=0));}
  assert(Math.abs(avg.regulationMinutes-t.minutes[p.id])<3,'Starter regulation mean deviates by at least 3 minutes');
  assert(avg.overtimeMinutes>=-1e-8&&Math.abs(avg.minutes-avg.regulationMinutes-avg.overtimeMinutes)<1e-8,'Player overtime decomposition');
  report.push({team,id:p.id,name:p.name,last5:e.last5,last10:e.last10,season:e.availableHistory,historicalRegulation:e.referenceMinutes,historicalOTGames:e.overtimeGames,planned:t.minutes[p.id],regulation:avg.regulationMinutes,overtime:avg.overtimeMinutes,simulated:avg.minutes,points:avg.points,rebounds:avg.rebounds,assists:avg.assists});
 }
}
assert.equal(report.length,10);console.log(JSON.stringify({fixture:model.game,draws:count,elapsedMs:Date.now()-start,players:report},null,2));
