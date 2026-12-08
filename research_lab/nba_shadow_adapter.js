'use strict';
// Research only: do not replace the production engine or select live starters.
const {volumePaceModel,roleRateModel}=require('./nba_frozen_candidate');
const strength=require('../nba_spread_strength');
const assert=require('node:assert/strict');

function rotationSignature(model){
 return JSON.stringify(Object.fromEntries(Object.entries(model.teams).map(([team,t])=>[team,{
  starters:t.starters,minutes:t.minutes,starterFirst:t.starterFirst,
  players:t.players.map(p=>({id:p.id,starting:p.starting,weight:p.weight,status:p.status}))
 }])));
}

function prepare(game,feed,engine,base,now=Date.now()){
 if(!Number.isFinite(now)||Date.parse(game.date)<=now||String(base.game.id)!==String(game.id))throw Error('Invalid pregame model identity or clock');
 if(base.game.home!==game.home||base.game.away!==game.away)throw Error('Team identity mismatch');
 const signature=rotationSignature(base);
 const cutoff=Math.min(now,Date.parse(game.date)-4*3600000);
 // Use only complete pregame history. Normalize live clock strings to the
 // same numeric minute representation used by the validated archive adapter.
 const validIds=new Set(engine.records(feed,cutoff).map(g=>String(g.id)));
 const prior=(feed.games||[]).filter(g=>g.status==='STATUS_FINAL'&&Number(g.season_type)===2&&validIds.has(String(g.id))&&Date.parse(g.date)<cutoff&&Date.parse(g.date)>=Date.parse(game.date)-90*86400000).sort((a,b)=>Date.parse(b.date)-Date.parse(a.date)).map(g=>({...g,players:(g.players||[]).map(p=>{
  const raw=p.stats?.MIN;
  if(typeof raw!=='string'||!/^\d+:\d{2}$/.test(raw))return p;
  const [m,s]=raw.split(':').map(Number);
  return {...p,stats:{...p.stats,MIN:s<60?m+s/60:null}};
 })}));
 if(prior.some(g=>String(g.id)===String(game.id)))throw Error('Target leakage');
 if(!prior.length)throw Error('No validated prior shot history');
 const seed=6472026;
 const rebound=roleRateModel(base,prior,true);
 const pilot=engine.draws(rebound,1000,seed,{collectPlayerOutcomes:true});
 // Preserve an existing strength anchor if present instead of applying twice.
 const anchored=base.strengthAnchor?rebound:strength.anchor(game,{games:prior},engine,rebound,pilot,now).model;
 const scoringPilot=engine.draws(anchored,1000,seed,{collectReboundAudit:true});
 const adjusted=volumePaceModel(anchored,prior,scoringPilot,1);
 assert.equal(rotationSignature(adjusted.model),signature,'Existing rotation plan changed');
 assert.equal(rotationSignature(base),signature,'Original model mutated');
 return {model:adjusted.model,diagnostics:{mode:'SHADOW_ONLY',priorGames:prior.length,paceChange:adjusted.change,shotTarget:adjusted.target,baselineRegFGA:adjusted.regAttempts,rotationPreserved:true}};
}
module.exports={prepare,rotationSignature};
