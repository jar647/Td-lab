'use strict';
// Exercise the actual Game Analyzer, not the research replay adapter.
// Historical test fixture reconstructs prior rosters and projected lineups;
// the pinned position metadata is used for integration only, not accuracy claims.
const fs=require('node:fs'),assert=require('node:assert/strict');
const engine=require('../nba_possession_engine'),challenger=require('./challenger_starter_average'),gameFirst=require('../nba_game_first'),propLines=require('../nba_prop_lines');
const source=JSON.parse(fs.readFileSync(process.argv[2])),metadata=JSON.parse(fs.readFileSync(process.argv[3])).players;
const records=engine.records(source,Date.parse(source.generated_at));
let fixture;
for(const target of records.slice(0,12)){
 const now=Date.parse(target.date)-30*60000,stamp=new Date(now).toISOString();
 const prior=source.games.filter(g=>g.status==='STATUS_FINAL'&&Date.parse(g.date)+4*3600000<=now);
 const game={id:target.id,date:target.date,home:target.home,away:target.away,status:'STATUS_SCHEDULED',season_type:2};
 const forecast=challenger.predictGame(game,prior);
 const recent=prior.slice().sort((a,b)=>Date.parse(b.date)-Date.parse(a.date)),latest=new Map();
 for(const g of recent)for(const p of g.players||[]){if(!latest.has(String(p.id)))latest.set(String(p.id),p);}
 const teams={},players={};
 for(const [id,p] of latest){(teams[p.team]??=[]).push(id);players[id]={name:p.name,team:p.team,position:metadata[id]?.position||p.position};}
 const lineupTeams={},starterIds=new Set();
 for(const team of [game.home,game.away]){
  const picks=forecast.filter(r=>r.team===team&&r.projected_role==='starter');
  lineupTeams[team]={status:'PROJECTED',starters:picks.map(r=>{starterIds.add(String(r.player_id));return {name:latest.get(String(r.player_id))?.name||''};})};
 }
 if(starterIds.size!==10||Object.values(lineupTeams).some(t=>t.starters.some(p=>!p.name)))continue;
 const feed={...source,generated_at:stamp,games:prior},rosters={generated_at:stamp,teams,players},injuries={generated_at:stamp,injuries:[]};
 const context={generated_at:stamp,sources:{lineups:{retrieved_at:stamp}},games:{[String(game.id)]:{tipoff:game.date,observed_at:stamp,teams:lineupTeams}}};
 try{
  const model=engine.build(game,feed,injuries,rosters,now,{context,propRecentRates:true,propLongRunRates:true,propRecentWorkloadWithAbsences:true});
  if(!Object.values(model.teams).every(t=>t.starterFirst))continue;
  fixture={game,feed,rosters,injuries,context,now,starterIds};break;
 }catch(e){console.log('Skipping unsupported fixture',game.id,e.message);}
}
assert(fixture,'No supported integration fixture');
const {game,feed,rosters,injuries,context,now,starterIds}=fixture;
// Optional deterministic browser fixture; never published or treated as live evidence.
if(process.env.NBA_BROWSER_FIXTURE)fs.writeFileSync(process.env.NBA_BROWSER_FIXTURE,JSON.stringify({game,feed:{...feed,games:[...feed.games,game]},rosters,injuries:{...injuries,status:'ok'},context,now}));
const result=gameFirst.analyze(game,feed,injuries,rosters,context,now,{count:100000,recommendationRowsOnly:true});
assert.equal(result.reason,null);
assert(result.rows.length>0,'No player market rows from Game Analyzer');
for(const r of result.rows){
 assert(starterIds.has(String(r.playerId)),'Bench player leaked into prop analyzer');
 assert.equal(r.samples.length,100000);assert.equal(r.distribution.sampleCount,100000);
 assert(r.samples.every(x=>Number.isFinite(x)&&x>=0));
 assert(Number.isFinite(r.forecast)&&Number.isFinite(r.minutes));
 assert(r.volumeEvidence.starterMinutesEvidence,'Missing starter-minute evidence');
 assert.equal(r.side,'over');
}
const board=gameFirst.build(result.rows,{competitivePrimary:true,minScore:80});
for(const r of board.qualifying){assert(r.score>=80);assert(starterIds.has(String(r.playerId)));assert(Number.isFinite(r.line));assert(Number.isFinite(r.probability));assert(r.line>=.5);assert(r.probability>=0&&r.probability<=1);}
const compact=r=>({name:r.name,market:r.market,forecast:r.forecast,minutes:r.minutes,score:r.score??r.matchupRating?.score??null,line:r.line??null,probability:r.probability??null,primaryLineKind:r.primaryLineKind??null,eligible:r.eligible,reviewReasons:r.reviewReasons});
const report={fixture:game,fixtureLimitations:'Reconstructed lineups/rosters, pinned position metadata; no real archived availability or sportsbook quotes. Integration only.',draws:100000,marketRows:result.rows.length,supportedRows:result.rows.filter(r=>r.eligible&&!r.reviewRequired).length,qualifying:board.qualifying.map(compact),bestSingle:board.bestSingle?compact(board.bestSingle):null,topThree:board.topThree.map(compact),diagnostics:result.rows.map(compact)};
console.log(JSON.stringify(report,null,2));fs.writeFileSync('starter_pipeline_report.json',JSON.stringify(report,null,2));
