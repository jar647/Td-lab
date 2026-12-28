/* Optional point-forecast centering: exact team means, unchanged seeded player
 * outcomes and draw order, consistent batch identity and invalid fallback. */
'use strict';
const assert=require('node:assert/strict');
const engine=require('./nfl_game_engine.js');
const centering=require('./nfl_score_centering.js');
function history(){return Array.from({length:5},(_,i)=>({gameId:'g'+i,week:i+1,passAttempts:35,passYards:250,passTDs:1,rushAttempts:0,rushYards:0,targets:0,receptions:0,recYards:0}));}
function player(team,id,pos,patch={}){const rows=history().map(row=>({...row,...patch}));
 return {player_id:id,player:id,team,opp:team==='A'?'B':'A',pos,playerAppearancesVerified:true,
  seasonGameStats:rows,last5GameStats:rows.slice(-5),availability:'ROSTER_ACTIVE',injuryReportStatus:'NOT_REPORTED',
  defenseOpponentRatio:{PASS:1,REC:1,RUSH:1}};}
const lineup=[player('A','A-qb','QB',{passAttempts:35,passYards:260}),player('A','A-wr','WR',{targets:9,receptions:6,recYards:85}),
 player('A','A-te','TE',{targets:4,receptions:3,recYards:35}),player('A','A-rb','RB',{rushAttempts:14,rushYards:60,targets:3,receptions:2,recYards:15}),
 player('B','B-qb','QB',{passAttempts:32,passYards:225}),player('B','B-wr','WR',{targets:8,receptions:5,recYards:70}),
 player('B','B-te','TE',{targets:5,receptions:3,recYards:40}),player('B','B-rb','RB',{rushAttempts:16,rushYards:70,targets:2,receptions:1,recYards:10})];
const legs=[{id:'A-wr',market:'recYards',line:70},{id:'B-wr',market:'recYards',line:70}];
const settings={collectPlayerOutcomes:[{id:'A-wr',market:'recYards'},{id:'B-wr',market:'recYards'}]};
const base=engine.simulate(lineup,2000,123,legs,settings);
const baseline={home:24.6,away:20.2};
const centered=centering.apply(base,baseline);
assert.equal(centered.modelVersion,centering.CENTERED_MODEL_VERSION);
assert.equal(centered.audit.pointForecastCentering,true);
assert.equal(centered.scoreBaseline.home,24.6);assert.equal(centered.scoreBaseline.away,20.2);
assert.deepEqual(centered.markets,base.markets,'centering must not change player-prop outcomes');
assert.deepEqual(centered.playerOutcomes.map(row=>row.values),base.playerOutcomes.map(row=>row.values),
 'centering must keep every player-prop draw at the same index');
assert(centered.playerOutcomes.every(row=>row.outcomeSetId===centered.outcomeSetId));
assert.equal(centered.finalScores.outcomeSetId,centered.outcomeSetId);
assert.notEqual(centered.outcomeSetId,base.outcomeSetId);
assert.equal(base.modelVersion,'game-first-volume-v8-calibrated-drive-score-model');
assert.equal(base.finalScores.home.length,2000);
assert(centered.finalScores.home.every(v=>Number.isInteger(v)&&v>=0));
assert(centered.finalScores.away.every(v=>Number.isInteger(v)&&v>=0));
const meanHome=centered.finalScores.home.reduce((a,b)=>a+b,0)/2000;
const meanAway=centered.finalScores.away.reduce((a,b)=>a+b,0)/2000;
assert(Math.abs(meanHome-24.6)<1e-9,meanHome+' != 24.6');
assert(Math.abs(meanAway-20.2)<1e-9,meanAway+' != 20.2');
assert(Math.abs(centered.teams.find(t=>t.team==='A').scenarioAvgPoints-24.6)<.11);
assert(Math.abs(centered.teams.find(t=>t.team==='B').scenarioAvgPoints-20.2)<.11);
assert.deepEqual(centered,centering.apply(base,baseline),'centered runs must be reproducible');
for(const bad of [{home:null,away:20},{home:-1,away:20},{home:20,away:20,margin:4,total:40},{}])
 assert.equal(centering.apply(base,bad),base,'invalid point baseline must keep the v8 simulation unchanged');
assert.equal(base.modelVersion,'game-first-volume-v8-calibrated-drive-score-model');
console.log('NFL point-forecast centering: exact team means, unchanged seeded prop outcomes, repeatability and invalid-baseline fallback PASS');
