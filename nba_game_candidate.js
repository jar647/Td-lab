/* Game simulator only. No prop ranking or parlay generator integration. */
(function(root,factory){
 const strength=typeof module==='object'&&module.exports?require('./nba_spread_strength.js'):root.CookNBASpreadStrength;
 const api=factory(strength);
 if(typeof module==='object'&&module.exports)module.exports=api;
 root.CookNBAGameCandidate=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(strength){
'use strict';
const fields={minutes:'MIN',points:'PTS',rebounds:'REB',assists:'AST'};
const num=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v))?Number(v):null;
const usable=p=>p&&!p.didNotPlay&&num(p.stats?.MIN)>0&&Object.values(fields).every(k=>num(p.stats?.[k])!==null);
const mean=xs=>xs.length?xs.reduce((s,v)=>s+v,0)/xs.length:null;
function priorShotBudget(prior,team){
 const history=prior.filter(g=>g.home===team||g.away===team).slice(0,12),own=[],allowed=[];
 for(const g of history){
  const side=t=>{
   const ps=g.players.filter(p=>p.team===t&&!p.didNotPlay);
   const rows=ps.map(p=>({m:num(p.stats?.MIN),fga:Number(p.stats?.FG?.split('-')[1])}));
   if(rows.some(r=>r.m===null||!Number.isFinite(r.fga)||r.fga<0))return null;
   const minutes=rows.reduce((s,r)=>s+r.m,0),periods=Math.max(0,Math.round((minutes-240)/25));
   if(Math.abs(minutes-(240+25*periods))>6)return null;
   return rows.reduce((s,r)=>s+r.fga,0)*48/(48+5*periods);
  };
  const h=side(team),a=side(g.home===team?g.away:g.home);
  if(h!==null&&a!==null){own.push(h);allowed.push(a)}
 }
 if(own.length<6)throw Error('Insufficient prior shot-volume evidence');
 return {own:mean(own),allowed:mean(allowed),games:own.length};
}
function volumePaceModel(model,prior,forecast,share){
 const m=JSON.parse(JSON.stringify(model)),h=priorShotBudget(prior,m.game.home),a=priorShotBudget(prior,m.game.away);
 const target=(h.own+h.allowed+a.own+a.allowed)/4;
 const audits=[m.game.home,m.game.away].map(t=>forecast.reboundAudit[t]);
 const attempts=mean(audits.map(x=>x.fga)),possessions=mean(audits.map(x=>x.possessions));
 // Remove expected OT exposure before comparing regulation-normalized budgets.
 const regulationFactor=48/(48+5*forecast.overtimePeriods);
 const perPoss=attempts/possessions,regAttempts=attempts*regulationFactor;
 if(![target,regAttempts,perPoss].every(Number.isFinite)||perPoss<=0)throw Error('Invalid shot budget');
 const change=Math.max(-4,Math.min(4,(target-regAttempts)/perPoss));
 m.pace=Math.max(75,Math.min(120,m.pace+share*change));
 return {model:m,target,regAttempts,change:m.pace-model.pace};
}
function roleRateModel(candidate,prior,reboundOnly=false){
 const m=JSON.parse(JSON.stringify(candidate));
 const mappings={fga:q=>Number(q.stats.FG.split('-')[1]),tpa:q=>Number(q.stats['3PT'].split('-')[1]),fta:q=>Number(q.stats.FT.split('-')[1]),orb:q=>num(q.stats.OREB),drb:q=>num(q.stats.DREB),ast:q=>num(q.stats.AST),to:q=>num(q.stats.TO)};
 for(const [team,t] of Object.entries(m.teams)){
  const recent=prior.filter(g=>g.home===team||g.away===team).slice(0,20);
  for(const p of t.players){
   const history=recent.flatMap(g=>g.players.filter(q=>q.team===team&&q.id===p.id&&usable(q)&&q.starter===p.starting));
   if(history.length<3)continue;
   const mins=history.reduce((s,q)=>s+num(q.stats.MIN),0),blend=mins/(mins+200);
   for(const [field,fn] of Object.entries(mappings)){
    if(reboundOnly&&!['orb','drb'].includes(field))continue;
    const counts=history.map(fn);if(!counts.every(v=>Number.isFinite(v)&&v>=0))continue;
    p[field]=(1-blend)*p[field]+blend*counts.reduce((s,v)=>s+v,0)/mins;
   }
   if(p.tpa>p.fga)throw Error('Role rates violate shot attempt budget');
  }
 }
 return m;
}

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
 if(rotationSignature(adjusted.model)!==signature)throw Error('Existing rotation plan changed');
 if(rotationSignature(base)!==signature)throw Error('Original model mutated');
 return {model:adjusted.model,diagnostics:{mode:'SHADOW_ONLY',priorGames:prior.length,paceChange:adjusted.change,shotTarget:adjusted.target,baselineRegFGA:adjusted.regAttempts,rotationPreserved:true}};
}

return {prepare,rotationSignature};
});
