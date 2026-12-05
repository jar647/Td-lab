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
function lineupBenchHistory(games,team,players,absent){
 const core=[...players].sort((a,b)=>b.baseline-a.baseline).slice(0,9);
 if(core.length<7||!core.some(p=>absent.has(p.name)))return [];
 return games.filter(g=>g.home===team||g.away===team)
  .sort((a,b)=>Date.parse(b.date)-Date.parse(a.date)).slice(0,12).map(game=>{
   const played=Object.fromEntries(game.players.filter(row=>row.team===team&&!row.didNotPlay&&minutes(row)>0)
    .map(row=>[String(row.id),minutes(row)]));
   const mismatches=core.filter(p=>Boolean(played[p.id])===absent.has(p.name)).length;
   return {played,similarity:Math.exp(-mismatches)};
  });
}
function benchOpportunityPrior(games,team){
 const totals={minutes:0,orb:0,drb:0,ast:0};
 const prior=games.filter(g=>g.home===team||g.away===team)
  .sort((a,b)=>Date.parse(b.date)-Date.parse(a.date)).slice(0,12);
 for(const game of prior)for(const row of game.players){
  if(row.team!==team||row.starter!==false||row.didNotPlay||!(minutes(row)>0))continue;
  const values=[row.stats.OREB,row.stats.DREB,row.stats.AST];
  if(values.some(x=>x==null||x===''||!Number.isFinite(Number(x))))continue;
  totals.minutes+=minutes(row);
  for(const [i,key] of ['orb','drb','ast'].entries())totals[key]+=Number(values[i]);
 }
 if(totals.minutes<240)return null;
 return Object.fromEntries(['orb','drb','ast'].map(key=>[key,totals[key]/totals.minutes]));
}
function starterAbsenceSignals(games,team,players,absentNames=null){
 const avg=xs=>xs.reduce((s,x)=>s+x,0)/xs.length;
 const minutes=row=>{const x=row?.stats?.MIN;if(x==null||x===''||x==='--')return 0;const parts=String(x).split(':').map(Number);return parts.length===2?parts[0]+parts[1]/60:Number(x);};
 const prior=games.filter(g=>g.home===team||g.away===team).sort((a,b)=>Date.parse(b.date)-Date.parse(a.date)).slice(0,20);
 const rows=prior.map(g=>new Map((g.players||[]).filter(p=>p.team===team).map(p=>[String(p.id),p])));
 const played=p=>p&&p.didNotPlay!==true&&minutes(p)>0;
 const missing=p=>p?.didNotPlay===true;
 const ids=new Set(rows.flatMap(r=>[...r.keys()]));
 const absent=[];
 for(const id of ids){
  const history=rows.flatMap(r=>played(r.get(id))?[r.get(id)]:[]);
  if(history.length<5||history.slice(0,5).filter(p=>p.starter===true&&minutes(p)>=20).length<4)continue;
  const name=history[0].name;
  const known=absentNames!==null?absentNames.has(name):rows.length>=2&&rows.slice(0,2).every(r=>missing(r.get(id)));
  if(known)absent.push({id,name,typical:avg(history.slice(0,5).map(minutes))});
 }
 const signals=[];
 for(const player of players){
  if(player.stableStarter||absent.some(a=>a.id===String(player.id)))continue;
  const candidates=[];
  for(const a of absent){
   const promoted=[],normal=[];
   for(let i=0;i<rows.length;i++){
    const r=rows[i],p=r.get(String(player.id)),starter=r.get(a.id);
    if(!played(p))continue;
    // Match the role transition, not merely a teammate being absent.
    if(missing(starter)&&p.starter===true)promoted.push(minutes(p)*48/(prior[i].duration||48));
    if(played(starter)&&starter.starter===true&&p.starter===false)normal.push(minutes(p)*48/(prior[i].duration||48));
   }
   if(promoted.length<2||normal.length<3)continue;
   const delta=avg(promoted)-avg(normal);
   if(delta<4)continue;
   const target=avg(promoted),base=Number(player.weight);
   if(!Number.isFinite(base)||base<=0||target<=base)continue;
   const boost=Math.min(8,(target-base)*promoted.length/(promoted.length+5));
   if(boost<.5)continue;
   candidates.push({playerId:String(player.id),absentId:a.id,promotedGames:promoted.length,normalGames:normal.length,target,boost,source:absentNames===null?'prior-DNP proxy':'pregame snapshot'});
  }
  candidates.sort((a,b)=>b.boost-a.boost||a.absentId.localeCompare(b.absentId));
  if(candidates.length)signals.push(candidates[0]);
 }
 // A single beneficiary per missing starter avoids stacking speculative boosts.
 signals.sort((a,b)=>b.boost-a.boost||a.playerId.localeCompare(b.playerId));
 const used=new Set();
 return signals.filter(s=>{if(used.has(s.absentId))return false;used.add(s.absentId);return true;});
}
function selfTestStarterAbsence(){
 const team='A',rows=[];
 const row=(id,starter,min,dnp=false)=>({id,name:id,team,starter,didNotPlay:dnp,stats:{MIN:min}});
 for(let i=0;i<8;i++)rows.push({home:team,away:'B',date:new Date(Date.UTC(2026,9,20-i)).toISOString(),duration:48,players:[row('S',true,i<2?0:34,i<2),row('B',i<2,i<2?32:14),row('C',false,10)]});
 const players=[{id:'S',weight:34,stableStarter:true},{id:'B',weight:15},{id:'C',weight:10}];
 const expect=(v,msg)=>{if(!v)throw Error(msg);};
 const yes=starterAbsenceSignals(rows,team,players,new Set(['S']));
 expect(yes.length===1&&yes[0].playerId==='B'&&yes[0].boost>0&&yes[0].boost<=8,'supported promotion');
 expect(starterAbsenceSignals(rows,team,players,new Set()).length===0,'no confirmed absence');
 expect(starterAbsenceSignals(rows,team,players,null).length===1,'explicit prior DNP proxy');
 const unknown=rows.map((g,i)=>i<2?{...g,players:g.players.filter(p=>p.id!=='S')}:g);
 expect(starterAbsenceSignals(unknown,team,players,null).length===0,'missing rows not DNP');
 expect(starterAbsenceSignals(unknown,team,players,new Set(['S'])).length===0,'no historical promotion evidence');
 expect(starterAbsenceSignals(rows,team,players.map(p=>p.id==='B'?{...p,weight:33}:p),new Set(['S'])).length===0,'already promoted workload not double counted');
 expect(starterAbsenceSignals(rows,team,players.map(p=>p.id==='B'?{...p,stableStarter:true}:p),new Set(['S'])).length===0,'established starter not boosted');
 return '7 starter-absence fixtures passed';
}
function evaluate(feed,{games=32,draws=1000,offset=0,seed=6472026,researchDistribution={},snapshots=[],includeObservations=false}={},api=engine){
 if(!Number.isInteger(games)||games<1||!Number.isInteger(offset)||offset<0)throw Error('Invalid game window');
 const cutoff=Date.parse(feed.generated_at);
 if(!Number.isFinite(cutoff))throw Error('Feed timestamp missing');
 const availability=new Map(snapshots.map(row=>[String(row.game_id),row]));
 const selected=api.records(feed,cutoff).filter(g=>!snapshots.length||availability.has(String(g.id))).slice(offset,offset+games);
 const observations=[],teamRows=[],failures=[],promotionAudit=[],attribution={rebounds:[],assists:[]};
 for(const game of selected){
  try{
   const {id,date,home,away,season_type}=game;
   const snapshot=availability.get(String(id));
   const tip=Date.parse(date),locked=Date.parse(snapshot?.locked_at);
   if(snapshot&&(Date.parse(snapshot.tipoff)!==tip||!Number.isFinite(locked)||locked>=tip||tip-locked>2*3600000))
    throw Error('Invalid pregame absence snapshot');
   const now=snapshot?locked:tip-1;
   // Final scores are labels. Allow four hours after tipoff before admitting a box score.
   const prior={...feed,games:feed.games.filter(row=>row.status==='STATUS_FINAL'&&Date.parse(row.date)+4*3600000<=now)};
   const recent=new Map();
   for(const previous of [...prior.games].sort((a,b)=>Date.parse(b.date)-Date.parse(a.date))){
    for(const row of previous.players||[]){
     const id=String(row.id), mins=minutes(row), values=[row.stats?.PTS,row.stats?.REB,row.stats?.AST];
     if(row.didNotPlay||!(mins>0)||values.some(value=>value==null||value===''||!Number.isFinite(Number(value))))continue;
     const appearances=recent.get(id)||[];
     if(appearances.length>=10)continue;
     appearances.push({minutes:mins,points:Number(values[0]),rebounds:Number(values[1]),assists:Number(values[2])});
     recent.set(id,appearances);
    }
   }
   const model=api.build({id,date,home,away,season_type,status:'STATUS_SCHEDULED'},prior,{injuries:[]},{},now,
    {historical:true,propRecentRates:true,rotationAbsenceSensitivity:false});
   const promotionById=new Map();
   if(snapshot||researchDistribution.starterAbsenceProxy||researchDistribution.measureStarterAbsenceProxy){
    const history=api.records(prior,now);
    for(const [name,team] of Object.entries(model.teams)){
     const absentNames=snapshot?new Set(snapshot.team_context?.[name]?.absences||[]):null;
     const signals=starterAbsenceSignals(history,name,team.players,absentNames);
     for(const signal of signals){
      promotionById.set(signal.playerId,signal);promotionAudit.push({game:String(id),team:name,...signal});
      if(researchDistribution.starterAbsence||researchDistribution.starterAbsenceProxy){
       const player=team.players.find(p=>String(p.id)===signal.playerId);
       player.weight+=signal.boost;
      }
     }
    }
   }
   if(snapshot)for(const [name,team] of Object.entries(model.teams)){
    const absent=new Set(snapshot.team_context?.[name]?.absences||[]);
    if(researchDistribution.lineupBenchShares)
     team.lineupBenchHistory=lineupBenchHistory(prior.games,name,team.players,absent);
    team.players=team.players.filter(player=>!absent.has(player.name));
    team.minutes=api.allocate(Object.fromEntries(team.players.map(player=>[player.id,player.weight])),240,api.playerLimits(team.players));
    if(!team.minutes)throw Error('Reported absences leave an unsupported rotation');
   }
   if(researchDistribution.recentRotationPrior)for(const [name,team] of Object.entries(model.teams)){
    const games=prior.games.filter(g=>g.home===name||g.away===name)
     .sort((a,b)=>Date.parse(b.date)-Date.parse(a.date)).slice(0,10);
    if(games.length<10)continue;
    const history=new Map();
    for(const game of games)for(const row of game.players||[]){
     if(row.team!==name||row.didNotPlay||!(minutes(row)>0))continue;
     const id=String(row.id), appearances=history.get(id)||[];
     appearances.push(minutes(row));
     history.set(id,appearances);
    }
    for(const player of team.players){
     const appearances=history.get(player.id);
     if(appearances?.length>=3){
      const expected=avg(appearances)*appearances.length/games.length;
      player.weight=.5*player.weight+.5*expected;
     }
    }
   }
   if(researchDistribution.marginalBenchRates)
    for(const [name,team] of Object.entries(model.teams))team.benchOpportunityPrior=benchOpportunityPrior(prior.games,name);
   if(researchDistribution.starterAbsence&&!snapshot)throw Error('Confirmed starter-absence replay requires timestamped pregame snapshots');
   if(researchDistribution.starterAbsenceProxy&&!snapshot)for(const team of Object.values(model.teams)){
    team.minutes=api.allocate(Object.fromEntries(team.players.map(p=>[p.id,p.weight])),240,api.playerLimits(team.players));
    if(!team.minutes)throw Error('Unsupported promotion rotation');
   }
   const result=api.draws(model,draws,seed,{playerWorkloadVariation:true,collectReboundAudit:true,researchDistribution});
   const projected=new Map(result.players.map(p=>[String(p.id),p]));
   const source=new Map(Object.values(model.teams).flatMap(t=>t.players).map(p=>[String(p.id),p]));
   // Actual bench rank is a postgame classification, never a model input.
   const coreBench=new Set();
   for(const team of [home,away]){
    const bench=game.players.filter(row=>row.team===team&&!row.starter&&!row.didNotPlay&&minutes(row)>0)
     .sort((a,b)=>minutes(b)-minutes(a)||String(a.id).localeCompare(String(b.id)));
    for(const row of bench.slice(0,4))coreBench.add(String(row.id));
   }
   for(const row of game.players||[]){
    const actualMinutes=minutes(row);
    if(row.didNotPlay||!(actualMinutes>0))continue;
    const id=String(row.id),p=projected.get(id),m=source.get(id);
    const actual={points:Number(row.stats.PTS),rebounds:Number(row.stats.REB),assists:Number(row.stats.AST)};
    if(Object.values(actual).some(x=>!Number.isFinite(x)||x<0))continue;
    const error={};if(p){for(const key of Object.keys(actual))error[key]=p[key]-actual[key];error.minutes=p.minutes-actualMinutes;}
    const history=recent.get(id)||[];
    const rolling10Error=p&&history.length===10?Object.fromEntries(Object.entries({...actual,minutes:actualMinutes})
     .map(([key,value])=>[key,avg(history.map(appearance=>appearance[key]))-value])):null;
    const rate=m?m.orb+m.drb:null;
    observations.push({game:game.id,id,team:row.team,starter:row.starter===true,actualMinutes,covered:!!p,error,rolling10Error,projectedMinutes:p?.minutes??null,
     promotionSignal:promotionById.has(id),rotationTier:row.starter===true?'starter':coreBench.has(id)?'coreBench':'fringe',
     oracleMinutesError:p&&p.minutes>0?Object.fromEntries(Object.entries(actual).map(([key,value])=>
      [key,p[key]/p.minutes*actualMinutes-value])):null,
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
    const actualPlayers=game.players.filter(p=>p.team===team&&!p.didNotPlay&&minutes(p)>0);
    const projectedPlayers=new Map(simulated.map(p=>[String(p.id),p]));
    const recordedPlayers=new Map(actualPlayers.map(p=>[String(p.id),p]));
    for(const [market,stat] of [['rebounds','REB'],['assists','AST']]){
     if(actualPlayers.some(p=>!Number.isFinite(Number(p.stats[stat]))))continue;
     const predictedTotal=simulated.reduce((sum,p)=>sum+p[market],0);
     const actualTotal=actualPlayers.reduce((sum,p)=>sum+Number(p.stats[stat]),0);
     if(predictedTotal<=0||actualTotal<=0)continue;
     for(const id of new Set([...projectedPlayers.keys(),...recordedPlayers.keys()])){
      const predicted=projectedPlayers.get(id)?.[market]??0;
      const observed=Number(recordedPlayers.get(id)?.stats[stat]??0);
      const fixedVolume=predicted/predictedTotal*actualTotal;
      attribution[market].push({volume:predicted-fixedVolume,share:fixedVolume-observed,total:predicted-observed});
     }
    }
    const participants=new Set(game.players.filter(p=>p.team===team&&!p.didNotPlay&&minutes(p)>0).map(p=>String(p.id)));
    teamRows.push({team,game:game.id,rebounds:simulated.reduce((s,p)=>s+p.rebounds,0)-(actual.orb+actual.drb),
     nonparticipantMinutes:simulated.reduce((s,p)=>s+(participants.has(String(p.id))?0:p.minutes),0),
     assists:simulated.reduce((s,p)=>s+p.assists,0)-actual.ast,
     misses:audit?audit.missFG-(actual.fga-actual.fgm):null,
     minuteBudgetError:simulated.reduce((s,p)=>s+p.minutes,0)-(240+25*result.overtimePeriods)});
   }
  }catch(e){failures.push({game:game.id,error:String(e.message||e)});}
 }
 const segment=rows=>{
  const covered=rows.filter(r=>r.covered);
  const fields=['minutes','points','rebounds','assists'];
  const paired=covered.filter(r=>r.rolling10Error);
  return {actualAppearances:rows.length,covered:covered.length,coverage:rows.length?covered.length/rows.length:null,
   errors:Object.fromEntries(fields.map(k=>[k,summary(covered.map(r=>r.error[k]))])),
   rolling10Comparison:Object.fromEntries(fields.map(k=>[k,{
    model:summary(paired.map(r=>r.error[k])),rolling10:summary(paired.map(r=>r.rolling10Error[k]))
   }])),
   simulatedReboundRate:summary(covered.map(r=>r.reboundRateError).filter(Number.isFinite)),
   inputReboundRate:summary(covered.map(r=>r.inputRateError).filter(Number.isFinite)),
   oracleMinutesRebounds:summary(covered.map(r=>r.oracleMinutesReboundError).filter(Number.isFinite)),
   directRateBaseline:summary(covered.map(r=>r.baselineRateForecastError).filter(Number.isFinite))};
 };
 return {status:'RESEARCH_ONLY',version:api.VERSION,sourceGeneratedAt:feed.generated_at,researchDistribution,requestedGames:games,gameIds:selected.map(g=>String(g.id)),draws,offset,failures,...(includeObservations?{observations}:{}),
  limitations:[snapshots.length?'Dated absence reports only. Historical rosters, starters and minute caps unavailable':'No archived injury or roster snapshots','Conditional on observed appearances; not an availability forecast','Oracle-minute metrics are postgame diagnostics only','No sportsbook inputs or line probability validation'],
  promotionAudit, promotedCohort:segment(observations.filter(r=>r.promotionSignal)),
  all:segment(observations),starters:segment(observations.filter(r=>r.starter)),bench:segment(observations.filter(r=>!r.starter)),highMinutes:segment(observations.filter(r=>r.actualMinutes>=20)),
  attribution:Object.fromEntries(Object.entries(attribution).map(([market,rows])=>[market,
   Object.fromEntries(['volume','share','total'].map(key=>[key,summary(rows.map(row=>row[key]))]))])),
  teams:{meanNonparticipantMinutes:avg(teamRows.map(r=>r.nonparticipantMinutes)),assists:summary(teamRows.map(r=>r.assists)),rebounds:summary(teamRows.map(r=>r.rebounds)),misses:summary(teamRows.map(r=>r.misses).filter(Number.isFinite)),maxMinuteBudgetError:teamRows.length?Math.max(...teamRows.map(r=>Math.abs(r.minuteBudgetError))):null}};
}
module.exports={evaluate,starterAbsenceSignals,selfTestStarterAbsence};
if(require.main===module){
 if(process.argv[2]==='--self-test-starter-absence'){console.log(selfTestStarterAbsence());return;}
 const file=process.argv[2]||path.join(__dirname,'../data/nba_games.json');
 const feed=JSON.parse(fs.readFileSync(file,'utf8'));
 const config={games:Number(process.argv[3]||32),draws:Number(process.argv[4]||1000),offset:Number(process.argv[5]||0)};
 const variants={baseline:{},starterAbsence:{starterAbsence:true},starterAbsenceProxy:{starterAbsenceProxy:true},starterAbsenceProxyControl:{measureStarterAbsenceProxy:true},recentRotationPrior:{recentRotationPrior:true},marginalBenchRates:{capRotationSpillover:true,lineupBenchShares:true,marginalBenchRates:true},isolatedBenchShares:{capRotationSpillover:true,lineupBenchShares:true},tieredRotation:{tieredRotation:true},cappedRotation:{tieredRotation:true,capRotationSpillover:true},lineupBenchShares:{tieredRotation:true,capRotationSpillover:true,lineupBenchShares:true},matchedRotation:{matchedRotation:true},noBlowout:{noBlowoutRotation:true},combined:{matchedRotation:true,noBlowoutRotation:true}};
 const mode=process.argv[6]||'baseline';
 if(process.argv[7])config.snapshots=JSON.parse(fs.readFileSync(process.argv[7],'utf8')).snapshots;
 if(mode==='starterAbsence'&&!config.snapshots?.length)throw Error('Timestamped pregame snapshots are required');
 if(mode==='compare'){
  const results=Object.fromEntries(Object.entries(variants).filter(([name])=>name!=='starterAbsence'||config.snapshots?.length).map(([name,researchDistribution])=>[name,evaluate(feed,{...config,researchDistribution})]));
  console.log(JSON.stringify(results,null,2));
  if(Object.values(results).some(r=>r.failures.length||r.teams.maxMinuteBudgetError===null||r.teams.maxMinuteBudgetError>1e-6))process.exitCode=1;
  return;
 }
 if(!Object.hasOwn(variants,mode))throw Error('Unknown rotation experiment');
 const result=evaluate(feed,{...config,researchDistribution:variants[mode]});
 console.log(JSON.stringify(result,null,2));
 if(result.failures.length||result.teams.maxMinuteBudgetError===null||result.teams.maxMinuteBudgetError>1e-6)process.exitCode=1;
}
