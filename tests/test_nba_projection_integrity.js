'use strict';const assert=require('node:assert/strict'),fs=require('node:fs'),p=require('../nba_possession_engine'),research=require('../nba_game_first'),{audit}=require('../scripts/audit_nba_projections');
const read=n=>JSON.parse(fs.readFileSync('data/'+n+'.json')),feed=read('nba_games'),injuries=read('nba_injuries'),rosters=read('nba_rosters'),context=read('nba_game_context');
const now=Math.max(...[feed,injuries,rosters].map(d=>Date.parse(d.generated_at)))+1000;
const upcoming=feed.games.filter(g=>g.status==='STATUS_SCHEDULED'&&Date.parse(g.date)>now),withheld=[];
let game,model;
for(const candidate of upcoming){try{model=p.build(candidate,feed,injuries,rosters,now,{context});game=candidate;break}catch(error){withheld.push({game:candidate,reason:error.message})}}

// This ESPN box score aged out of the rolling published feed. Retain its actual placeholder row.
const ny=require('./fixtures/nba-knicks-401909095.json');assert(p.box(ny),'A fully documented zero-minute placeholder must not discard Towns valid game');
const incomplete=structuredClone(ny),placeholder=incomplete.find(p=>p.stats?.MIN==='--'&&!p.didNotPlay);assert(placeholder);delete placeholder.stats.MIN;assert.equal(p.box(incomplete),null,'Missing minutes remain unknown, even with zero production');
const invalid=structuredClone(ny),bad=invalid.find(p=>p.stats?.MIN==='--'&&!p.didNotPlay);bad.stats.AST='1';assert.equal(p.box(invalid),null,'A placeholder with any production must fail closed');

if(!game){
 const cases=withheld.length?withheld:[{game:feed.games.find(g=>Number.isFinite(Date.parse(g.date))),reason:'closed'}];
 for(const entry of cases){assert.throws(()=>p.build(entry.game,feed,injuries,rosters,now,{context}),error=>withheld.length?error.message===entry.reason:/closed/i.test(error.message));const analysis=research.analyze(entry.game,feed,injuries,rosters,context,now);assert.equal(typeof analysis.reason,'string');assert(analysis.reason.length);assert.deepEqual(analysis.rows,[]);assert.equal(research.build(analysis.rows).picks.length,0)}
 console.log('NBA live cache correctly withheld: '+cases[0].reason);
}else{
for(const t of Object.values(model.teams)){assert(t.liveRebound>0&&t.liveRebound<=1);assert(t.allowLiveRebound>0&&t.allowLiveRebound<=1)}
const a=research.analyze(game,feed,injuries,rosters,context,now);
// The real upcoming NBA slate changes hourly. When uncertain rotations cannot
// support six players, the correct behavior is NO invented player picks.
if(a.reason){
 assert.match(a.reason,/in\/out scenario lacks six supported rotation players|availability|Fresh|closed/i);
 assert.equal(a.rows.length,0,'Unsupported live availability cannot produce player research');
}else{
 // A valid team model may have no supported starter-first rotation yet,
 // especially on tomorrow's slate. Verify the actual player gate separately.
 const roleModel=p.build(game,feed,injuries,rosters,now,{context,propRecentRates:true,propLongRunRates:true,propRecentWorkloadWithAbsences:true});
 const supported=Object.values(roleModel.teams).flatMap(t=>t.players.filter(player=>player.starting===true&&t.starterFirst===true&&!player.pending&&player.sample>=3&&t.minutes[player.id]>=20));
 if(supported.length)assert(a.rows.length,'Successful current-game research with supported starters must contain opportunities');
 else{assert.deepEqual(a.rows,[],'No supported starter-first role must not create prop rows');assert.equal(research.build(a.rows).picks.length,0);console.log('NBA live team model has no supported starter-first player roles; zero props correctly withheld.');}
}
}
// Dead-ball accounting is independent of the latest live snapshot freshness.
// Use an actual historical fixture and the same four-hour completion buffer as
// the walk-forward audit, leaving all published timestamps unchanged.
const finals=feed.games.filter(g=>g.status==='STATUS_FINAL'&&g.season_type===2).sort((a,b)=>Date.parse(b.date)-Date.parse(a.date));
let final,historicalModel,rejectedHistoricalRosters=0;
for(const candidate of finals){
 const historicalNow=Date.parse(candidate.date)-1,historicalFeed={...feed,games:feed.games.filter(g=>g.status!=='STATUS_FINAL'||Date.parse(g.date)+4*3600000<=historicalNow)};
 const buildHistorical=()=>p.build({...candidate,status:'STATUS_SCHEDULED'},historicalFeed,{injuries:[]},{},historicalNow,{historical:true});
 try{historicalModel=buildHistorical();final=candidate;break}catch(error){
  // Historical rosters are unavailable. A recently traded player can appear
  // in both teams' earlier boxes; that ambiguous reconstruction stays closed.
  if(error.message!=='Player appears on both current rosters')throw error;
  assert.throws(buildHistorical,/^Error: Player appears on both current rosters$/,'Ambiguous historical rosters must remain rejected');
  rejectedHistoricalRosters++;
 }
}
assert(final&&historicalModel,'A supported historical fixture is required for dead-ball and cutoff checks');
console.log('NBA historical fixture '+final.id+'; ambiguous roster fixtures rejected: '+rejectedHistoricalRosters);
for(const t of Object.values(historicalModel.teams)){assert(t.liveRebound>0&&t.liveRebound<=1);assert(t.allowLiveRebound>0&&t.allowLiveRebound<=1)}
const noPlayerRebounds=structuredClone(historicalModel);for(const t of Object.values(noPlayerRebounds.teams)){t.liveRebound=0;t.allowLiveRebound=0}
assert(p.draws(noPlayerRebounds,1000,123,{availability:'in'}).players.every(p=>p.rebounds===0),'Dead-ball misses must never produce player rebounds');
// Check the workload gate independently with a fully eligible synthetic
// research row rather than tying the test to whichever players happen to be
// questionable on the next scheduled fixture.
const row={key:'fixture|p|rebounds',gameId:'fixture',playerId:'p',name:'Fixture Player',
 market:'rebounds',forecast:10,minutes:30,matchupBoost:.12,matchupGames:8,
 eligible:true,matchupRating:{score:85,factors:[]},samples:[4,8,9,10,11,12,13,14],reviewRequired:false};
assert(research.candidate(row),'Healthy research fixture must otherwise be eligible');
const held={...row,reviewRequired:true,reviewReasons:['Unsupported projected workload jump']};
assert.equal(research.candidate({...held,line:1,probability:.99}),null,'An unsupported workload must not be ranked regardless of simulated hit rate');
assert.equal(research.build([held]).picks.length,0);
const before=audit(feed,p,{gameIds:[final.id],includeRows:true}),mutated=structuredClone(feed),target=mutated.games.find(g=>g.id===final.id);for(const x of target.players){if(x.stats)x.stats.PTS='999'}
const after=audit(mutated,p,{gameIds:[final.id],includeRows:true});assert(before.observations.length>0);assert.deepEqual(before.observations.map(x=>[x.player,x.market,x.prediction,x.baseline]),after.observations.map(x=>[x.player,x.market,x.prediction,x.baseline]),'Target-game actuals must never enter the predictor or baseline');
console.log('NBA projection integrity: dead-ball accounting, unsupported workload gates and walk-forward cutoff PASS');
