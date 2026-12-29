'use strict';
const assert=require('node:assert/strict'),engine=require('../nba_matchup_discovery'),boxes=require('../nba_possession_engine'),lines=require('../nba_prop_lines');
const now=Date.parse('2026-11-18T18:00:00Z'),positions=['PG','SG','SF','PF','C'],teams=['A','B','C','D','E','F'];
const roster={generated_at:new Date(now).toISOString(),teams:{},players:{}},injuries={generated_at:new Date(now).toISOString(),status:'ok',injuries:[]};
function player(team,pos,index,bench=false){const id=team+pos+(bench?'bench':'');return{id,name:id,team,position:pos,starter:!bench,stats:{MIN:'40',PTS:'20',FG:'10-20','3PT':'0-0',FT:'0-0',OREB:'2',DREB:String(team==='A'&&pos==='C'&&!bench?20+index%2:6),REB:String(team==='A'&&pos==='C'&&!bench?22+index%2:8),AST:String(team==='A'&&pos==='PG'?10:3),TO:'2'}}}
function players(team,index){return[...positions.map(p=>player(team,p,index)),player(team,'C',index,true)]}
for(const team of teams){const rows=players(team,0);roster.teams[team]=rows.map(p=>p.id);for(const p of rows)roster.players[p.id]={name:p.name,team,position:p.position};}
const historical=[];for(let n=0;n<12;n++)for(let i=0;i<3;i++)historical.push({id:'prior-'+n+'-'+i,date:new Date(now-(13-n)*86400000).toISOString(),season_type:2,status:'STATUS_FINAL',home:teams[i*2],away:teams[i*2+1],players:[...players(teams[i*2],n),...players(teams[i*2+1],n)]});
const feed={generated_at:new Date(now).toISOString(),games:historical},game={id:'target',home:'A',away:'B',status:'STATUS_SCHEDULED',date:new Date(now+6*3600000).toISOString()};
// Explicit synthetic projected lineups exercise the starter-only policy.
const lineupContext={generated_at:new Date(now).toISOString(),sources:{lineups:{retrieved_at:new Date(now).toISOString()}},games:{[game.id]:{tipoff:game.date,observed_at:new Date(now).toISOString(),teams:Object.fromEntries([game.home,game.away].map(team=>[team,{status:'PROJECTED',starters:positions.map(pos=>({name:roster.players[team+pos].name}))}]))}}};
const analyze=(g,f,r,i,n)=>engine.analyze(g,f,r,i,n,{context:lineupContext});
const records=boxes.records(feed,now),evidence=engine.defensiveEvidence(records,roster.players);
assert.equal(records.length,36);assert(records.every(r=>r.poss===120),'Existing FG/FT pair parser supplies real possession estimates without FGA/FTA fields');
assert(historical.every(g=>g.players.every(p=>!Object.hasOwn(p.stats,'FGA')&&!Object.hasOwn(p.stats,'FTA'))));
const researched=analyze(game,feed,roster,injuries,now),candidate=researched.candidates.find(r=>r.playerId==='AC'&&r.market==='rebounds');
assert(candidate,'Supported opportunity and strong normalized defense should retain an 85+ candidate');assert.equal(candidate.paceEstimate,120);
assert.equal(researched.roleEvidence.players[candidate.playerId],candidate.roleEvidence,'Game-first consumers retain the same role evidence even when another market is held');
assert(candidate.weakness.normalizedAllowed>candidate.weakness.normalizedLeagueAverage);assert(candidate.weakness.shrunkNormalizedAllowed<candidate.weakness.scheduleAdjustedAllowed);
assert.equal(engine.defensiveEvidence(records,roster.players).defense.get('B').length,12,'Defense samples include the full season, not ten games');
assert.equal(candidate.weakness.games,12);assert.equal(candidate.weakness.defenseRank.games,12);assert.equal(candidate.weakness.defenseRank.total,6);
assert.equal(candidate.weakness.shrinkage,12/20);assert.equal(candidate.weakness.priorGames,8);assert.equal(candidate.weakness.allowanceBasis,'per_100_possessions_per_48_position_minutes');
// Restored matchup-first ranking uses four bounded factors; no trend or role score bonuses.
const rating=candidate.matchupRating;
assert.equal(rating.method,'matchup_first_over_v3');
assert.equal(rating.factors.reduce((sum,f)=>sum+f.max,0),100);
assert.deepEqual(rating.factors.map(f=>f.max),[35,30,20,15]);
assert(rating.factors.every(f=>f.points>=0&&f.points<=f.max));
assert.equal(rating.trendAdjustment,0);assert.equal(rating.roleAdjustment,0);
assert(Math.abs(rating.factors[0].points-35*Math.min(1,candidate.weakness.standardizedAdvantage/1.5))<1e-9);
assert(Math.abs(rating.factors[1].points-30*Math.min(1,candidate.projectedProduction/candidate.peerProduction/1.25))<1e-9);
assert(Math.abs(rating.factors[2].points-20*(.6*Math.min(1,candidate.opportunityRelativeToPeers/1.25)+.4*Math.min(1,candidate.projectedMinutes/32)))<1e-9);
assert(candidate.weakness.allowed>candidate.weakness.leagueAverage);
assert.equal(candidate.researchScore,Math.round(Math.max(0,Math.min(100,rating.factors.reduce((sum,f)=>sum+f.points,0)+rating.trendAdjustment+rating.roleAdjustment))));assert(candidate.researchScore>=85&&candidate.researchScore<=100);
assert.equal(candidate.linePolicy,lines.POLICY);assert.equal(candidate.recommendedOverLine,candidate.baseline-.5);assert.deepEqual(candidate.selectedLineEvidence,lines.select({market:'rebounds',samples:candidate.roleEvidence.selectionSamples.rebounds,sampleKind:'role_adjusted_history'}));
assert.equal(candidate.last5.hits,candidate.history.slice(0,5).filter(x=>x>=candidate.baseline).length,'Recorded hit display must not substitute constructed line-selection samples');
assert.deepEqual(analyze(game,{...feed,odds:-5000,impliedProbability:.99},roster,injuries,now).candidates,researched.candidates);

// Hold the basketball rates constant while changing overtime/positional exposure.
function normalizedGame(id,date,scale=1,twoCenters=false){
 const rotation=(team)=>[...positions,'C'].map((pos,i)=>({id:team+pos+i,name:team+pos+i,team,position:pos,stats:{MIN:String(40*scale),PTS:String(40*scale),REB:String(10*scale),AST:String(5*scale),'3PT':`${2*scale}-${4*scale}`}}));
 const ps=rotation('X');
 if(twoCenters)ps.find(p=>p.position==='PF').position='C';
 const qs=rotation('Y');
 return{id,date,home:'X',away:'Y',players:[...ps,...qs],poss:100,duration:48*scale};
}
const regular=normalizedGame('reg','2026-10-10T00:00:00Z'),overtime=normalizedGame('ot','2026-10-11T00:00:00Z',2),doublePosition=normalizedGame('double','2026-10-12T00:00:00Z',1,true);
const exposed=engine.defensiveEvidence([regular,overtime,doublePosition]).samples.filter(r=>r.attacking==='X');
const byId=Object.fromEntries(exposed.map(r=>[r.game,r]));
assert.equal(byId.ot.values.C.points,byId.reg.values.C.points*2);assert.equal(byId.ot.normalized.C.points,byId.reg.normalized.C.points,'Overtime must not inflate the rate');
assert.equal(byId.double.positionMinutes.C,120);assert.equal(byId.double.values.C.points,120);assert.equal(byId.double.normalized.C.points,byId.reg.normalized.C.points,'More minutes assigned to a listed position must not manufacture weakness');
const faster={...regular,id:'fast',poss:125},fast=engine.defensiveEvidence([faster]).samples.find(r=>r.attacking==='X');assert(Math.abs(fast.normalized.C.points-byId.reg.normalized.C.points*.8)<1e-10,'The same allowed production over more possessions is a lower allowance rate');

// A game's own/future outcomes cannot affect its earlier opponent-strength baseline.
const supported=evidence.samples.find(r=>r.opponentStrength.C.rebounds.available);assert(supported);
const current=records.find(r=>String(r.id)===supported.game),changed=structuredClone(records),modified=changed.find(r=>r.id===current.id);
for(const p of modified.players)if(p.team===supported.attacking){p.stats.REB='999';p.stats.OREB='2';p.stats.DREB='997'}
const after=engine.defensiveEvidence(changed,roster.players).samples.find(r=>r.game===supported.game&&r.attacking===supported.attacking);
assert.deepEqual(after.opponentStrength.C.rebounds,supported.opponentStrength.C.rebounds,'Current-game production must not enter its own prior strength estimate');
const overlapping=normalizedGame('still-in-progress-at-cutoff',new Date(Date.parse(supported.date)-3600000).toISOString());
for(const p of overlapping.players)p.stats.REB='999';
const withOverlap=engine.defensiveEvidence([...records,overlapping],roster.players).samples.find(r=>r.game===supported.game&&r.attacking===supported.attacking);
assert.deepEqual(withOverlap.opponentStrength.C.rebounds,supported.opponentStrength.C.rebounds,'Earlier tipoff is not completed evidence: overlapping games must stay outside the prior-strength baseline');
const earliest=evidence.samples.at(-1).opponentStrength.C.rebounds;assert.equal(earliest.available,false);assert.equal(earliest.adjustment,0);assert.equal(earliest.opponentRate,null);
const future=structuredClone(historical[0]);future.id='not-yet-played';future.date=new Date(now+86400000).toISOString();future.players.forEach(p=>{p.stats.REB='999';p.stats.DREB='997'});
assert.deepEqual(analyze(game,{...feed,games:[...historical,future]},roster,injuries,now),researched);

const held=analyze(game,feed,roster,{...injuries,injuries:[{player_id:'AC',status:'OUT'}]},now);
assert.equal(held.ready,false);assert.equal(held.candidates.length,0);assert(held.reason);assert(held.weaknesses.length,'Unsupported rotation remains visible research, never fabricated picks');
const stale=analyze(game,{...feed,generated_at:'2000-01-01T00:00:00Z'},roster,injuries,now);assert.equal(stale.ready,false);assert.equal(stale.candidates.length,0);
assert(researched.candidates.every(row=>row.side==='over'&&engine.qualifies(row)));
console.log('NBA normalized selection: FG/FT pace, overtime/positional-minute exposure, prior-only schedule strength, shrinkage, shared role/line policy, freshness and 85+ OVER gates PASS');

// A mid-season transfer preserves stable-ID production but must not make
// former-team appearances count toward a current rotation or minimum.
{
 const moved=structuredClone(feed);
 for(const g of moved.games.slice(0,12))for(const p of g.players||[]){
  if(p.id==='AC')p.id='CC';
  else if(p.id==='CC')p.id='AC';
 }
 const result=engine.analyze(game,moved,roster,injuries,now,{context:lineupContext,includeResearchCandidates:true,mainOnly:true});
 const row=result.researchCandidates.find(r=>r.playerId==='AC'&&r.market==='rebounds'&&r.side==='over');
 assert(row,'A transferred player with a supported current role remains researchable');
 const games=moved.games.flatMap(g=>g.players.filter(p=>p.id==='AC').map(p=>({team:p.team,reb:Number(p.stats.REB)})));
 const current=games.filter(p=>p.team==='A');
 assert.equal(games.length,12);assert.equal(current.length,8);
 assert.equal(row.seasonGamesPlayed,12);assert.equal(row.currentTeamGamesPlayed,8);
 assert.equal(row.history.length,12);
 assert.equal(row.playerAverage,games.reduce((n,p)=>n+p.reb,0)/games.length);
 assert(row.roleEvidence.historyGames<=current.length,'Only current-team evidence may establish current role');
 assert.equal(row.seasonHistoryScope,'all_teams_verified_appearances');
}
console.log('NBA traded-player all-team season history with current-team role gate PASS');
{
 const long=structuredClone(feed);
 for(const g of long.games.slice(0,12))for(const p of g.players||[]){
  if(p.id==='AC')p.id='CC';else if(p.id==='CC')p.id='AC';
 }
 // Add three completed earlier weeks, same season. Former-team rates
 // intentionally differ, so a 12-game or team-only average fails.
 for(const g of structuredClone(long.games.slice(0,9))){
  g.id='extra-'+g.id;g.date=new Date(Date.parse(g.date)-21*86400000).toISOString();long.games.push(g);
 }
 for(const g of long.games)for(const p of g.players||[])if(p.id==='AC')p.stats.AST=p.team==='A'?'2':'10';
 const model=boxes.build(game,long,injuries,roster,now,{context:lineupContext,propRecentRates:true,propLongRunRates:true});
 const p=model.teams.A.players.find(p=>p.id==='AC');assert(p);
 assert.equal(p.longRunRateGames,15);
 assert.equal(p.longRunRateScope,'all_teams_verified_season');
 assert.equal(p.sample,8,'former team cannot inflate current rotation sample');
 const actual=long.games.flatMap(g=>g.players.filter(p=>p.id==='AC'));
 assert(Math.abs(p.ast-actual.reduce((n,p)=>n+Number(p.stats.AST),0)/actual.reduce((n,p)=>n+Number(p.stats.MIN),0))<1e-9);
}
console.log('NBA prop simulation rates span the full season, including former teams, without inflating current-team role history PASS');
