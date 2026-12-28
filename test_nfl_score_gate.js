/* Gate comparison: margin MAE, total MAE, winner Brier and the 5% rule on both
 * margin and total error. Also runs the stored-grades comparison end to end. */
'use strict';
const assert=require('node:assert/strict');
const gate=require('./nfl_score_gate.js');
const engine=require('./nfl_game_engine.js');
const near=(a,b,msg)=>assert(Math.abs(a-b)<1e-12,msg||(a+' != '+b));
function row(over={}){
 return {actualMargin:7,actualTotal:45,actualHomeWon:true,
  oldMargin:5,oldTotal:42,oldHomeWinProbability:.6,
  newMargin:4,newTotal:41,newHomeWinProbability:.7,...over};
}
{
 // Clear 5%+ improvement on both required errors passes the gate.
 const result=gate.metrics([
  row({newMargin:4,newTotal:39,newHomeWinProbability:.8}),
  row({actualMargin:-3,actualTotal:40,actualHomeWon:false,newMargin:-5,newTotal:38,newHomeWinProbability:.2})
 ]);
 near(result.old.marginMae,(2+8)/2);near(result.old.totalMae,(3+2)/2);
 near(result.new.marginMae,(3+2)/2);near(result.new.totalMae,(6+2)/2);
 assert.equal(result.gate.marginPass,true);assert.equal(result.gate.totalPass,false);
 assert.equal(result.gate.pass,false);assert.equal(result.decision,'KEEP_PUBLISHED_SCORE_OUTPUT');
 assert(result.explanation.includes('do not beat the old model by at least 5% on both'));
}
{
 // Exactly 5% better on both margin and total error passes.
 const result=gate.metrics(Array.from({length:4},(_,i)=>row({
  actualMargin:10,actualTotal:50,oldMargin:12,oldTotal:52,oldHomeWinProbability:.6,
  newMargin:11.9,newTotal:51.9,newHomeWinProbability:.65,actualHomeWon:i%2===0
 })));
 assert.equal(result.gate.marginPass,true);assert.equal(result.gate.totalPass,true);
 assert.equal(result.gate.pass,true);assert.equal(result.decision,'REPLACE_PUBLISHED_SCORE_OUTPUT');
 assert(result.improvement.margin>=.05-1e-9&&result.improvement.total>=.05-1e-9);
}
{
 // A tie game is excluded from winner Brier score, not counted as a loss or half win.
 const result=gate.metrics([
  row({actualMargin:0,actualTotal:44,actualHomeWon:false,oldHomeWinProbability:.9,newHomeWinProbability:.9}),
  row({actualMargin:7,actualTotal:45,actualHomeWon:true,oldHomeWinProbability:.6,newHomeWinProbability:.8})
 ]);
 assert.equal(result.gradedNonTieGames,1);
 near(result.old.winnerBrier,Math.pow(.6-1,2));
 near(result.new.winnerBrier,Math.pow(.8-1,2));
 assert(result.new.winnerBrier<result.old.winnerBrier);
}
{
 // The stored graded games comparison returns real measured errors and applies the rule honestly.
 const stored=gate.compareStored({engine,count:1000,seed:6472026});
 assert(stored.games>50,'stored graded games with history and old forecasts must be compared');
 assert(Number.isFinite(stored.old.marginMae)&&Number.isFinite(stored.old.totalMae)&&Number.isFinite(stored.old.winnerBrier));
 assert(Number.isFinite(stored.new.marginMae)&&Number.isFinite(stored.new.totalMae)&&Number.isFinite(stored.new.winnerBrier));
 assert(stored.gamesCompared.length===stored.games);
 assert(stored.gamesCompared.every(g=>Number.isFinite(g.newMargin)&&Number.isFinite(g.newTotal)));
 const expectedPass=stored.new.marginMae<=stored.old.marginMae*.95+1e-12&&
  stored.new.totalMae<=stored.old.totalMae*.95+1e-12;
 assert.equal(stored.gate.pass,expectedPass);
 assert.equal(stored.decision,expectedPass?'REPLACE_PUBLISHED_SCORE_OUTPUT':'KEEP_PUBLISHED_SCORE_OUTPUT');
}
console.log('NFL score gate: margin/total error, winner Brier (ties excluded), exact 5% both-metric rule and stored graded-games comparison PASS');
