'use strict';
// Paired forecast errors by market, cohort and baseline basis. No line, scores,
// model fitting or production promotion. Resample games, not correlated players.
const assert=require('node:assert/strict'),fs=require('node:fs');
const {forecastHash}=require('./nba_market_capture.cjs');
const fmt=x=>Math.round(x*10000)/10000;
function interval(games){
 // Descriptive 95% cluster bootstrap; omit when too few independent games.
 if(games.length<10)return null;
 let seed=84319;const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
 const draws=Array.from({length:2000},()=>{let sum=0,n=0;for(let i=0;i<games.length;i++){const g=games[Math.floor(random()*games.length)];sum+=g.diff;n+=g.n;}return sum/n;}).sort((a,b)=>a-b);
 return [fmt(draws[49]),fmt(draws[1949])];
}
function summarize(captures){
 const cohorts=new Map(),seen=new Set();
 for(const c of captures){
  assert.equal(c.forecastHash,forecastHash(c),'Forecast hash changed during grading');
  const label=c.label||'unknown',id=label+'|'+c.gameId;
  assert(!seen.has(id),'Duplicate cohort fixture: '+id);seen.add(id);
  if(!cohorts.has(label))cohorts.set(label,{label,prospective:c.prospective===true,fixtures:0,finalFixtures:0,heldFixtures:0,gradeTimeHolds:0,minorSourceDelays:0,rows:0,gradedRows:0,markets:new Map()});
  const cohort=cohorts.get(label);assert.equal(cohort.prospective,c.prospective===true,'Mixed cohort timing');
  cohort.fixtures++;if(c.finalAvailable)cohort.finalFixtures++;if(!c.rows.length)cohort.heldFixtures++;if(c.gradeStatus==='HOLD_CHANGED_FINAL_EVENT_TIME')cohort.gradeTimeHolds++;if(c.gradeStatus==='GRADED_MINOR_SOURCE_DELAY')cohort.minorSourceDelays++;
  for(const r of c.rows){
   const basis=r.baselineBasis||'unknown',key=r.market+'|'+basis;
   if(!cohort.markets.has(key))cohort.markets.set(key,{market:r.market,basis,forecasts:0,n:0,neutralError:0,shadowError:0,oldError:0,oldN:0,neutralBias:0,shadowBias:0,shadowWins:0,ties:0,games:new Map()});
   const m=cohort.markets.get(key);m.forecasts++;cohort.rows++;
   if(!r.actual)continue;
   assert(c.finalAvailable&&Number.isFinite(r.actual.count)&&r.actual.minutes>0,'Unverified actual result');
   const a=r.actual.count,ne=r.neutral-a,se=r.mechanismShadow-a,d=Math.abs(se)-Math.abs(ne);
   m.n++;cohort.gradedRows++;m.neutralError+=Math.abs(ne);m.shadowError+=Math.abs(se);m.neutralBias+=ne;m.shadowBias+=se;
   if(Number.isFinite(r.oldPositional)){m.oldError+=Math.abs(r.oldPositional-a);m.oldN++;}
   if(d < -1e-9)m.shadowWins++;else if(Math.abs(d)<=1e-9)m.ties++;
   const g=m.games.get(c.gameId)||{diff:0,n:0};g.diff+=d;g.n++;m.games.set(c.gameId,g);
  }
 }
 return [...cohorts.values()].map(c=>({...c,markets:[...c.markets.values()].map(m=>{
  const n=m.n,games=[...m.games.values()];return {market:m.market,basis:m.basis,forecasts:m.forecasts,graded:n,gradedGames:games.length,neutralMAE:n?fmt(m.neutralError/n):null,shadowMAE:n?fmt(m.shadowError/n):null,oldPositionalMAE:m.oldN?fmt(m.oldError/m.oldN):null,oldPositionalN:m.oldN,maeDelta:n?fmt((m.shadowError-m.neutralError)/n):null,neutralBias:n?fmt(m.neutralBias/n):null,shadowBias:n?fmt(m.shadowBias/n):null,shadowCloser:m.shadowWins,ties:m.ties,clusterInterval95:interval(games)};
 })}));
}
if(require.main===module){const files=process.argv.slice(2);assert(files.length,'Pass graded JSONL artifacts');
 const captures=files.flatMap(f=>fs.readFileSync(f,'utf8').split(/\r?\n/).filter(l=>l.startsWith('MARKET_MECHANISM_GRADED ')).map(l=>JSON.parse(l.slice('MARKET_MECHANISM_GRADED '.length))));assert(captures.length,'No graded forecast records');
 console.log(JSON.stringify(summarize(captures),null,2));}
module.exports={summarize,interval};
