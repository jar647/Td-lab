'use strict';
// Chronological, unpriced projection research. Final box scores are labels only.
// Historical injury/roster snapshots are unavailable, so this is a conditional
// replay, not a claim of live betting calibration.
const fs=require('node:fs');
const path=require('node:path');
const engine=require('../nba_possession_engine');
const avg=a=>a.length?a.reduce((s,x)=>s+x,0)/a.length:null;
const minutes=row=>{
 const raw=row?.stats?.MIN;
 if(raw==null||raw==='--'||raw==='')return null;
 if(String(raw).includes(':')){const [m,s]=String(raw).split(':').map(Number);return m+s/60;}
 const n=Number(raw);return Number.isFinite(n)?n:null;
};
const summary=rows=>({n:rows.length,bias:avg(rows),mae:avg(rows.map(Math.abs)),rmse:rows.length?Math.sqrt(avg(rows.map(x=>x*x))):null});
function evaluate(feed,{games=32,draws=1000,offset=0,seed=6472026,researchDistribution={}}={},api=engine){
 if(!Number.isInteger(games)||games<1||!Number.isInteger(offset)||offset<0)throw Error('Invalid game window');
 const cutoff=Date.parse(feed.generated_at);
 if(!Number.isFinite(cutoff))throw Error('Feed timestamp missing');
 const selected=api.records(feed,cutoff).slice(offset,offset+games);
 const observations=[],teamRows=[],failures=[];
 for(const game of selected){
  try{
   const model=api.build(game,feed,{injuries:[]},{},Date.parse(game.date)-1,{historical:true,propRecentRates:true,rotationAbsenceSensitivity:false});
   const result=api.draws(model,draws,seed,{playerWorkloadVariation:true,collectReboundAudit:true,researchDistribution});
   const projected=new Map(result.players.map(p=>[String(p.id),p]));
   const source=new Map(Object.values(model.teams).flatMap(t=>t.players).map(p=>[String(p.id),p]));
   for(const row of game.players||[]){
    const actualMinutes=minutes(row);
    if(row.didNotPlay||!(actualMinutes>0))continue;
    const id=String(row.id),p=projected.get(id),m=source.get(id);
    const actual={points:Number(row.stats.PTS),rebounds:Number(row.stats.REB),assists:Number(row.stats.AST)};
    if(Object.values(actual).some(x=>!Number.isFinite(x)||x<0))continue;
    const error={};if(p){for(const key of Object.keys(actual))error[key]=p[key]-actual[key];error.minutes=p.minutes-actualMinutes;}
    const rate=m?m.orb+m.drb:null;
    observations.push({game:game.id,id,team:row.team,starter:row.starter===true,actualMinutes,covered:!!p,error,
     // Oracle-minute diagnostic ONLY. Never used in a forecast or eligibility.
     reboundRateError:p&&p.minutes>0?p.rebounds/p.minutes-actual.rebounds/actualMinutes:null,
     inputRateError:Number.isFinite(rate)?rate-actual.rebounds/actualMinutes:null,
     oracleMinutesReboundError:p&&p.minutes>0?p.rebounds/p.minutes*actualMinutes-actual.rebounds:null,
     baselineRateForecastError:Number.isFinite(rate)&&p?rate*p.minutes-actual.rebounds:null});
   }
   for(const team of [game.home,game.away]){
    const actual=game.home===team?game.h:game.a;
    const simulated=result.players.filter(p=>p.team===team);
    const audit=result.reboundAudit?.[team];
    teamRows.push({team,game:game.id,rebounds:simulated.reduce((s,p)=>s+p.rebounds,0)-(actual.orb+actual.drb),
     misses:audit?audit.missFG-(actual.fga-actual.fgm):null,
     minuteBudgetError:simulated.reduce((s,p)=>s+p.minutes,0)-(240+25*result.overtimePeriods)});
   }
  }catch(e){failures.push({game:game.id,error:String(e.message||e)});}
 }
 const segment=rows=>{
  const covered=rows.filter(r=>r.covered);
  const fields=['minutes','points','rebounds','assists'];
  return {actualAppearances:rows.length,covered:covered.length,coverage:rows.length?covered.length/rows.length:null,
   errors:Object.fromEntries(fields.map(k=>[k,summary(covered.map(r=>r.error[k]))])),
   simulatedReboundRate:summary(covered.map(r=>r.reboundRateError).filter(Number.isFinite)),
   inputReboundRate:summary(covered.map(r=>r.inputRateError).filter(Number.isFinite)),
   oracleMinutesRebounds:summary(covered.map(r=>r.oracleMinutesReboundError).filter(Number.isFinite)),
   directRateBaseline:summary(covered.map(r=>r.baselineRateForecastError).filter(Number.isFinite))};
 };
 return {status:'RESEARCH_ONLY',version:api.VERSION,sourceGeneratedAt:feed.generated_at,researchDistribution,requestedGames:games,gameIds:selected.map(g=>String(g.id)),draws,offset,failures,
  limitations:['No archived injury or roster snapshots','Conditional on observed appearances; not an availability forecast','Oracle-minute metrics are postgame diagnostics only','No sportsbook inputs or line probability validation'],
  all:segment(observations),starters:segment(observations.filter(r=>r.starter)),bench:segment(observations.filter(r=>!r.starter)),highMinutes:segment(observations.filter(r=>r.actualMinutes>=20)),
  teams:{rebounds:summary(teamRows.map(r=>r.rebounds)),misses:summary(teamRows.map(r=>r.misses).filter(Number.isFinite)),maxMinuteBudgetError:teamRows.length?Math.max(...teamRows.map(r=>Math.abs(r.minuteBudgetError))):null}};
}
module.exports={evaluate};
if(require.main===module){
 const file=process.argv[2]||path.join(__dirname,'../data/nba_games.json');
 const feed=JSON.parse(fs.readFileSync(file,'utf8'));
 const config={games:Number(process.argv[3]||32),draws:Number(process.argv[4]||1000),offset:Number(process.argv[5]||0)};
 const variants={baseline:{},matchedRotation:{matchedRotation:true},noBlowout:{noBlowoutRotation:true},combined:{matchedRotation:true,noBlowoutRotation:true}};
 const mode=process.argv[6]||'baseline';
 if(mode==='compare'){
  const results=Object.fromEntries(Object.entries(variants).map(([name,researchDistribution])=>[name,evaluate(feed,{...config,researchDistribution})]));
  console.log(JSON.stringify(results,null,2));
  if(Object.values(results).some(r=>r.failures.length||r.teams.maxMinuteBudgetError===null||r.teams.maxMinuteBudgetError>1e-6))process.exitCode=1;
  return;
 }
 if(!Object.hasOwn(variants,mode))throw Error('Unknown rotation experiment');
 const result=evaluate(feed,{...config,researchDistribution:variants[mode]});
 console.log(JSON.stringify(result,null,2));
 if(result.failures.length||result.teams.maxMinuteBudgetError===null||result.teams.maxMinuteBudgetError>1e-6)process.exitCode=1;
}
