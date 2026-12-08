'use strict';
const fs=require('node:fs');
const engine=require('../nba_possession_engine');
const strength=require('../nba_spread_strength');
const testStrength=process.env.NBA_REPLAY_STRENGTH==='1';
const testPace=testStrength&&process.env.NBA_REPLAY_PACE==='1';
const {games}=JSON.parse(fs.readFileSync('/tmp/prop-shop-nba-archive.json','utf8'));
const sorted=games.sort((a,b)=>Date.parse(a.date)-Date.parse(b.date)||String(a.id).localeCompare(String(b.id)));
const fields={minutes:'MIN',points:'PTS',rebounds:'REB',assists:'AST'};
const num=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v))?Number(v):null;
const usable=p=>p&&!p.didNotPlay&&num(p.stats?.MIN)>0&&Object.values(fields).every(k=>num(p.stats?.[k])!==null);
const mean=xs=>xs.length?xs.reduce((s,v)=>s+v,0)/xs.length:null;
const rows=[],gameRows=[],failures=[],coverage=[];
const candidateRows=[],candidateGames=[],candidateFailures=[];
const roleRows=[],roleGames=[],roleFailures=[],rateDiagnostics=[];
const reboundRoleRows=[],reboundRoleGames=[],reboundRoleFailures=[],probabilityRows=[];
const strengthRows=[],strengthGames=[],strengthFailures=[],strengthMarketRows=[],strengthScoringEvents=[];
const paceRows=[],paceGames=[],paceMarketRows=[],paceFailures=[];
const thresholds={points:[10,15,20,25,30],rebounds:[4,6,8,10,12],assists:[2,4,6,8,10]};
const recencyRows=[],recencyGames=[],recencyFailures=[];
const eventBudgetRows=[],eventBudgetFailures=[];
const allocationRows=[],allocationGames=[],allocationFailures=[];
function scoringEvents(forecast,game){
 return [game.home,game.away].map((team,index)=>{
  const predicted=forecast.reboundAudit[team];
  const actual={fga:0,fgm:0,tpa:0,tpm:0,fta:0,ftm:0,turnovers:0,orb:0};
  for(const player of game.players.filter(p=>p.team===team&&usable(p))){
   for(const [stat,made,attempts] of [['FG','fgm','fga'],['3PT','tpm','tpa'],['FT','ftm','fta']]){
    const [m,a]=player.stats[stat].split('-').map(Number);
    actual[made]+=m;actual[attempts]+=a;
   }
   actual.turnovers+=Number(player.stats.TO);
   actual.orb+=Number(player.stats.OREB);
  }
  const observed=index?game.official_away_score:game.official_home_score;
  const simulated=mean(index?forecast.away:forecast.home);
  const fieldPoints=x=>2*x.fgm+x.tpm;
  if(fieldPoints(actual)+actual.ftm!==observed||Math.abs(fieldPoints(predicted)+predicted.ftm-simulated)>1e-8)
   throw Error('Scoring event reconciliation failed');
  const fgVolume=(predicted.fga-actual.fga)*fieldPoints(actual)/Math.max(1,actual.fga);
  const ftVolume=(predicted.fta-actual.fta)*actual.ftm/Math.max(1,actual.fta);
  return {game:game.id,team,scoreError:simulated-observed,fgVolume,
   fgEfficiency:fieldPoints(predicted)-fieldPoints(actual)-fgVolume,ftVolume,
   ftEfficiency:predicted.ftm-actual.ftm-ftVolume,possessions:predicted.possessions,
   ...Object.fromEntries(Object.keys(actual).map(k=>[k+'Error',predicted[k]-actual[k]]))};
 });
}
// Both candidates use pregame historical team and opponent shot budgets only.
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
function allocationModel(candidate,prior){
 const m=JSON.parse(JSON.stringify(candidate));
 for(const [team,t] of Object.entries(m.teams)){
  const history=prior.filter(g=>g.home===team||g.away===team).slice(0,12);
  const events={fga:q=>Number(q.stats.FG.split('-')[1]),fta:q=>Number(q.stats.FT.split('-')[1]),orb:q=>num(q.stats.OREB),drb:q=>num(q.stats.DREB),ast:q=>num(q.stats.AST)};
  for(const [key,fn] of Object.entries(events)){
   let starterEvents=0,totalEvents=0,n=0;
   for(const g of history){const ps=g.players.filter(q=>q.team===team&&usable(q));if(ps.filter(q=>q.starter===true).length!==5)continue;const counts=ps.map(fn);if(!counts.every(v=>Number.isFinite(v)&&v>=0))continue;totalEvents+=counts.reduce((a,b)=>a+b,0);starterEvents+=counts.reduce((a,v,i)=>a+(ps[i].starter===true?v:0),0);n++;}
   const total=t.players.reduce((s,p)=>s+t.minutes[p.id]*p[key],0),start=t.players.filter(p=>p.starting).reduce((s,p)=>s+t.minutes[p.id]*p[key],0);
   if(n<6||totalEvents<=0||!(start>0&&start<total))continue;
   const share=start/total,observed=starterEvents/totalEvents,desired=Math.max(.05,Math.min(.95,share+.5*(observed-share)));
   for(const p of t.players){const factor=p.starting?desired/share:(1-desired)/(1-share);p[key]*=factor;if(key==='fga')p.tpa*=factor;}
   if(Math.abs(t.players.reduce((s,p)=>s+t.minutes[p.id]*p[key],0)-total)>1e-7)throw Error('Allocation event budget changed');
  }
 }
 return m;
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
const draws=1000,seed=6472026;
const selected=[];
const sampleMode=['extension','validation','strength-validation','pace-validation'].includes(process.env.NBA_REPLAY_SAMPLE)?process.env.NBA_REPLAY_SAMPLE:'original';
for(const season of new Set(sorted.map(g=>g.season))){
 const gs=sorted.filter(g=>g.season===season);
 const original=new Set(Array.from({length:16},(_,i)=>Math.floor((.30+.69*i/15)*gs.length)));
 if(sampleMode==='original'){for(const i of original)selected.push(gs[i]);}
 else{
  // Deterministic nonoverlapping midpoint sample; same season and date range.
  const extra=new Set();
  for(let i=0;i<16;i++){
   let ix=Math.floor((.30+.69*(i+.5)/16)*gs.length);
   while(original.has(ix)||extra.has(ix))ix++;
   if(ix>=gs.length)throw Error('Extension sample exhausted');
   extra.add(ix);
   if(sampleMode==='extension')selected.push(gs[ix]);
  }
  if(['validation','strength-validation','pace-validation'].includes(sampleMode)){
   // Frozen candidate, 42 new target games per approved season. Neither
   // exploratory target set may be reused in this replication.
   const eligible=gs.map((_,i)=>i).filter(i=>i>=Math.floor(.30*gs.length)&&i<Math.floor(.99*gs.length)&&!original.has(i)&&!extra.has(i));
   if(eligible.length<42)throw Error('Insufficient disjoint validation targets');
   const validated=new Set(Array.from({length:42},(_,j)=>eligible[Math.floor((j+.5)*eligible.length/42)]));
   if(sampleMode==='validation'){for(const ix of validated)selected.push(gs[ix]);}
   else{
    const unseen=eligible.filter(ix=>!validated.has(ix));
    if(unseen.length<42)throw Error('Insufficient fresh strength targets');
    const picks=Array.from({length:42},(_,j)=>unseen[Math.floor((j+.5)*unseen.length/42)]);
    if(new Set(picks).size!==42||picks.some(ix=>original.has(ix)||extra.has(ix)||validated.has(ix)))throw Error('Strength target overlap');
    if(sampleMode==='strength-validation'){for(const ix of picks)selected.push(gs[ix]);}
    else{
     const excluded=new Set([...original,...extra,...validated,...picks]);
     const available=unseen.filter(ix=>!excluded.has(ix));
     if(available.length<42)throw Error('Insufficient new pace targets');
     const fresh=Array.from({length:42},(_,j)=>available[Math.floor((j+.5)*available.length/42)]);
     if(new Set(fresh).size!==42||fresh.some(ix=>excluded.has(ix)))throw Error('Pace sample overlap');
     for(const ix of fresh)selected.push(gs[ix]);
    }
   }
  }
 }
}
for(const g of selected){
 const tip=Date.parse(g.date),cutoff=tip-4*3600000;
 const prior=sorted.filter(x=>x.season===g.season&&Date.parse(x.date)<cutoff&&Date.parse(x.date)>=tip-90*86400000).sort((a,b)=>Date.parse(b.date)-Date.parse(a.date));
 const target={id:g.id,date:g.date,home:g.home,away:g.away,season_type:2,status:'STATUS_SCHEDULED'};
 try{
  if(prior.some(x=>x.id===g.id||Date.parse(x.date)>=cutoff))throw Error('Target leakage');
  const model=engine.build(target,{games:prior},{injuries:[]},{},tip-1,{historical:true});
  const forecast=engine.draws(model,draws,seed);
  const h=mean(forecast.home),a=mean(forecast.away),p=mean(forecast.home.map((v,i)=>Number(v>forecast.away[i])));
  if(![h,a,p].every(Number.isFinite))throw Error('Nonfinite forecast');
  const league=prior.flatMap(x=>[x.official_home_score,x.official_away_score]);
  const teamScores=team=>prior.filter(x=>x.home===team||x.away===team).slice(0,12).map(x=>x.home===team?[x.official_home_score,x.official_away_score]:[x.official_away_score,x.official_home_score]);
  const ht=teamScores(g.home),at=teamScores(g.away);
  const bh=mean([mean(ht.map(x=>x[0])),mean(at.map(x=>x[1]))])+1.25,ba=mean([mean(at.map(x=>x[0])),mean(ht.map(x=>x[1]))])-1.25;
  if(![bh,ba].every(Number.isFinite)||!league.length||!ht.length||!at.length)throw Error('Insufficient game baseline history');
  const am=g.official_home_score-g.official_away_score,st=g.official_home_score+g.official_away_score;
  gameRows.push({id:g.id,season:g.season,margin:h-a-am,total:h+a-st,baselineMargin:bh-ba-am,baselineTotal:bh+ba-st,brier:(p-Number(am>0))**2,homeProbability:p,homeWon:Number(am>0)});
  const projections=new Map(forecast.players.map(p=>[p.team+':'+p.id,p]));
  const starters=g.players.filter(p=>p.starter&&usable(p));
  let covered=0,paired=0;
  for(const player of starters){
   const projected=projections.get(player.team+':'+player.id);
   if(!projected)continue;
   covered++;
   const history=prior.flatMap(x=>x.players.filter(q=>q.id===player.id&&q.team===player.team&&usable(q))).slice(0,5);
   if(history.length<3)continue;
   const record={game:g.id,season:g.season,player:player.id};
   for(const [key,field] of Object.entries(fields)){
    if(!Number.isFinite(projected[key]))throw Error('Nonfinite player mean');
    record[key]=projected[key]-num(player.stats[field]);
    record['baseline_'+key]=mean(history.map(q=>num(q.stats[field])))-num(player.stats[field]);
   }
   rows.push(record);paired++;
  }
  coverage.push({game:g.id,season:g.season,actualStarters:starters.length,covered,paired});
  try{
   const candidate=inferredStarterModel(model,prior);
   const result=engine.draws(candidate,draws,seed,{collectPlayerOutcomes:true});
   const ch=mean(result.home),ca=mean(result.away),cp=mean(result.home.map((v,i)=>Number(v>result.away[i])));
   if(![ch,ca,cp].every(Number.isFinite))throw Error('Nonfinite candidate game forecast');
   const map=new Map(result.players.map(p=>[p.team+':'+p.id,p]));
   const pairedRows=[];
   for(const player of starters){
    const base=rows.find(x=>x.game===g.id&&x.player===player.id),proj=map.get(player.team+':'+player.id);
    if(!base||!proj)continue;
    const row={...base};
    for(const [key,field] of Object.entries(fields)){if(!Number.isFinite(proj[key]))throw Error('Nonfinite candidate player forecast');row['candidate_'+key]=proj[key]-num(player.stats[field]);}
    pairedRows.push(row);
   }
   // Diagnostic only: target realized minutes are read AFTER simulation, never supplied to model or RNG.
   for(const row of pairedRows){
    const actual=starters.find(q=>q.id===row.player);
    const projected=actual&&map.get(actual.team+':'+actual.id);
    if(!actual||!projected||!(projected.minutes>=5))continue;
    const actualMinutes=num(actual.stats.MIN);
    const d={game:g.id,season:g.season,player:row.player,projectedStarter:candidate.teams[actual.team].players.some(q=>q.id===actual.id&&q.starting),actualMinutes,projectedMinutes:projected.minutes};
    for(const key of ['points','rebounds','assists']){
     const observed=num(actual.stats[fields[key]]),predicted=projected[key],rate=predicted/projected.minutes;
     d[key+'_total']=predicted-observed;
     d[key+'_minute']=rate*(projected.minutes-actualMinutes);
     d[key+'_rate']=rate*actualMinutes-observed;
     if(Math.abs(d[key+'_total']-d[key+'_minute']-d[key+'_rate'])>1e-8)throw Error('Error decomposition identity failed');
    }
    rateDiagnostics.push(d);
   }
   // Grade event volumes and allocation separately using actual starter membership
   // ONLY after forecasts. Missing projected players receive no modeled credits.
   for(const team of [g.home,g.away]){
    try{
     const actualPlayers=g.players.filter(q=>q.team===team&&usable(q));
     const actualStarters=actualPlayers.filter(q=>q.starter===true);
     const predictedPlayers=result.players.filter(q=>q.team===team);
     const starterIds=new Set(actualStarters.map(q=>String(q.id)));
     const predStarter=predictedPlayers.filter(q=>starterIds.has(String(q.id)));
     const row={game:g.id,season:g.season,team,actualStarters:actualStarters.length,coveredStarters:predStarter.length};
     if(actualStarters.length!==5||!predictedPlayers.length)throw Error('Unsupported starter cohort');
     for(const k of ['points','rebounds','assists']){
      const observed=actualPlayers.reduce((n,q)=>n+num(q.stats[fields[k]]),0),observedStarter=actualStarters.reduce((n,q)=>n+num(q.stats[fields[k]]),0);
      const predicted=predictedPlayers.reduce((n,q)=>n+q[k],0),predictedStarter=predStarter.reduce((n,q)=>n+q[k],0);
      if(![observed,observedStarter,predicted,predictedStarter].every(Number.isFinite)||!(observed>0&&predicted>0))throw Error('Unsupported event budget');
      if(k==='points'&&(observed!==(team===g.home?g.official_home_score:g.official_away_score)||Math.abs(predicted-(team===g.home?ch:ca))>1e-6))throw Error('Team point reconciliation failed');
      const actualShare=observedStarter/observed,predictedShare=predictedStarter/predicted;
      row[k+'_team_error']=predicted-observed;
      row[k+'_starter_error']=predictedStarter-observedStarter;
      row[k+'_volume']=actualShare*(predicted-observed);
      row[k+'_allocation']=predicted*(predictedShare-actualShare);
      row[k+'_share_error']=predictedShare-actualShare;
      if(Math.abs(row[k+'_starter_error']-row[k+'_volume']-row[k+'_allocation'])>1e-8)throw Error('Event allocation identity failed');
     }
     eventBudgetRows.push(row);
    }catch(e){eventBudgetFailures.push({game:g.id,team,reason:String(e.message||e)})}
   }
   candidateRows.push(...pairedRows);
   try{
    const rebModel=roleRateModel(candidate,prior,true);
    const rf=engine.draws(rebModel,draws,seed,{collectPlayerOutcomes:true});
    const rh=mean(rf.home),ra=mean(rf.away),rp=mean(rf.home.map((v,i)=>Number(v>rf.away[i])));
    if(![rh,ra,rp].every(Number.isFinite))throw Error('Nonfinite rebound-role forecast');
    const rm=new Map(rf.players.map(x=>[x.team+':'+x.id,x])),rr=[];
    for(const row of pairedRows){
     const actual=starters.find(x=>x.id===row.player),proj=actual&&rm.get(actual.team+':'+actual.id);
     if(!actual||!proj)throw Error('Missing paired rebound-role player');
     const record={...row};
     for(const [key,field] of Object.entries(fields)){
      if(!Number.isFinite(proj[key]))throw Error('Nonfinite rebound-role player forecast');
      record['reboundRole_'+key]=proj[key]-num(actual.stats[field]);
     }
     rr.push(record);
    }
    const probabilities=[];
    for(const row of rr){
     const actual=starters.find(p=>p.id===row.player);
     const control=result.playerOutcomes?.[row.player],challenger=rf.playerOutcomes?.[row.player];
     if(!actual||!control||!challenger)throw Error('Missing paired probability outcomes');
     for(const [key,lines] of Object.entries(thresholds)){
      if(control[key]?.length!==draws||challenger[key]?.length!==draws)throw Error('Invalid NBA outcome sample length');
      const observed=num(actual.stats[fields[key]]);
      if(observed===null)throw Error('Missing observed NBA outcome');
      for(const line of lines){
       const probability=a=>(a.reduce((s,v)=>s+Number(v>=line),0)+.5)/(draws+1);
       probabilities.push({game:g.id,season:g.season,player:row.player,market:key,line,outcome:Number(observed>=line),control:probability(control[key]),candidate:probability(challenger[key])});
      }
     }
    }
    probabilityRows.push(...probabilities);
    reboundRoleRows.push(...rr);
    if(testStrength)try{
     const anchored=strength.anchor(target,{games:prior},engine,rebModel,rf,tip-1);
     if(!anchored.model.strengthAnchor||!Number.isFinite(anchored.model.strengthAnchor.ratingMargin))throw Error('Missing strength anchor');
     const sf=engine.draws(anchored.model,draws,seed,{collectPlayerOutcomes:true,collectReboundAudit:true});
     const eventRows=scoringEvents(sf,g);
     const sh=mean(sf.home),sa=mean(sf.away),sp=mean(sf.home.map((v,i)=>Number(v>sf.away[i])));
     if(![sh,sa,sp].every(Number.isFinite))throw Error('Invalid anchored forecast');
     const sm=new Map(sf.players.map(p=>[p.team+':'+p.id,p]));
     const sr=[];
     for(const row of rr){
      const actual=starters.find(p=>p.id===row.player),proj=actual&&sm.get(actual.team+':'+actual.id);
      if(!actual||!proj)throw Error('Missing strength paired player');
      const rec={...row};
      for(const [key,field] of Object.entries(fields)){if(!Number.isFinite(proj[key]))throw Error('Invalid anchored player forecast');rec['strength_'+key]=proj[key]-num(actual.stats[field]);}
      for(const [key,lines] of Object.entries(thresholds)){
       const vals=sf.playerOutcomes?.[row.player]?.[key];if(vals?.length!==draws)throw Error('Missing anchored outcomes');
       rec['strength_'+key+'_brier']=mean(lines.map(line=>((vals.reduce((s,v)=>s+Number(v>=line),0)+.5)/(draws+1)-Number(num(actual.stats[fields[key]])>=line))**2));
      }
      sr.push(rec);
     }
     const specs=[['moneyline',[0],(h,a)=>h-a,am],['spread',[-12,-6,0,6,12],(h,a)=>h-a,am],['total',[200,215,230,245,260],(h,a)=>h+a,st],['homeTotal',[95,105,115,125,135],h=>h,g.official_home_score],['awayTotal',[95,105,115,125,135],(h,a)=>a,g.official_away_score]];
     const marketRows=[];
     for(const [market,lines,fn,actual] of specs)for(const line of lines){
      const cutoff=market==='moneyline'?0:line+.5;
      const prob=f=>(f.home.reduce((n,h,i)=>n+Number(fn(h,f.away[i])>cutoff),0)+.5)/(draws+1);
      marketRows.push({game:g.id,season:g.season,market,line,outcome:Number(actual>cutoff),original:prob(forecast),control:prob(rf),candidate:prob(sf)});
     }
     if(testPace)try{
      const trial={game:g.id,season:g.season},localRows=[],localMarkets=[];
      for(const [name,share] of (sampleMode==='pace-validation'?[['full',1]]:[['half',.5],['full',1]])){
       const adj=volumePaceModel(anchored.model,prior,sf,share);
       const pf=engine.draws(adj.model,draws,seed,{collectPlayerOutcomes:true,collectReboundAudit:true});
       const pe=scoringEvents(pf,g);
       const ph=mean(pf.home),pa=mean(pf.away);
       const pm=new Map(pf.players.map(x=>[x.team+':'+x.id,x]));
       trial[name]={margin:ph-pa-am,total:ph+pa-st,paceChange:adj.change,shotTarget:adj.target,baselineRegFGA:adj.regAttempts,fgaError:mean(pe.map(x=>x.fgaError)),scoreError:mean(pe.map(x=>x.scoreError))};
       for(const row of sr){
        const actual=starters.find(p=>p.id===row.player),proj=actual&&pm.get(actual.team+':'+actual.id);
        if(!proj)throw Error('Missing pace paired player');
        const rec={game:g.id,season:g.season,player:row.player,candidate:name};
        for(const [k,field] of Object.entries(fields)){rec['control_'+k]=row['strength_'+k];rec[k]=proj[k]-num(actual.stats[field]);}
        for(const [k,lines] of Object.entries(thresholds)){
         const vals=pf.playerOutcomes?.[row.player]?.[k];
         if(vals?.length!==draws)throw Error('Missing pace outcomes');
         rec['control_'+k+'_brier']=row['strength_'+k+'_brier'];
         rec[k+'_brier']=mean(lines.map(line=>((vals.reduce((s,v)=>s+Number(v>=line),0)+.5)/(draws+1)-Number(num(actual.stats[fields[k]])>=line))**2));
        }
        if(Object.values(rec).some(v=>typeof v==='number'&&!Number.isFinite(v)))throw Error('Invalid pace player comparison');
        localRows.push(rec);
       }
       for(const [market,lines,fn,actual] of specs)for(const line of lines){
        const cutoff=market==='moneyline'?0:line+.5;
        const prob=f=>(f.home.reduce((n,h,i)=>n+Number(fn(h,f.away[i])>cutoff),0)+.5)/(draws+1);
        localMarkets.push({game:g.id,season:g.season,market,line,outcome:Number(actual>cutoff),candidate:name,control:prob(sf),adjusted:prob(pf)});
       }
      }
      trial.controlMargin=sh-sa-am;trial.controlTotal=sh+sa-st;
      trial.controlFGAError=mean(eventRows.map(x=>x.fgaError));trial.controlScoreError=mean(eventRows.map(x=>x.scoreError));
      paceRows.push(...localRows);paceMarketRows.push(...localMarkets);paceGames.push(trial);
     }catch(e){paceFailures.push({game:g.id,reason:String(e.message||e)})}
     strengthMarketRows.push(...marketRows);
     strengthScoringEvents.push(...eventRows);
     strengthRows.push(...sr);
     strengthGames.push({id:g.id,season:g.season,margin:sh-sa-am,total:sh+sa-st,controlMargin:rh-ra-am,controlTotal:rh+ra-st,originalMargin:h-a-am,originalTotal:h+a-st,brier:(sp-Number(am>0))**2,controlBrier:(rp-Number(am>0))**2,originalBrier:(p-Number(am>0))**2});
    }catch(e){strengthFailures.push({game:g.id,reason:String(e.message||e)})}
    reboundRoleGames.push({id:g.id,season:g.season,margin:rh-ra-am,total:rh+ra-st,controlMargin:ch-ca-am,controlTotal:ch+ca-st,brier:(rp-Number(am>0))**2,controlBrier:(cp-Number(am>0))**2});
   }catch(e){reboundRoleFailures.push({game:g.id,reason:String(e.message||e)})}
   if(!['validation','strength-validation','pace-validation'].includes(sampleMode))try{
    const alloc=allocationModel(candidate,prior),af=engine.draws(alloc,draws,seed);
    const ah=mean(af.home),aa=mean(af.away),ap=mean(af.home.map((v,i)=>Number(v>af.away[i])));
    if(![ah,aa,ap].every(Number.isFinite))throw Error('Nonfinite allocation forecast');
    const mm=new Map(af.players.map(x=>[x.team+':'+x.id,x])),rr=[];
    for(const row of pairedRows){
     const q=starters.find(x=>x.id===row.player),proj=q&&mm.get(q.team+':'+q.id);
     if(!q||!proj)throw Error('Paired allocation player missing');
     const record={...row};
     for(const [key,field] of Object.entries(fields)){
      if(!Number.isFinite(proj[key]))throw Error('Nonfinite allocation player forecast');
      record['allocation_'+key]=proj[key]-num(q.stats[field]);
     }
     rr.push(record);
    }
    allocationRows.push(...rr);allocationGames.push({id:g.id,season:g.season,margin:ah-aa-am,total:ah+aa-st,controlMargin:ch-ca-am,controlTotal:ch+ca-st,brier:(ap-Number(am>0))**2,controlBrier:(cp-Number(am>0))**2});
   }catch(e){allocationFailures.push({game:g.id,reason:String(e.message||e)})}
   if(!['validation','strength-validation','pace-validation'].includes(sampleMode))try{
    const recency=inferredStarterModel(model,prior,true);
    const fc=engine.draws(recency,draws,seed);
    const hh=mean(fc.home),aa=mean(fc.away),pp=mean(fc.home.map((v,i)=>Number(v>fc.away[i])));
    if(![hh,aa,pp].every(Number.isFinite))throw Error('Nonfinite recency game forecast');
    const mm=new Map(fc.players.map(x=>[x.team+':'+x.id,x])),rr=[];
    for(const row of pairedRows){
     const q=starters.find(x=>x.id===row.player),proj=q&&mm.get(q.team+':'+q.id);
     if(!q||!proj)throw Error('Paired recency player missing');
     const record={...row};
     for(const [key,field] of Object.entries(fields)){
      if(!Number.isFinite(proj[key]))throw Error('Nonfinite recency player forecast');
      record['recency_'+key]=proj[key]-num(q.stats[field]);
     }
     rr.push(record);
    }
    recencyRows.push(...rr);
    recencyGames.push({id:g.id,season:g.season,margin:hh-aa-am,total:hh+aa-st,controlMargin:ch-ca-am,controlTotal:ch+ca-st,brier:(pp-Number(am>0))**2,controlBrier:(cp-Number(am>0))**2,starterRecall:starters.filter(q=>recency.teams[q.team]?.players.some(x=>x.id===q.id&&x.starting)).length,controlRecall:starters.filter(q=>candidate.teams[q.team]?.players.some(x=>x.id===q.id&&x.starting)).length,actualStarters:starters.length});
   }catch(e){recencyFailures.push({game:g.id,reason:String(e.message||e)})}
   candidateGames.push({id:g.id,season:g.season,margin:ch-ca-am,total:ch+ca-st,controlMargin:h-a-am,controlTotal:h+a-st,brier:(cp-Number(am>0))**2,controlBrier:(p-Number(am>0))**2,starterRecall:starters.filter(q=>candidate.teams[q.team]?.players.some(x=>x.id===q.id&&x.starting)).length,actualStarters:starters.length});
   if(!['validation','strength-validation','pace-validation'].includes(sampleMode))try{
    const role=roleRateModel(candidate,prior),rf=engine.draws(role,draws,seed);
    const rh=mean(rf.home),ra=mean(rf.away),rp=mean(rf.home.map((v,i)=>Number(v>rf.away[i])));
    if(![rh,ra,rp].every(Number.isFinite))throw Error('Nonfinite role-rate game forecast');
    const rm=new Map(rf.players.map(x=>[x.team+':'+x.id,x])),rr=[];
    for(const row of pairedRows){
     const actual=starters.find(x=>x.id===row.player),proj=actual&&rm.get(actual.team+':'+actual.id);
     if(!actual||!proj)throw Error('Paired role-rate player missing');
     const record={...row};
     for(const [key,field] of Object.entries(fields)){if(!Number.isFinite(proj[key]))throw Error('Nonfinite role-rate player forecast');record['role_'+key]=proj[key]-num(actual.stats[field]);}
     rr.push(record);
    }
    roleRows.push(...rr);roleGames.push({id:g.id,season:g.season,margin:rh-ra-am,total:rh+ra-st,controlMargin:ch-ca-am,controlTotal:ch+ca-st,brier:(rp-Number(am>0))**2,controlBrier:(cp-Number(am>0))**2});
   }catch(e){roleFailures.push({game:g.id,reason:String(e.message||e)})}
  }catch(e){candidateFailures.push({game:g.id,reason:String(e.message||e)})}
 }catch(e){failures.push({game:g.id,season:g.season,reason:String(e.message||e)})}
}
const stats=(xs,k)=>({n:xs.length,bias:mean(xs.map(x=>x[k])),mae:mean(xs.map(x=>Math.abs(x[k]))),rmse:xs.length?Math.sqrt(mean(xs.map(x=>x[k]**2))):null});
const summarize=xs=>Object.fromEntries(Object.keys(fields).map(k=>[k,{engine:stats(xs,k),prior5:stats(xs,'baseline_'+k)}]));
const candidateReport={games:candidateGames.length,playerPairs:candidateRows.length,starterRecall:candidateGames.reduce((n,g)=>n+g.starterRecall,0)/candidateGames.reduce((n,g)=>n+g.actualStarters,0),player:Object.fromEntries(Object.keys(fields).map(k=>[k,{control:stats(candidateRows,k),candidate:stats(candidateRows,'candidate_'+k)}])),game:{controlMargin:stats(candidateGames,'controlMargin'),margin:stats(candidateGames,'margin'),controlTotal:stats(candidateGames,'controlTotal'),total:stats(candidateGames,'total'),controlBrier:mean(candidateGames.map(g=>g.controlBrier)),brier:mean(candidateGames.map(g=>g.brier))},failures:candidateFailures,method:'Infer five starters solely from prior five team games, invoke existing starter-first allocation, no target lineup inputs'};
const roleReport={games:roleGames.length,playerPairs:roleRows.length,player:Object.fromEntries(Object.keys(fields).map(k=>[k,{starterFirst:stats(roleRows,'candidate_'+k),roleRates:stats(roleRows,'role_'+k)}])),game:{controlMargin:stats(roleGames,'controlMargin'),margin:stats(roleGames,'margin'),controlTotal:stats(roleGames,'controlTotal'),total:stats(roleGames,'total'),controlBrier:mean(roleGames.map(g=>g.controlBrier)),brier:mean(roleGames.map(g=>g.brier))},failures:roleFailures,method:'Blend prior same-role counting rates with existing per-minute rates, shrink by 200 minutes; no target game inputs'};
const rateSummary=xs=>Object.fromEntries(['points','rebounds','assists'].map(k=>[k,{total:stats(xs,k+'_total'),minutesComponent:stats(xs,k+'_minute'),actualMinutesRateComponent:stats(xs,k+'_rate')}]));
const decomposition={n:rateDiagnostics.length,excludedLowProjectedMinutes:candidateRows.length-rateDiagnostics.length,all:rateSummary(rateDiagnostics),predictedStarters:rateSummary(rateDiagnostics.filter(r=>r.projectedStarter)),unexpectedStarters:rateSummary(rateDiagnostics.filter(r=>!r.projectedStarter)),bySeason:Object.fromEntries([...new Set(rateDiagnostics.map(r=>r.season))].map(s=>[s,rateSummary(rateDiagnostics.filter(r=>r.season===s))])),method:'Post-simulation arithmetic decomposition using observed minutes strictly as a diagnostic; not a deployable forecast or a causal estimate. Excludes projected minutes below five to avoid unstable division.'};
const recencyReport={games:recencyGames.length,playerPairs:recencyRows.length,starterRecall:recencyGames.reduce((n,g)=>n+g.starterRecall,0)/recencyGames.reduce((n,g)=>n+g.actualStarters,0),controlRecall:recencyGames.reduce((n,g)=>n+g.controlRecall,0)/recencyGames.reduce((n,g)=>n+g.actualStarters,0),player:Object.fromEntries(Object.keys(fields).map(k=>[k,{starterFirst:stats(recencyRows,'candidate_'+k),recency:stats(recencyRows,'recency_'+k)}])),game:{controlMargin:stats(recencyGames,'controlMargin'),margin:stats(recencyGames,'margin'),controlTotal:stats(recencyGames,'controlTotal'),total:stats(recencyGames,'total'),controlBrier:mean(recencyGames.map(g=>g.controlBrier)),brier:mean(recencyGames.map(g=>g.brier))},failures:recencyFailures,method:'Fixed prior-five-team-game starter weights 16,8,4,2,1 versus 5,4,3,2,1; identical seeds and existing minute allocation; no target lineup data.'};
const eventBudgetReport={teamGames:eventBudgetRows.length,failures:eventBudgetFailures,metrics:Object.fromEntries(['points','rebounds','assists'].map(k=>[k,{teamError:stats(eventBudgetRows,k+'_team_error'),actualStarterCohortError:stats(eventBudgetRows,k+'_starter_error'),eventVolumeComponent:stats(eventBudgetRows,k+'_volume'),allocationComponent:stats(eventBudgetRows,k+'_allocation'),starterShareError:stats(eventBudgetRows,k+'_share_error')} ])),method:'Post-simulation attribution of actual starter cohort error to total modeled event volume and share allocated to those players. Uses actual starter membership only for grading. Rebounds are credited player rebounds, not team/dead-ball rebounds. Not causal.'};
const allocationReport={games:allocationGames.length,playerPairs:allocationRows.length,player:Object.fromEntries(Object.keys(fields).map(k=>[k,{starterFirst:stats(allocationRows,'candidate_'+k),allocation:stats(allocationRows,'allocation_'+k)}])),game:{controlMargin:stats(allocationGames,'controlMargin'),margin:stats(allocationGames,'margin'),controlTotal:stats(allocationGames,'controlTotal'),total:stats(allocationGames,'total'),controlBrier:mean(allocationGames.map(g=>g.controlBrier)),brier:mean(allocationGames.map(g=>g.brier))},failures:allocationFailures,method:'Shrink inferred starter group event shares halfway toward prior 12 team games; conserve projected minutes-weighted team event rate sums for FGA, FTA, OREB, DREB and AST; scale 3PA with FGA. Actual team realized output may change due to efficiencies and game context.'};
const reboundRoleReport={games:reboundRoleGames.length,playerPairs:reboundRoleRows.length,player:Object.fromEntries(Object.keys(fields).map(k=>[k,{starterFirst:stats(reboundRoleRows,'candidate_'+k),reboundRole:stats(reboundRoleRows,'reboundRole_'+k)}])),game:{controlMargin:stats(reboundRoleGames,'controlMargin'),margin:stats(reboundRoleGames,'margin'),controlTotal:stats(reboundRoleGames,'controlTotal'),total:stats(reboundRoleGames,'total'),controlBrier:mean(reboundRoleGames.map(g=>g.controlBrier)),brier:mean(reboundRoleGames.map(g=>g.brier))},failures:reboundRoleFailures,method:'Isolate prior same-role OREB/DREB rate adjustment; leave shooting, free throws, assists and turnovers unchanged; paired seeds and projected lineups.'};
const probabilityMetrics=(a,k)=>{
 const bins=Array.from({length:10},(_,i)=>({lo:i/10,n:0,p:0,y:0}));
 for(const r of a){const b=bins[Math.min(9,Math.floor(r[k]*10))];b.n++;b.p+=r[k];b.y+=r.outcome;}
 return {n:a.length,brier:mean(a.map(r=>(r[k]-r.outcome)**2)),logloss:mean(a.map(r=>-(r.outcome*Math.log(r[k])+(1-r.outcome)*Math.log(1-r[k])))),ece:a.length?bins.reduce((v,b)=>v+Math.abs(b.p-b.y),0)/a.length:null,calibration:bins.filter(b=>b.n).map(b=>({lo:b.lo,n:b.n,predicted:b.p/b.n,observed:b.y/b.n}))};
};
const probabilityCalibration={matched:probabilityRows.length,markets:Object.fromEntries(Object.keys(thresholds).map(k=>{const a=probabilityRows.filter(r=>r.market===k);return [k,{starterFirst:probabilityMetrics(a,'control'),reboundRole:probabilityMetrics(a,'candidate')}]})),method:'Fixed integer thresholds, at-least outcomes, half-count smoothing; matched historical starters, no sportsbook prices or independent holdout.'};
const strengthReport=testStrength?{games:strengthGames.length,playerPairs:strengthRows.length,player:Object.fromEntries(Object.keys(fields).map(k=>[k,{original:stats(strengthRows,k),reboundRole:stats(strengthRows,'reboundRole_'+k),strength:stats(strengthRows,'strength_'+k)}])),game:{originalMargin:stats(strengthGames,'originalMargin'),controlMargin:stats(strengthGames,'controlMargin'),margin:stats(strengthGames,'margin'),originalTotal:stats(strengthGames,'originalTotal'),controlTotal:stats(strengthGames,'controlTotal'),total:stats(strengthGames,'total'),originalBrier:mean(strengthGames.map(g=>g.originalBrier)),controlBrier:mean(strengthGames.map(g=>g.controlBrier)),brier:mean(strengthGames.map(g=>g.brier))},failures:strengthFailures,method:'Existing prior-only opponent strength anchor applied to frozen starter/rebound candidate through shot event probabilities, not posthoc score edits.'}:null;
const report={strength:strengthReport,probabilityCalibration,reboundRole:reboundRoleReport,allocation:allocationReport,sampleMode,selectedGameIds:selected.map(g=>g.id),eventBudgets:eventBudgetReport,recency:recencyReport,decomposition,roleRates:roleReport,candidate: candidateReport,requested:selected.length,successful:gameRows.length,draws,playerPairs:rows.length,coverage,failures,player:summarize(rows),bySeason:Object.fromEntries([...new Set(sorted.map(g=>g.season))].map(s=>[s,summarize(rows.filter(r=>r.season===s))])),game:{margin:stats(gameRows,'margin'),total:stats(gameRows,'total'),baselineMargin:stats(gameRows,'baselineMargin'),baselineTotal:stats(gameRows,'baselineTotal'),brier:mean(gameRows.map(r=>r.brier))},limitations:['Retrospective exploratory stratified sample; not holdout','Actual starter labels used only for grading, not selection; conditional paired player coverage reported','Historical availability unknown; four-hour completion proxy','No historical market lines; no price-based validation','1000 research draws','Simple prior-score comparator, not the production score baseline']};
fs.writeFileSync('research_lab/local/nba_player_archive_replay'+(sampleMode==='original'?'':'_'+sampleMode)+'.json',JSON.stringify({...report,rows,gameRows,candidateRows,candidateGames,roleRows,roleGames,rateDiagnostics,recencyRows,recencyGames,eventBudgetRows,allocationRows,allocationGames,reboundRoleRows,reboundRoleGames,probabilityRows,strengthRows,strengthGames,strengthMarketRows,strengthScoringEvents,paceRows,paceGames,paceMarketRows,paceFailures},null,2));
console.log(JSON.stringify({...report,coverage:undefined,failures:failures.slice(0,20)},null,2));
if(testPace&&(paceGames.length<.90*selected.length||paceMarketRows.length!==(sampleMode==='pace-validation'?21:42)*paceGames.length)){console.error(JSON.stringify({paceFailures:paceFailures.slice(0,20)}));process.exitCode=1;}
if(gameRows.length<.90*selected.length||rows.length<.65*10*selected.length||probabilityRows.length<.90*rows.length*15||reboundRoleGames.length<.90*selected.length||(['validation','strength-validation','pace-validation'].includes(sampleMode)&&selected.length!==294)||(testStrength&&(strengthGames.length<.90*selected.length||strengthMarketRows.length!==21*strengthGames.length)))process.exitCode=1;
