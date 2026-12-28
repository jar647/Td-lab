/* Calibration helpers and calibrated drive-score outputs.
 * Checks league-rate fits, venue edge, variance damping, drive count, and that
 * every player-prop outcome stays identical to the pre-calibration v7 draw. */
'use strict';
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const cal=require('./nfl_score_calibration.js');
const engine=require('./nfl_game_engine.js');
const C=cal.CALIBRATION;
const near=(a,b,tol,msg)=>assert(Math.abs(a-b)<=tol,msg||(a+' != '+b+' +- '+tol));
function rng(seed){let t=seed>>>0;return()=>{t+=0x6D2B79F5;let x=t;x=Math.imul(x^x>>>15,x|1);x^=x+Math.imul(x^x>>>7,x|61);return((x^x>>>14)>>>0)/4294967296;};}

// 1. Calibration constants are fitted to measured league rates, not the gate.
assert.equal(C.version,'nfl-drive-score-calibration-v1');
near(C.rushingTdPerRush,0.0353,1e-9);
near(C.fieldGoalAttemptsPerTeam,2.05,1e-9);
near(C.fieldGoalMakeRate,0.84,1e-9);
near(C.extraPointMakeRate,0.96,1e-9);
near(C.drivesPerTeam,10.8,1e-9);
near(C.homeFieldPoints,1.5,1e-9);
assert(C.rushingTdVarianceScale>0&&C.rushingTdVarianceScale<1);

// 2. Venue multiplier gives the home team a small edge and keeps total level.
{
 const home=cal.venueMultiplier(true),away=cal.venueMultiplier(false);
 assert(home>1&&away<1&&home<1.08&&away>0.92);
 near(home+away,2,1e-12,'venue factors must be symmetric');
 near(home-away,C.homeFieldPoints/C.homeFieldScoringPoints,1e-12);
 near(home,1+C.homeFieldPoints/2/C.homeFieldScoringPoints,1e-12);
}

// 3. Variance-damped rushing-TD count keeps the mean, uses every roll, and is narrower.
{
 const random=rng(12345),n=30,trials=20000,p=.0353;
 const raw=[],damped=[],mean=[];
 for(let t=0;t<trials;t++){
  const rolls=Array.from({length:n},()=>random());
  raw.push(rolls.reduce((sum,r)=>sum+(r<p?1:0),0));
  const d=cal.dampedCount(rolls,p,C.rushingTdVarianceScale);
  damped.push(d);mean.push(d/n);
  assert(Number.isInteger(d)&&d>=0&&d<=n);
  assert.equal(cal.dampedCount(rolls,p,1),raw[raw.length-1]);
 }
 const avg=a=>a.reduce((s,x)=>s+x,0)/a.length;
 const variance=a=>{const m=avg(a);return avg(a.map(x=>(x-m)*(x-m)));};
 near(avg(damped),n*p,.08,'damped count must keep the league rate mean');
 near(avg(mean),p,.01);
 const rawVar=variance(raw),dampedVar=variance(damped);
 assert(dampedVar<rawVar*.75,'rushing-TD variance must be lower after calibration');
 assert(dampedVar>rawVar*.3,'rushing-TD variance must not collapse to a constant');
}

// 4. Field-goal attempts and makes use paired rolls and fitted rates.
{
 const random=rng(54321),trials=20000;
 let attemptsSum=0,madeSum=0;
 for(let t=0;t<trials;t++){
  const a=Array.from({length:4},()=>random()),m=Array.from({length:4},()=>random());
  const out=cal.fieldGoalAttemptAndMakes(a,m,C.fieldGoalAttemptsPerTeam/4,C.fieldGoalMakeRate);
  assert(out.made<=out.attempts&&out.attempts>=0&&out.attempts<=4);
  attemptsSum+=out.attempts;madeSum+=out.made;
 }
 near(attemptsSum/trials,C.fieldGoalAttemptsPerTeam,.05);
 near(madeSum/trials,C.fieldGoalAttemptsPerTeam*C.fieldGoalMakeRate,.05);
 const edge=cal.fieldGoalAttemptAndMakes([.1,.9,.9,.9],[.1,.1,.1,.1],.5,.84);
 assert.equal(edge.attempts,1);assert.equal(edge.made,1);
 const miss=cal.fieldGoalAttemptAndMakes([.1,.9,.9,.9],[.99,.1,.1,.1],.5,.84);
 assert.equal(miss.attempts,1);assert.equal(miss.made,0);
}

// 5. Extra points are made at the fitted rate, not nearly always.
{
 assert.equal(cal.extraPointsMade(Array(14).fill(.95),3,.96),3);
 assert.equal(cal.extraPointsMade(Array(14).fill(.97),3,.96),0);
 const random=rng(9876),trials=20000;
 let made=0,attempts=0;
 for(let t=0;t<trials;t++){
  const n=1+Math.floor(random()*5),rolls=Array.from({length:14},()=>random());
  made+=cal.extraPointsMade(rolls,n,C.extraPointMakeRate);attempts+=n;
 }
 near(made/attempts,C.extraPointMakeRate,.015);
 assert.equal(cal.extraPointsMade(Array(14).fill(0),20,.96),20);
}

// 6. Drives per team and the non-offensive score proxy fit league targets.
{
 assert.equal(cal.driveCount(C.drivesPerTeam*C.playsPerDrive,0),11);
 assert.equal(cal.driveCount(20,0),5);
 assert.equal(cal.driveCount(100,0),15);
 const random=rng(2468),trials=20000;let other=0,drives=0;
 for(let t=0;t<trials;t++){
  other+=cal.otherTouchdown(random());
  drives+=cal.driveCount(60.4,(random()+random()+random()+random()-2)*1.7);
 }
 near(other/trials,C.otherTouchdownsPerTeam,.025);
 near(drives/trials,C.drivesPerTeam,.35);
 assert.equal(cal.otherTouchdown(C.otherTouchdownsPerTeam-.01),1);
 assert.equal(cal.otherTouchdown(C.otherTouchdownsPerTeam+.01),0);
}

// 7. Engine keeps every player-prop outcome from the v7 seeded draw unchanged.
function history(count,patch={}){
 return Array.from({length:count},(_,i)=>({gameId:'g'+i,week:i+1,passAttempts:35,passYards:250,rushAttempts:0,rushYards:0,targets:0,receptions:0,recYards:0,passTDs:1,...patch}));
}
function skill(team,opp,id,pos,patch={},tds=[2,1,2,1,2]){
 const rows=history(5,patch).map((r,i)=>({...r,passTDs:pos==='QB'?tds[i]:r.passTDs}));
 return {player_id:id,player:id,team,opp,pos,market:'ATD',playerAppearancesVerified:true,seasonGameStats:rows,last5GameStats:rows.slice(-5),
  availability:'ROSTER_ACTIVE',injuryReportStatus:'NOT_REPORTED',defenseOpponentRatio:{PASS:1,REC:1,RUSH:1}};
}
const records=[
 skill('A','B','A-qb','QB',{passAttempts:35,passYards:260,rushAttempts:4,rushYards:18}),
 skill('A','B','A-wr','WR',{targets:9,receptions:6,recYards:85}),
 skill('A','B','A-te','TE',{targets:4,receptions:3,recYards:35}),
 skill('A','B','A-rb','RB',{rushAttempts:14,rushYards:60,targets:3,receptions:2,recYards:15}),
 skill('B','A','B-qb','QB',{passAttempts:32,passYards:225,rushAttempts:3,rushYards:12},[1,1,2,0,1]),
 skill('B','A','B-wr','WR',{targets:8,receptions:5,recYards:70}),
 skill('B','A','B-te','TE',{targets:5,receptions:3,recYards:40}),
 skill('B','A','B-rb','RB',{rushAttempts:16,rushYards:70,targets:2,receptions:1,recYards:10})
];
const options={homeTeam:'A',awayTeam:'B',scoreScript:false,
 collectPlayerOutcomes:[{id:'A-qb',market:'passTDs'},{id:'A-wr',market:'recYards'},{id:'A-rb',market:'rushYards'},{id:'B-qb',market:'passTDs'},{id:'B-wr',market:'receptions'}]};
const run=engine.simulate(records,1000,123,[],options);
assert.equal(run.modelVersion,'game-first-volume-v8-calibrated-drive-score-model');
assert.equal(run.audit.scoreCalibration,C.version);
const outcomes=Object.fromEntries(run.playerOutcomes.map(row=>[row.id+'|'+row.market,row.values]));
const hash=crypto.createHash('sha256').update(JSON.stringify(outcomes)).digest('hex');
assert.equal(hash,'15203d4bd6939da4bea3a81adb242d53998d8a72b52cbbf7ef0445cd1d75fe47','player-prop outcomes must not change after score calibration');
assert.deepEqual(run,engine.simulate(records,1000,123,[],options),'calibrated draw must stay deterministic for the same seed');

// 8. Calibrated summary fields match fitted rates on the draw.
for(const team of run.teams){
 assert(Number.isFinite(team.scenarioAvgOtherTouchdowns));
 assert(Number.isFinite(team.scenarioAvgExtraPointAttempts));
 assert(team.scenarioAvgDrives>=8&&team.scenarioAvgDrives<=13,'drive count must follow the fitted plays-per-drive helper on this short test fixture');
 assert(team.scenarioAvgFieldGoalAttempts>=1.5&&team.scenarioAvgFieldGoalAttempts<=2.6);
 const xpRate=team.scenarioAvgExtraPoints/Math.max(1,team.scenarioAvgExtraPointAttempts);
 assert(xpRate>=.9&&xpRate<=.99,'extra-point make rate must be near 96%');
 const fgRate=team.scenarioAvgFieldGoals/Math.max(.1,team.scenarioAvgFieldGoalAttempts);
 assert(fgRate>=.75&&fgRate<=.93,'field-goal make rate must be near 84%');
}
assert(run.assumptions.some(line=>/non-offensive TDs/.test(line)));
assert(run.assumptions.some(line=>/fitted once to measured league rates/.test(line)));
console.log('NFL score calibration: league-rate helpers, venue edge, damped rushing-TD variance, drive count, unchanged prop outcomes and deterministic calibrated draw PASS');
