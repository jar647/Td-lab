'use strict';
// Actual pregame sources only. No reconstructed roster or timestamp.
const fs=require('node:fs'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {baseline}=require('./audit_leakline_paired');
const gameFirst=require('../nba_game_first'),contextAPI=require('../nba_game_context'),possessions=require('../nba_possession_engine');
const read=name=>JSON.parse(fs.readFileSync('data/'+name+'.json'));
const feed=read('nba_games'),rosters=read('nba_rosters'),injuries=read('nba_injuries'),context=read('nba_game_context');
const now=Date.now(),draws=100000;
const sourceHashes=Object.fromEntries(['nba_games','nba_rosters','nba_injuries','nba_game_context'].map(name=>[name,crypto.createHash('sha256').update(fs.readFileSync('data/'+name+'.json')).digest('hex')]));
const locked={version:1,commit:process.env.GITHUB_SHA||null,runId:process.env.GITHUB_RUN_ID||null,sourceHashes,draws,seed:6472026,entries:[]};
const norm=s=>String(s||'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]/g,'');
const slate=feed.games.filter(g=>g.status==='STATUS_SCHEDULED'&&Date.parse(g.date)>now&&Date.parse(g.date)<=now+24*3600000).sort((a,b)=>Date.parse(a.date)-Date.parse(b.date));
const report={checkedAt:new Date(now).toISOString(),sourceTimes:{feed:feed.generated_at,rosters:rosters.generated_at,injuries:injuries.generated_at,lineups:context.sources?.lineups?.retrieved_at},draws,slate:slate.length,games:[],status:'NOT_VERIFIED'};
for(const game of slate.slice(0,3)){
 const entry={id:game.id,home:game.home,away:game.away,tip:game.date};
 report.games.push(entry);
 const lineup=contextAPI.lineup(context,game,now);
 if(!lineup||![game.home,game.away].every(t=>lineup.teams?.[t]?.starters?.length===5)){
  entry.status='HOLD';entry.reason='Fresh sourced starting five unavailable';continue;
 }
 entry.lineupStatus=Object.fromEntries([game.home,game.away].map(t=>[t,lineup.teams[t].status]));
 const expected=[game.home,game.away].flatMap(team=>lineup.teams[team].starters.map(p=>({team,name:p.name})));
 const starterKey=(team,name)=>team+'|'+norm(name);
 const names=new Set(expected.map(p=>starterKey(p.team,p.name)));
 assert.equal(names.size,10,'Expected ten unique team/name starter slots');
 let model;
 try{model=possessions.build(game,feed,injuries,rosters,now,{context,propRecentRates:true,propLongRunRates:true,propRecentWorkloadWithAbsences:true});}
 catch(e){entry.status='HOLD';entry.reason=e.message;entry.starterCoverage=expected.map(p=>({...p,status:'GAME_HOLD',reason:e.message}));continue;}

 const result=gameFirst.analyze(game,feed,injuries,rosters,context,now,{count:draws,recommendationRowsOnly:true});
 entry.starterCoverage=expected.map(p=>{
  const own=model.teams[p.team],matches=own.players.filter(x=>norm(x.name)===norm(p.name));
  assert(matches.length<=1,'Ambiguous expected starter: '+p.name);
  const player=matches[0],rows=result.rows.filter(r=>starterKey(r.team,r.name)===starterKey(p.team,p.name));
  const reasons=[];
  if(!player)reasons.push('Not present in modeled rotation; check roster, availability and supported historical sample');
  else{
   if(!own.starterFirst)reasons.push('Team starter-first rotation unavailable');
   if(player.starting!==true)reasons.push('Not assigned a starting role by engine');
   if(player.pending)reasons.push('Unresolved availability');
   if(player.sample<3)reasons.push('Fewer than three supported prior appearances');
   if(own.minutes[player.id]<20)reasons.push('Planned minutes below 20-minute prop eligibility floor');
  }
  if(result.reason)reasons.push(result.reason);
  return {...p,playerId:player?.id??null,plannedMinutes:player?own.minutes[player.id]:null,sample:player?.sample??null,availability:player?.status??null,marketRows:rows.length,status:rows.length?'REPRESENTED':reasons.length?'HELD':'UNEXPLAINED',reasons};
 });
 assert.equal(entry.starterCoverage.length,10);
 if(result.reason||!result.rows.length){entry.status='HOLD';entry.reason=result.reason||'No supported starter-market rows';continue;}
 assert(entry.starterCoverage.every(p=>p.status!=='UNEXPLAINED'),'Expected starter disappeared without a recorded exclusion: '+JSON.stringify(entry.starterCoverage.filter(p=>p.status==='UNEXPLAINED')));
 for(const r of result.rows){
  assert(names.has(starterKey(r.team,r.name)),'Row not in sourced starting lineups: '+r.name);
  assert.equal(r.side,'over');
  assert.equal(r.samples.length,draws);
  assert.equal(r.distribution.sampleCount,draws);
  assert(r.samples.every(x=>Number.isFinite(x)&&x>=0));
  assert(Number.isFinite(r.minutes)&&Number.isFinite(r.forecast));
  assert(r.volumeEvidence?.starterMinutesEvidence);
  const v=r.volumeEvidence;
  assert(Number.isFinite(v.regulationMinutes)&&Number.isFinite(v.overtimeMinutes));
  assert(v.overtimeMinutes>=-1e-8);
  assert(Math.abs(r.minutes-v.regulationMinutes-v.overtimeMinutes)<1e-7,'Full-game minutes must reconcile to regulation and overtime');
  assert(Math.abs(v.regulationMinutes-v.plannedMinutes)<3,'Regulation simulation deviates from planned workload');
 }
 const board=gameFirst.build(result.rows,{competitivePrimary:true,minScore:80});
 for(const r of board.qualifying){assert(r.score>=80);assert(names.has(starterKey(r.team,r.name)));}
 const lockedAt=new Date().toISOString();
 assert(Date.parse(lockedAt)<Date.parse(game.date),'Forecast computation ended after tipoff');
 const past=feed.games.filter(g=>g.status==='STATUS_FINAL'&&Date.parse(g.date)+4*3600000<=now);
 const rolling=baseline(past,[game.home,game.away]);
 const core=result.rows.filter(r=>['points','rebounds','assists'].includes(r.market));
 const selected=new Map(board.qualifying.map(r=>[r.key,r]));
 locked.entries.push({gameId:String(game.id),home:game.home,away:game.away,tipoff:game.date,lockedAt,sourceTimes:report.sourceTimes,lineups:lineup.teams,starterCoverage:entry.starterCoverage,model:result.model,rows:core.map(r=>{
  const b=rolling.get(String(r.playerId)),p=selected.get(r.key);
  return {playerId:String(r.playerId),name:r.name,team:r.team,market:r.market,forecast:r.forecast,minutes:r.minutes,last10:b?.team===r.team?b[r.market]:null,last10Minutes:b?.team===r.team?b.minutes:null,score:r.matchupRating?.score??null,eligible:r.eligible&&!r.reviewRequired,line:p?.line??null,probability:p?.probability??null,reviewReasons:r.reviewReasons};
 })});
 entry.status='SIMULATED';entry.marketRows=result.rows.length;
 entry.supportedRows=result.rows.filter(r=>r.eligible&&!r.reviewRequired).length;
 entry.reviewReasons=Object.fromEntries([...new Set(result.rows.flatMap(r=>r.reviewReasons||[]))].map(reason=>[reason,result.rows.filter(r=>(r.reviewReasons||[]).includes(reason)).length]));
 entry.qualifying=board.qualifying.length;
 entry.starters=[...new Map(result.rows.map(r=>[String(r.playerId),{name:r.name,minutes:r.minutes,planned:r.volumeEvidence.plannedMinutes,regulation:r.volumeEvidence.regulationMinutes,overtime:r.volumeEvidence.overtimeMinutes,historicalAverage:r.volumeEvidence.starterMinutesEvidence.observedReferenceMinutes,historicalRegulation:r.volumeEvidence.starterMinutesEvidence.referenceMinutes}])).values()];
 entry.topThree=board.topThree.map(r=>({name:r.name,market:r.market,forecast:r.forecast,line:r.line,score:r.score,probability:r.probability}));
}
report.status=!slate.length?'NO_UPCOMING_SLATE':report.games.some(g=>g.status==='SIMULATED')?'LIVE_INPUT_SMOKE_PASSED':'LIVE_INPUT_BLOCKED';
fs.writeFileSync('starter_live_input_report.json',JSON.stringify(report,null,2));
fs.writeFileSync('starter_locked_forecasts.json',JSON.stringify(locked,null,2));
console.log(JSON.stringify(report,null,2));
if(report.status!=='LIVE_INPUT_SMOKE_PASSED')process.exitCode=1;
