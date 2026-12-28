/* Gate comparison: chance accuracy (winner Brier, at least 2% relative better),
 * point error (margin and total MAE no worse), and 90% interval coverage
 * (85% to 95%) for total and margin. Also runs the stored-grades comparison.
 */
'use strict';
const assert=require('node:assert/strict');
const gate=require('./nfl_score_gate.js');
const engine=require('./nfl_game_engine.js');
const near=(a,b,msg)=>assert(Math.abs(a-b)<1e-12,msg||(a+' != '+b));
function passingRows(){
 return Array.from({length:20},(_,i)=>{
  const homeWon=i%2===0;
  return {
   actualMargin:homeWon?7:-7,actualTotal:45,actualHomeWon:homeWon,
   oldMargin:homeWon?2:-2,oldTotal:42,oldHomeWinProbability:.5,
   newMargin:homeWon?3:-3,newTotal:43,newHomeWinProbability:homeWon?.8:.2,
   newMarginLow:i===0?8:-20,newMarginHigh:i===1?-8:20,
   newTotalLow:i===0?46:20,newTotalHigh:80
  };
 });
}
{
 // A model that passes every check: Brier at least 2% better, no worse MAE, coverage 85%-95%.
 const rows=passingRows();
 const result=gate.metrics(rows);
 near(result.old.marginMae,5);near(result.new.marginMae,4);
 near(result.old.totalMae,3);near(result.new.totalMae,2);
 near(result.old.winnerBrier,.25);near(result.new.winnerBrier,.04);
 near(result.new.marginCoverage90,.9);near(result.new.totalCoverage90,.95);
 assert.equal(result.gate.version,gate.RULE_VERSION);
 assert.equal(result.gate.brierPass,true);
 assert.equal(result.gate.marginErrorPass,true);
 assert.equal(result.gate.totalErrorPass,true);
 assert.equal(result.gate.marginCoveragePass,true);
 assert.equal(result.gate.totalCoveragePass,true);
 assert.equal(result.gate.coveragePass,true);
 assert.equal(result.gate.pass,true);
 assert.equal(result.decision,'REPLACE_PUBLISHED_SCORE_OUTPUT');
 assert(result.explanation.includes('at least 2% better'));
 assert(result.explanation.includes('90% interval coverage'));
}
{
 // Exactly 2% relative Brier improvement passes; slightly less than 2% fails closed.
 const oldBrier=.25;
 const makeRows=(newBrier)=>passingRows().map(row=>({
  ...row,
  newHomeWinProbability:row.actualHomeWon?1-Math.sqrt(newBrier):Math.sqrt(newBrier)
 }));
 const exact=gate.metrics(makeRows(.98*oldBrier));
 near(exact.old.winnerBrier,oldBrier);near(exact.new.winnerBrier,.98*oldBrier);
 assert.equal(exact.gate.brierPass,true);
 assert.equal(exact.gate.pass,true);
 const misses=gate.metrics(makeRows(.98*oldBrier+1e-6));
 assert.equal(misses.gate.brierPass,false);
 assert.equal(misses.gate.marginErrorPass,true);
 assert.equal(misses.gate.totalErrorPass,true);
 assert.equal(misses.gate.coveragePass,true);
 assert.equal(misses.gate.pass,false);
 assert.equal(misses.decision,'KEEP_PUBLISHED_SCORE_OUTPUT');
 assert(misses.explanation.includes('winner Brier score is not at least 2% better'));
 assert(misses.explanation.includes('stay on the old model'));
}
{
 // Brier failure alone: new model is no better at winners while point error and coverage pass.
 const rows=passingRows().map(row=>({...row,newHomeWinProbability:.5}));
 const result=gate.metrics(rows);
 assert.equal(result.gate.brierPass,false);
 assert.equal(result.gate.marginErrorPass,true);
 assert.equal(result.gate.totalErrorPass,true);
 assert.equal(result.gate.coveragePass,true);
 assert.equal(result.gate.pass,false);
 assert.equal(result.decision,'KEEP_PUBLISHED_SCORE_OUTPUT');
}
{
 // Margin error failure alone: margin MAE is worse while Brier, total error and coverage pass.
 const rows=passingRows().map(row=>({...row,newMargin:row.actualHomeWon?1:-1}));
 const result=gate.metrics(rows);
 near(result.new.marginMae,6);
 assert.equal(result.gate.marginErrorPass,false);
 assert.equal(result.gate.totalErrorPass,true);
 assert.equal(result.gate.brierPass,true);
 assert.equal(result.gate.coveragePass,true);
 assert.equal(result.gate.pass,false);
 assert.equal(result.decision,'KEEP_PUBLISHED_SCORE_OUTPUT');
 assert(result.explanation.includes('margin MAE is worse'));
}
{
 // Total error failure alone: total MAE is worse while Brier, margin error and coverage pass.
 const worse=gate.metrics(passingRows().map(row=>({...row,newTotal:38})));
 near(worse.new.totalMae,7);
 assert.equal(worse.gate.totalErrorPass,false);
 assert.equal(worse.gate.marginErrorPass,true);
 assert.equal(worse.gate.brierPass,true);
 assert.equal(worse.gate.coveragePass,true);
 assert.equal(worse.gate.pass,false);
 assert.equal(worse.decision,'KEEP_PUBLISHED_SCORE_OUTPUT');
 assert(worse.explanation.includes('total MAE is worse'));
}
{
 // Coverage failure: overconfident intervals below 85% fail, and hiding uncertainty above 95% fails.
 const tooNarrow=gate.metrics(passingRows().map(row=>({
  ...row,newMarginLow:row.actualMargin+1,newMarginHigh:row.actualMargin+2
 })));
 near(tooNarrow.new.marginCoverage90,0);
 assert.equal(tooNarrow.gate.brierPass,true);
 assert.equal(tooNarrow.gate.marginErrorPass,true);
 assert.equal(tooNarrow.gate.totalErrorPass,true);
 assert.equal(tooNarrow.gate.marginCoveragePass,false);
 assert.equal(tooNarrow.gate.totalCoveragePass,true);
 assert.equal(tooNarrow.gate.coveragePass,false);
 assert.equal(tooNarrow.gate.pass,false);
 assert.equal(tooNarrow.decision,'KEEP_PUBLISHED_SCORE_OUTPUT');
 assert(tooNarrow.explanation.includes('margin 90% interval coverage is outside 85% to 95%'));
 const tooWide=gate.metrics(passingRows().map(row=>({
  ...row,newTotalLow:-100,newTotalHigh:100
 })));
 near(tooWide.new.totalCoverage90,1);
 assert.equal(tooWide.gate.brierPass,true);
 assert.equal(tooWide.gate.marginErrorPass,true);
 assert.equal(tooWide.gate.totalErrorPass,true);
 assert.equal(tooWide.gate.marginCoveragePass,true);
 assert.equal(tooWide.gate.totalCoveragePass,false);
 assert.equal(tooWide.gate.coveragePass,false);
 assert.equal(tooWide.gate.pass,false);
 assert.equal(tooWide.decision,'KEEP_PUBLISHED_SCORE_OUTPUT');
 assert(tooWide.explanation.includes('total 90% interval coverage is outside 85% to 95%'));
 // Exact 85% coverage passes on the lower boundary.
 const boundary=gate.metrics(passingRows().map((row,i)=>({
  ...row,
  newMarginLow:i<3?row.actualMargin+1:-20,
  newMarginHigh:i<3?row.actualMargin+2:20
 })));
 near(boundary.new.marginCoverage90,.85);
 assert.equal(boundary.gate.marginCoveragePass,true);
 assert.equal(boundary.gate.pass,true);
}
{
 // Missing interval data fails closed instead of passing calibration by default.
 const result=gate.metrics(passingRows().map(({newMarginLow,newMarginHigh,newTotalLow,newTotalHigh,...row})=>row));
 assert.equal(result.new.marginCoverage90,null);
 assert.equal(result.new.totalCoverage90,null);
 assert.equal(result.gate.coveragePass,false);
 assert.equal(result.gate.pass,false);
 assert.equal(result.decision,'KEEP_PUBLISHED_SCORE_OUTPUT');
}
{
 // A tie game is excluded from winner Brier score, not counted as a loss or half win.
 const tied={...passingRows()[0],actualMargin:0,actualTotal:44,actualHomeWon:false,oldHomeWinProbability:.9,newHomeWinProbability:.9};
 const graded={...passingRows()[0],actualMargin:7,actualTotal:45,actualHomeWon:true,oldHomeWinProbability:.6,newHomeWinProbability:.8,
  newMarginLow:-20,newMarginHigh:20,newTotalLow:20,newTotalHigh:80};
 const result=gate.metrics([tied,graded]);
 assert.equal(result.gradedNonTieGames,1);
 near(result.old.winnerBrier,Math.pow(.6-1,2));
 near(result.new.winnerBrier,Math.pow(.8-1,2));
}
{
 // The stored graded games comparison returns paired measured errors/coverage and applies the rule honestly.
 const stored=gate.compareStored({engine,count:1000,seed:6472026});
 assert(stored.games>50,'stored graded games with history and old forecasts must be compared');
 assert(Number.isFinite(stored.old.marginMae)&&Number.isFinite(stored.old.totalMae)&&Number.isFinite(stored.old.winnerBrier));
 assert(Number.isFinite(stored.new.marginMae)&&Number.isFinite(stored.new.totalMae)&&Number.isFinite(stored.new.winnerBrier));
 assert(Number.isFinite(stored.new.marginCoverage90)&&Number.isFinite(stored.new.totalCoverage90));
 assert(stored.gamesCompared.length===stored.games);
 assert(stored.gamesCompared.every(g=>Number.isFinite(g.newMargin)&&Number.isFinite(g.newTotal)&&
  Number.isFinite(g.newMarginLow)&&Number.isFinite(g.newMarginHigh)&&
  Number.isFinite(g.newTotalLow)&&Number.isFinite(g.newTotalHigh)));
 assert.equal(stored.rule.version,gate.RULE_VERSION);
 const expectedPass=stored.new.winnerBrier<=stored.old.winnerBrier*.98+1e-12&&
  stored.new.marginMae<=stored.old.marginMae+1e-12&&
  stored.new.totalMae<=stored.old.totalMae+1e-12&&
  stored.new.marginCoverage90>=.85-1e-12&&stored.new.marginCoverage90<=.95+1e-12&&
  stored.new.totalCoverage90>=.85-1e-12&&stored.new.totalCoverage90<=.95+1e-12;
 assert.equal(stored.gate.pass,expectedPass);
 assert.equal(stored.decision,expectedPass?'REPLACE_PUBLISHED_SCORE_OUTPUT':'KEEP_PUBLISHED_SCORE_OUTPUT');
}
console.log('NFL score gate: 2% relative winner-Brier rule, no-worse margin/total MAE, 85%-95% 90%-interval coverage and stored graded-games comparison PASS');
