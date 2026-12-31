'use strict';
// Independent NBA score-simulation evidence only. No market inputs, prices,
// provider calls, or model promotion. A digest detects accidental changes,
// not a malicious writer with access to the ledger.
const crypto=require('node:crypto');
const VERSION='nba-frozen-score-distribution-v1',RUNS=100000;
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
const certificate=(r,margin,total)=>({version:VERSION,status:'RESEARCH_ONLY',group:r.group,
 engine_version:r.engine_version,model_version:r.model_version,game_id:r.game_id,mode:r.mode,
 home_team:r.home_team,away_team:r.away_team,captured_at:r.captured_at,starts_at:r.starts_at,
 draws:RUNS,margin,total});
const digest=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
function freeze(r,sim){
 if(!eligible(r)||sim?.runCount!==RUNS||sim.detailedGameCount!==RUNS||sim.audit?.passed!==true)return null;
 try{
  const margin=normalizeBins(sim.scoreBins.margin,-Infinity),total=normalizeBins(sim.scoreBins.total,0);
  const m=Object.create(null),t=Object.create(null),h=Object.create(null),a=Object.create(null);
  let n=0;
  // Independently reconcile the marginal counts with the same joint draws.
  for(const [key,count] of Object.entries(sim.scoreBins.joint)){
   if(!/^(0|[1-9]\d*),(0|[1-9]\d*)$/.test(key)||!Number.isSafeInteger(count)||count<=0)throw Error('Invalid joint bin');
   const [home,away]=key.split(',').map(Number);
   if(!Number.isSafeInteger(home+away)||home===away)throw Error('Invalid final score');
   n+=count;
   for(const [bins,v] of [[m,home-away],[t,home+away],[h,home],[a,away]])bins[v]=(bins[v]||0)+count;
  }
  if(n!==RUNS||!same(margin,normalizeBins(m,-Infinity))||!same(total,normalizeBins(t,0))||
     !same(normalizeBins(h,0),normalizeBins(sim.scoreBins.homePoints,0))||
     !same(normalizeBins(a,0),normalizeBins(sim.scoreBins.awayPoints,0))||!matches(r,margin,total))return null;
  const c=certificate(r,margin,total);
  return {...c,digest:digest(c)};
 }catch{return null;}
}
function verified(r){
 if(!eligible(r)||!r.nba_score_distribution)return false;
 try{
  const c=r.nba_score_distribution;
  const margin=normalizeBins(Object.fromEntries(c.margin),-Infinity),total=normalizeBins(Object.fromEntries(c.total),0);
  const expected=certificate(r,margin,total);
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
module.exports={VERSION,freeze,verified,countsAtLine,report};
