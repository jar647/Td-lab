/* Passing-TD simulation: shared game draws, same-game joint counts and missing-input blocks. */
'use strict';
const assert=require('node:assert/strict');
const engine=require('./nfl_game_engine.js');
const optimizer=require('./nfl_parlay_optimizer.js');
const now=Date.parse('2026-11-19T16:00:00Z');

function history(count,patch={}){
 return Array.from({length:count},(_,i)=>({gameId:'g'+i,week:i+1,
  passAttempts:35,passYards:250,rushAttempts:0,rushYards:0,targets:0,receptions:0,recYards:0,passTDs:1,...patch}));
}
function skill(team,opp,id,pos,patch={},tds=[2,1,2,1,2]){
 const rows=history(5,patch).map((r,i)=>({...r,passTDs:pos==='QB'?tds[i]:r.passTDs}));
 return {player_id:id,player:id,team,opp,pos,playerAppearancesVerified:true,seasonGameStats:rows,last5GameStats:rows.slice(-5),
  availability:'ROSTER_ACTIVE',injuryReportStatus:'NOT_REPORTED',defenseOpponentRatio:{PASS:1,REC:1,RUSH:1}};
}
const lineup=[
 skill('A','B','A-qb','QB',{passAttempts:35,passYards:260},[2,1,2,1,2]),
 skill('A','B','A-wr','WR',{targets:9,receptions:6,recYards:85}),
 skill('A','B','A-te','TE',{targets:4,receptions:3,recYards:35}),
 skill('A','B','A-rb','RB',{rushAttempts:14,rushYards:60,targets:3,receptions:2,recYards:15}),
 skill('B','A','B-qb','QB',{passAttempts:32,passYards:225},[1,1,2,0,1]),
 skill('B','A','B-wr','WR',{targets:8,receptions:5,recYards:70}),
 skill('B','A','B-te','TE',{targets:5,receptions:3,recYards:40}),
 skill('B','A','B-rb','RB',{rushAttempts:16,rushYards:70,targets:2,receptions:1,recYards:10})
];

// Passing-TD outcomes come from the same simulated game draw and are reproducible.
const legs=[{id:'A-qb',market:'passTDs',line:1.5},{id:'A-wr',market:'receptions',line:5.5}];
const run=engine.simulate(lineup,4000,123,legs,{
 collectSettlements:true,
 collectPlayerOutcomes:[{id:'A-qb',market:'passTDs'},{id:'A-wr',market:'receptions'}],
 parlayLegs:[{id:'A-qb',market:'passTDs',line:1.5,side:'over'},{id:'A-wr',market:'receptions',line:5.5,side:'over'}]
});
assert.equal(run.modelVersion,'game-first-volume-v8-calibrated-drive-score-model');
assert.equal(run.audit.passingTouchdownOutcomes,true);
assert.deepEqual(run,engine.simulate(lineup,4000,123,legs,{
 collectSettlements:true,
 collectPlayerOutcomes:[{id:'A-qb',market:'passTDs'},{id:'A-wr',market:'receptions'}],
 parlayLegs:[{id:'A-qb',market:'passTDs',line:1.5,side:'over'},{id:'A-wr',market:'receptions',line:5.5,side:'over'}]
}),'seeded passing-TD draws must be reproducible');
const qbLines=run.markets.filter(m=>m.id==='A-qb'&&m.market==='passTDs').sort((a,b)=>a.line-b.line);
assert.deepEqual(qbLines.map(m=>m.line),[1,2,3]);
assert(qbLines[0].scenarioRate>=qbLines[1].scenarioRate&&qbLines[1].scenarioRate>=qbLines[2].scenarioRate,'higher passing-TD thresholds cannot be easier');
assert(qbLines[0].modeledMean>0,'passing-TD modeled mean must be shown');
assert(run.teams.find(t=>t.team==='A').scenarioAvgPassTds>0);
const qbValues=run.playerOutcomes.find(r=>r.id==='A-qb'&&r.market==='passTDs').values;
const wrValues=run.playerOutcomes.find(r=>r.id==='A-wr'&&r.market==='receptions').values;
assert(qbValues.every(Number.isSafeInteger)&&wrValues.every(Number.isSafeInteger));
let shared=0;for(let i=0;i<qbValues.length;i++)if(qbValues[i]>1.5&&wrValues[i]>5.5)shared++;
const sharedRate=shared/run.count;
assert(Math.abs(run.parlay.allWinRate-sharedRate)<1e-12,'same-game passing-TD leg must be counted from shared draws');
const independent=(qbValues.filter(v=>v>1.5).length/run.count)*(wrValues.filter(v=>v>5.5).length/run.count);
assert(Math.abs(sharedRate-independent)>1e-5,'same-game passing-TD joint must not equal the independent product');
assert(Math.abs(run.joint.scenarioRate-sharedRate)<1e-12);
assert(run.settlements.some(row=>row.id==='A-qb'&&row.market==='passTDs'&&row.count===run.count));

// Missing passing-TD history blocks the leg instead of guessing.
const missing=lineup.map(p=>p.player_id==='A-qb'?{...p,seasonGameStats:p.seasonGameStats.map(r=>({...r,passTDs:null})),last5GameStats:p.last5GameStats.map(r=>({...r,passTDs:null}))}:p);
const missingRun=engine.simulate(missing,1000,7);
assert(missingRun.unavailableMarkets.some(row=>row.id==='A-qb'&&row.market==='passTDs'&&/missing verified passing-touchdown history or pass attempts/.test(row.reason)));
assert.throws(()=>engine.simulate(missing,1000,7,[{id:'A-qb',market:'passTDs',line:1.5}]),/missing verified passing-touchdown history or pass attempts/);
const missingAttempts=lineup.map(p=>p.player_id==='A-qb'?{...p,seasonGameStats:p.seasonGameStats.map(r=>({...r,passAttempts:0})),last5GameStats:p.last5GameStats.map(r=>({...r,passAttempts:0}))}:p);
assert.throws(()=>engine.simulate(missingAttempts,1000,7),/no verified quarterback or historical team passing volume/,'missing pass attempts cannot produce a passing-TD model');

// Shared optimizer counts the passing-TD leg against the same game outcome bits.
function candidate(id,market,line,pos='WR',patch={}){
 const rows=pos==='QB'?history(5,{passAttempts:35,passTDs:2}):history(5,{targets:9,receptions:6,recYards:85});
 return {key:'AB|'+id+'|'+market,market,side:'at_least',line,scenarioRate:.6,researchScore:85,score:90,
  d:{key:market,label:market},projection:pos==='QB'?2:undefined,
  fixture:{game_id:'AB',home:'A',away:'B',kickoff_at:new Date(now+6*3600000).toISOString()},
  p:{player_id:id,player:id,team:'A',opp:'B',pos,games:5,seasonGamesPlayed:5,availability:'ROSTER_ACTIVE',injuryReportStatus:'ACTIVE',playerAppearancesVerified:true,
   last5GamesPlayed:5,last5GameStats:rows.slice(-5),seasonGameStats:rows,...patch}};
}
const passCandidate={...candidate('qb','passTDs',1.5,'QB'),category:'PTD'};
const wrCandidate=candidate('wr','recYards',45.5);
const passValues=Array.from({length:1000},(_,i)=>i<700?2:0);
const recValues=Array.from({length:1000},(_,i)=>i>=300&&i<900?55:20);
const sim=new Map([['AB',{count:1000,seed:1,modelVersion:'fixture',outcomeSetId:'pass-game',
 playerOutcomes:[{id:'qb',market:'passTDs',values:passValues,outcomeSetId:'pass-game'},
  {id:'wr',market:'recYards',values:recValues,outcomeSetId:'pass-game'}]}]]);
const offers=[{id:'o1',candidateKey:passCandidate.key,line:1.5,odds:'-110'},{id:'o2',candidateKey:wrCandidate.key,line:45.5,odds:'-110'}];
const opt=optimizer.optimize([passCandidate,wrCandidate],offers,sim,{count:2,mode:'same',gameId:'AB',now});
assert(opt.available,opt.reason);
assert.equal(opt.legs.length,2);
assert.equal(opt.legs.find(l=>l.market==='passTDs').scenarioRate,.7);
assert.ok(Math.abs(opt.jointFrequency-.4)<1e-12,'optimizer must count shared passing-TD and receiver outcomes');
assert.ok(Math.abs(opt.jointFrequency-.7*.6)>1e-6);
assert(opt.legs.every(l=>/exact-line simulated/.test(l.selectionReason)));
assert.equal(opt.estimate,false);

// Similar missing-history blocks surface in optimizer exclusions.
const blockedSim=new Map([['AB',{count:1000,seed:1,modelVersion:'fixture',outcomeSetId:'blocked',
 unavailableMarkets:[{id:'qb',market:'passTDs',reason:'QB is missing verified passing-touchdown history or pass attempts. The passing-TD leg is blocked and no touchdown count is guessed.'}],
 playerOutcomes:[{id:'wr',market:'recYards',values:recValues,outcomeSetId:'blocked'}]}]]);
const blocked=optimizer.optimize([passCandidate,wrCandidate],offers,blockedSim,{count:2,mode:'same',gameId:'AB',now});
assert.equal(blocked.available,false);
assert(blocked.exclusions.some(row=>row.key===passCandidate.key&&/missing verified passing-touchdown history or pass attempts/.test(row.reason)));

console.log('NFL passing-TD simulation: shared game draws, same-game joint counting, optimizer bits and missing-input blocks PASS');
