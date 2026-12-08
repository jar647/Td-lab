'use strict';
// Frozen research helpers. Historical lineup inference is not a live starter selector.
const engine=require('../nba_possession_engine');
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
function inferredStarterModel(model,prior,recency=false){
 const m=JSON.parse(JSON.stringify(model));
 for(const [team,t] of Object.entries(m.teams)){
  const recent=prior.filter(g=>g.home===team||g.away===team).slice(0,5);
  const rank=t.players.map(p=>{const appearances=recent.map(g=>g.players.find(q=>q.team===team&&String(q.id)===String(p.id)));const starts=appearances.reduce((s,q,i)=>s+(q?.starter&&usable(q)?(recency?2**(4-i):5-i):0),0);return {p,starts};}).sort((a,b)=>b.starts-a.starts||b.p.weight-a.p.weight||String(a.p.id).localeCompare(String(b.p.id)));
  if(rank.length<6||rank[4].starts<=0)throw Error('Insufficient prior starter evidence');
  const ids=new Set(rank.slice(0,5).map(x=>x.p.id));
  for(const p of t.players)p.starting=ids.has(p.id);
  t.starters=[...ids];
  const plan=engine.starterFirstMinutes(t.players,Object.fromEntries(t.players.map(p=>[p.id,p.weight])));
  if(!plan||Math.abs(Object.values(plan).reduce((a,b)=>a+b,0)-240)>1e-6)throw Error('Starter plan failed minute budget');
  t.minutes=plan;t.starterFirst=true;
  for(const p of t.players)p.weight=plan[p.id];
 }
 return m;
}

module.exports={priorShotBudget,volumePaceModel,roleRateModel,inferredStarterModel};
