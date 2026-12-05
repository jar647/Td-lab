'use strict';
// Actual pregame sources only. No reconstructed roster or timestamp.
const fs=require('node:fs'),assert=require('node:assert/strict');
const gameFirst=require('../nba_game_first'),contextAPI=require('../nba_game_context');
const read=name=>JSON.parse(fs.readFileSync('data/'+name+'.json'));
const feed=read('nba_games'),rosters=read('nba_rosters'),injuries=read('nba_injuries'),context=read('nba_game_context');
const now=Date.now(),draws=100000;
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
 const names=new Set([game.home,game.away].flatMap(t=>lineup.teams[t].starters.map(p=>norm(p.name))));
 const result=gameFirst.analyze(game,feed,injuries,rosters,context,now,{count:draws,recommendationRowsOnly:true});
 if(result.reason||!result.rows.length){entry.status='HOLD';entry.reason=result.reason||'No supported starter-market rows';continue;}
 for(const r of result.rows){
  assert(names.has(norm(r.name)),'Row not in sourced starting lineups: '+r.name);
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
 for(const r of board.qualifying){assert(r.score>=80);assert(names.has(norm(r.name)));}
 entry.status='SIMULATED';entry.marketRows=result.rows.length;
 entry.supportedRows=result.rows.filter(r=>r.eligible&&!r.reviewRequired).length;
 entry.qualifying=board.qualifying.length;
 entry.starters=[...new Map(result.rows.map(r=>[String(r.playerId),{name:r.name,minutes:r.minutes,planned:r.volumeEvidence.plannedMinutes,regulation:r.volumeEvidence.regulationMinutes,overtime:r.volumeEvidence.overtimeMinutes,historicalAverage:r.volumeEvidence.starterMinutesEvidence.observedReferenceMinutes,historicalRegulation:r.volumeEvidence.starterMinutesEvidence.referenceMinutes}])).values()];
 entry.topThree=board.topThree.map(r=>({name:r.name,market:r.market,forecast:r.forecast,line:r.line,score:r.score,probability:r.probability}));
}
report.status=!slate.length?'NO_UPCOMING_SLATE':report.games.some(g=>g.status==='SIMULATED')?'LIVE_INPUT_SMOKE_PASSED':'LIVE_INPUT_BLOCKED';
fs.writeFileSync('starter_live_input_report.json',JSON.stringify(report,null,2));
console.log(JSON.stringify(report,null,2));
if(report.status!=='LIVE_INPUT_SMOKE_PASSED')process.exitCode=1;
