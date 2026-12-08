'use strict';
const fs=require('node:fs');
const assert=require('node:assert/strict');
const engine=require('../nba_possession_engine');
const strength=require('../nba_spread_strength');
const {volumePaceModel,roleRateModel,inferredStarterModel}=require('./nba_frozen_candidate');
const shadow=require('./nba_shadow_adapter');
const {games}=JSON.parse(fs.readFileSync('/tmp/prop-shop-nba-archive.json','utf8'));
const priorReport=JSON.parse(fs.readFileSync('research_lab/local/nba_player_archive_replay_pace-validation.json','utf8'));
const mean=a=>a.reduce((s,v)=>s+v,0)/a.length;
const selected=[...new Set(priorReport.paceGames.map(x=>x.season))].filter((_,i,a)=>i===0||i===a.length-1).map(season=>priorReport.paceGames.find(x=>x.season===season).game);
assert.equal(selected.length,2);
const summaries=[],shadowOnly=process.env.NBA_SHADOW_ONLY==='1';
for(const id of selected){
 const g=games.find(x=>x.id===id),tip=Date.parse(g.date),cutoff=tip-4*3600000;
 const prior=games.filter(x=>x.season===g.season&&Date.parse(x.date)<cutoff&&Date.parse(x.date)>=tip-90*86400000).sort((a,b)=>Date.parse(b.date)-Date.parse(a.date));
 assert.ok(prior.every(x=>x.id!==id&&Date.parse(x.date)<cutoff));
 const target={id,date:g.date,home:g.home,away:g.away,season_type:2,status:'STATUS_SCHEDULED'};
 const base=engine.build(target,{games:prior},{injuries:[]},{},tip-1,{historical:true});
 const starter=inferredStarterModel(base,prior),reb=roleRateModel(starter,prior,true);
 const seed=6472026,rf=engine.draws(reb,1000,seed,{collectPlayerOutcomes:true});
 const anchored=strength.anchor(target,{games:prior},engine,reb,rf,tip-1);
 const pilot=engine.draws(anchored.model,1000,seed,{collectPlayerOutcomes:true,collectReboundAudit:true});
 const adj=volumePaceModel(anchored.model,prior,pilot,1),model=adj.model;
 // The deployment adapter is tested separately: it must not replace the
 // established rotation, and must refuse a target already underway.
 const liveRotation=shadow.prepare(target,{games:prior},engine,base,tip-1);
 assert.equal(shadow.rotationSignature(liveRotation.model),shadow.rotationSignature(base));
 assert.ok(liveRotation.diagnostics.rotationPreserved);
 assert.throws(()=>shadow.prepare(target,{games:prior},engine,base,tip),/Invalid pregame/);
 const shadowDraws=engine.draws(liveRotation.model,1000,seed);
 assert.ok(shadowDraws.home.every(Number.isFinite)&&shadowDraws.away.every(Number.isFinite));
 for(const team of [g.home,g.away])assert.ok(Math.abs(Object.values(model.teams[team].minutes).reduce((s,x)=>s+x,0)-240)<1e-6);
 if(shadowOnly){summaries.push({game:id,season:g.season,shadowRotationAudit:liveRotation.diagnostics});continue;}
 const run=(s,n)=>engine.draws(model,n,s,{collectPlayerOutcomes:true,collectPlayerMinutes:true,collectReboundAudit:true});
 const start=Date.now(),full=run(seed,100000),seconds=(Date.now()-start)/1000;
 assert.equal(full.runCount,100000);assert.equal(full.home.length,100000);assert.equal(full.away.length,100000);
 const summarize=f=>{
  const n=f.runCount,margin=f.home.map((h,i)=>h-f.away[i]),total=f.home.map((h,i)=>h+f.away[i]);
  const prob=(a,line)=>a.reduce((s,v)=>s+Number(v>line),0)/n;
  for(const team of [g.home,g.away]){
   const ps=f.players.filter(p=>p.team===team),score=team===g.home?f.home:f.away;
   const audit=f.reboundAudit[team];
   assert.ok(Math.abs(2*audit.fgm+audit.tpm+audit.ftm-mean(score))<1e-7);
   assert.ok(Math.abs(ps.reduce((s,p)=>s+p.regulationMinutes,0)-240)<1e-5);
   assert.ok(Math.abs(ps.reduce((s,p)=>s+p.minutes,0)-(240+25*f.overtimePeriods))<1e-5);
   for(const p of ps)assert.equal(f.playerOutcomes[p.id].points.length,n);
   for(let i=0;i<n;i++){
    let pts=0,minutes=0;
    for(const p of ps){const o=f.playerOutcomes[p.id];pts+=o.points[i];minutes+=o.minutes[i];assert.ok(o.points[i]>=0&&o.rebounds[i]>=0&&o.assists[i]>=0);}
    assert.equal(pts,score[i]);
    assert.ok(Math.abs((minutes-240)/25-Math.round((minutes-240)/25))<1e-6);
   }
  }
  return {home_mean:mean(f.home),away_mean:mean(f.away),home_win:prob(margin,0),home_cover:prob(margin,3.5),over_total:prob(total,224.5),home_over:prob(f.home,112.5),away_over:prob(f.away,112.5),overtime_rate:f.overtimeRate,player_count:f.players.length};
 };
 const a=summarize(full);
 // Hash exact arrays for reproducibility without retaining a second full output.
 const crypto=require('node:crypto');
 function digest(f){const hash=crypto.createHash('sha256');for(const v of [f.home,f.away,...Object.values(f.playerOutcomes).flatMap(x=>Object.values(x))])hash.update(JSON.stringify(v));return hash.digest('hex');}
 const checksum=digest(full);
 // Release large outcome arrays before subsequent independent draws.
 full.playerOutcomes=null;
 if(global.gc)global.gc();
 const repeat=run(seed,100000);
 assert.equal(digest(repeat),checksum);
 repeat.playerOutcomes=null;if(global.gc)global.gc();
 const independent=run(seed+1,100000),b=summarize(independent);
 const differences=Object.fromEntries(['home_win','home_cover','over_total','home_over','away_over'].map(k=>[k,Math.abs(a[k]-b[k])]));
 assert.ok(Math.max(...Object.values(differences))<.02);
 independent.playerOutcomes=null;if(global.gc)global.gc();
 summaries.push({game:id,season:g.season,seconds,paceChange:adj.change,draws:100000,metrics:a,crossSeedProbabilityDifference:differences,shadowRotationAudit:liveRotation.diagnostics});
}
const report={status:'PASSED',mode:shadowOnly?'SHADOW_ROTATION_SMOKE':'FULL_SCALE',fixtures:summaries,limitations:['Historical inferred lineups, not confirmed live starters','Technical scale audit only, not new accuracy validation','Uses 1000-draw pilot from frozen candidate and 100000 final trials','No production deployment']};
fs.writeFileSync('research_lab/local/'+(shadowOnly?'nba_shadow_rotation_audit':'nba_candidate_scale_audit')+'.json',JSON.stringify(report,null,2));
console.log(JSON.stringify(report,null,2));
