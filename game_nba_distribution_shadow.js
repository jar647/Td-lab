'use strict';
// Independent NBA score-simulation evidence only. No market inputs, prices,
// provider calls, or model promotion. A digest detects accidental changes,
// not a malicious writer with access to the ledger.
const crypto=require('node:crypto');
const VERSION='nba-frozen-score-distribution-v1',JOINT_VERSION='nba-frozen-score-distribution-v2',RUNS=100000;
const stamp=x=>Date.parse(x),finite=Number.isFinite;
const round=x=>Math.round(x*10)/10;
function eligible(r){
 return r?.sport==='NBA'&&['ui-strength','candidate-shadow'].includes(r.mode)&&
  r.draws===RUNS&&r.forecast?.basis==='simulated-score-v1'&&
  [r.group,r.engine_version,r.model_version,r.game_id,r.home_team,r.away_team].every(x=>typeof x==='string'&&x.length>0)&&r.home_team!==r.away_team&&
  finite(stamp(r.captured_at))&&stamp(r.captured_at)<stamp(r.starts_at);
}
function normalizeBins(obj,minimum){
 if(!obj||typeof obj!=='object'||Array.isArray(obj))throw Error('Missing histogram');
 const rows=Object.entries(obj).map(([k,n])=>{
  const value=Number(k);
  if(!Number.isSafeInteger(value)||String(value)!==k||value<minimum||!Number.isSafeInteger(n)||n<=0)throw Error('Malformed histogram');
  return [value,n];
 }).sort((a,b)=>a[0]-b[0]);
 if(rows.reduce((s,[,n])=>s+n,0)!==RUNS)throw Error('Histogram count mismatch');
 return rows;
}
function matches(r,margin,total){
 const p=r.forecast.probabilities||{};
 const homeWins=margin.reduce((s,[v,n])=>s+(v>0?n:0),0);
 const awayWins=margin.reduce((s,[v,n])=>s+(v<0?n:0),0);
 const sum=xs=>xs.reduce((s,[v,n])=>s+v*n,0);
 const m=sum(margin),t=sum(total);
 // The ledger exposes each displayed score rounded separately. Derive
 // margin/total exactly from those same displayed means, not from a pilot.
 const h=round((t+m)/(2*RUNS)),a=round((t-m)/(2*RUNS));
 return homeWins+awayWins===RUNS&&p.tie===0&&p.home===homeWins/RUNS&&p.away===awayWins/RUNS&&
  r.forecast.home===h&&r.forecast.away===a&&r.forecast.margin===round(h-a)&&r.forecast.total===round(h+a);
}
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const certificate=(r,margin,total,joint=null)=>({version:joint===null?VERSION:JOINT_VERSION,status:'RESEARCH_ONLY',group:r.group,
 engine_version:r.engine_version,model_version:r.model_version,game_id:r.game_id,mode:r.mode,
 home_team:r.home_team,away_team:r.away_team,captured_at:r.captured_at,starts_at:r.starts_at,
 draws:RUNS,margin,total,...(joint===null?{}:{joint})});
const digest=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');

function jointHistogram(rows){
 if(!Array.isArray(rows)||rows.length<1||rows.length>RUNS)throw Error('Invalid joint histogram');
 const seen=new Set(),canonical=[],m=Object.create(null),t=Object.create(null),h=Object.create(null),a=Object.create(null);
 let n=0;
 for(const row of rows){
  if(!Array.isArray(row)||row.length!==3)throw Error('Invalid joint bin');
  const [home,away,count]=row,key=home+','+away;
  if(!Number.isSafeInteger(home)||home<0||!Number.isSafeInteger(away)||away<0||home===away||
     !Number.isSafeInteger(home+away)||!Number.isSafeInteger(count)||count<=0||seen.has(key))throw Error('Invalid joint bin');
  seen.add(key);n+=count;if(n>RUNS)throw Error('Joint count mismatch');
  canonical.push([home,away,count]);
  for(const [bins,v] of [[m,home-away],[t,home+away],[h,home],[a,away]])bins[v]=(bins[v]||0)+count;
 }
 if(n!==RUNS)throw Error('Joint count mismatch');
 canonical.sort((x,y)=>x[0]-y[0]||x[1]-y[1]);
 return {joint:canonical,margin:normalizeBins(m,-Infinity),total:normalizeBins(t,0),home:normalizeBins(h,0),away:normalizeBins(a,0)};
}
function freeze(r,sim){
 if(!eligible(r)||sim?.runCount!==RUNS||sim.detailedGameCount!==RUNS||sim.audit?.passed!==true)return null;
 try{
  const margin=normalizeBins(sim.scoreBins.margin,-Infinity),total=normalizeBins(sim.scoreBins.total,0);
  // Preserve the joint cells that actually generated the marginals, rather
  // than reconstructing a fictitious correlation from two separate histograms.
  const rows=Object.entries(sim.scoreBins.joint).map(([key,count])=>{
   if(!/^(0|[1-9]\d*),(0|[1-9]\d*)$/.test(key))throw Error('Invalid joint bin');
   return [...key.split(',').map(Number),count];
  });
  const j=jointHistogram(rows);
  if(!same(margin,j.margin)||!same(total,j.total)||
     !same(j.home,normalizeBins(sim.scoreBins.homePoints,0))||
     !same(j.away,normalizeBins(sim.scoreBins.awayPoints,0))||!matches(r,margin,total))return null;
  const c=certificate(r,margin,total,j.joint);
  return {...c,digest:digest(c)};
 }catch{return null;}
}
function verified(r){
 if(!eligible(r)||!r.nba_score_distribution)return false;
 try{
  const c=r.nba_score_distribution;
  const margin=normalizeBins(Object.fromEntries(c.margin),-Infinity),total=normalizeBins(Object.fromEntries(c.total),0);
  if(![VERSION,JOINT_VERSION].includes(c.version))return false;
  // Old receipts stay byte-for-byte verifiable, but cannot prove correlation.
  const j=c.version===JOINT_VERSION?jointHistogram(c.joint):null;
  if(j&&(!same(j.margin,margin)||!same(j.total,total)))return false;
  const expected=certificate(r,margin,total,j?j.joint:null);
  return matches(r,margin,total)&&same(c,{...expected,digest:digest(expected)});
 }catch{return false;}
}
function countsAtLine(r,market,line){
 if(!verified(r))throw Error('No verified frozen distribution');
 // The line is supplied privately by the caller, with independently verified
 // event identity, quote freshness and settlement. This helper neither
 // obtains a line nor proves its provenance. No recommendation is returned.
 const c=r.nba_score_distribution;
 let bins,offset;
 if(market==='moneyline'&&line===null){bins=c.margin;offset=0;}
 else if(market==='spread'&&finite(line)&&Math.abs(line)<=60&&Number.isInteger(line*2)){
  bins=c.margin;offset=line; // HOME spread: add it to home minus away.
 }else if(market==='total'&&finite(line)&&line>=0&&Number.isInteger(line*2)){
  bins=c.total;offset=-line;
 }else throw Error('Invalid market line');
 const first={win:0,loss:0,push:0};
 for(const [v,n] of bins)first[v+offset>0?'win':v+offset<0?'loss':'push']+=n;
 const second={win:first.loss,loss:first.win,push:first.push};
 return {status:'RESEARCH_ONLY',draws:RUNS,first,second};
}

function jointGameCounts(r,legs){
 if(!verified(r))throw Error('No verified frozen joint distribution');
 if(!Array.isArray(legs)||legs.length<1||legs.length>3)throw Error('Invalid same-game legs');
 if(legs.length>1&&r.nba_score_distribution.version!==JOINT_VERSION)throw Error('No verified frozen joint distribution');
 const markets=new Set();
 const checks=Array.from(legs,q=>{
  if(q?.game_id!==r.game_id||markets.has(q.market))throw Error('Invalid or duplicate game market');
  markets.add(q.market);
  const l=q.line;
  if(q.market==='h2h'&&['home','away'].includes(q.side)&&l===null)
   return (h,a)=>q.side==='home'?h-a:a-h;
  // Spread line belongs to the selected side, not always the home team.
  if(q.market==='spreads'&&['home','away'].includes(q.side)&&finite(l)&&Math.abs(l)<=60&&Number.isInteger(l*2))
   return (h,a)=>(q.side==='home'?h-a:a-h)+l;
  if(q.market==='totals'&&['over','under'].includes(q.side)&&finite(l)&&l>=0&&l<=500&&Number.isInteger(l*2))
   return (h,a)=>q.side==='over'?h+a-l:l-h-a;
  throw Error('Invalid same-game market line');
 });
 const counts=new Map();
 if(r.nba_score_distribution.version===JOINT_VERSION){
  for(const [h,a,n] of r.nba_score_distribution.joint){
   const key=checks.map(fn=>{const v=fn(h,a);return v>0?'win':v<0?'loss':'push';}).join(',');
   counts.set(key,(counts.get(key)||0)+n);
  }
 }else{
  // Exactly one leg needs only its corresponding verified marginal. Legacy
  // receipts must never supply a multi-leg same-game joint estimate.
  const q=legs[0],market=q.market==='h2h'?'moneyline':q.market==='spreads'?'spread':'total';
  const second=['away','under'].includes(q.side);
  const line=q.market==='spreads'&&second?-q.line:q.line;
  const single=countsAtLine(r,market,line)[second?'second':'first'];
  for(const [outcome,n] of Object.entries(single))if(n>0)counts.set(outcome,n);
 }
 const rows=[...counts].sort(([x],[y])=>x.localeCompare(y)).map(([k,count])=>({outcomes:k.split(','),count}));
 const allWins=counts.get(Array(legs.length).fill('win').join(','))||0;
 if(rows.reduce((s,x)=>s+x.count,0)!==RUNS)throw Error('Joint outcome count mismatch');
 const p=allWins/RUNS,z=1.96;
 const lower=Math.max(0,(p+z*z/(2*RUNS)-z*Math.sqrt(p*(1-p)/RUNS+z*z/(4*RUNS*RUNS)))/(1+z*z/RUNS));
 return {status:'RESEARCH_ONLY',draws:RUNS,all_win_count:allWins,all_win_probability:p,monte_carlo_lower_bound:lower,
  outcome_counts:rows,settlement_verified:false,validated:false,promotion:false};
}
function report(rows){
 const first=new Map();
 for(const r of rows.filter(eligible)){
  const key=JSON.stringify([r.group,r.engine_version,r.model_version,r.mode,r.game_id]);
  const prior=first.get(key);
  if(!prior||stamp(r.captured_at)<stamp(prior.captured_at))first.set(key,r);
 }
 const games=[...first.values()],usable=games.filter(verified);
 return {version:VERSION,status:'RESEARCH_ONLY',eligible_games:games.length,frozen_distributions:usable.length,
  missing_or_invalid:games.length-usable.length,market_validation:'PRIVATE_EXACT_LINE_JOIN_REQUIRED',promotion:false};
}
module.exports={VERSION,JOINT_VERSION,freeze,verified,countsAtLine,jointGameCounts,report};
