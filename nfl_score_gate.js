/* Gate comparison for the NFL drive-score simulator.
 * Compares the new shared-draw score outputs with the published old NFL game
 * model on the same stored graded games and the same seed.
 *
 * Rule version: nfl-score-gate-v2-chance-error-coverage
 * 1. Chance accuracy: new winner Brier <= 0.98 * old winner Brier (at least 2%
 *    relative improvement) on non-tie graded games.
 * 2. Point error: new margin MAE <= old margin MAE and new total MAE <= old
 *    total MAE. No percentage minimum applies.
 * 3. Calibration: new 90% interval coverage is between 85% and 95% inclusive
 *    for both total and margin. Each interval is the 5th-95th percentile of
 *    that game's simulated draws.
 *
 * The gate fails closed. Any failed or missing check keeps the published score
 * output. Research only; no parameter is tuned to pass the gate.
 */
(function(root,factory){
 const common=typeof module==='object'&&module.exports;
 const api=factory();
 if(common)module.exports=api;
 root.PropShopNFLScoreGate=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const RULE_VERSION='nfl-score-gate-v2-chance-error-coverage';
 const BRIER_RELATIVE_IMPROVEMENT=0.02;
 const COVERAGE90_MIN=0.85;
 const COVERAGE90_MAX=0.95;
 const EPSILON=1e-12;
 const finite=value=>typeof value==='number'&&Number.isFinite(value);
 const RULE={
  version:RULE_VERSION,
  winnerBrier:'new winner Brier <= 0.98 * old winner Brier on non-tie graded games',
  pointError:'new margin MAE <= old margin MAE and new total MAE <= old total MAE',
  calibration:'new 90% interval coverage between 85% and 95% inclusive for total and margin'
 };
 function percentile(sorted,probability){
  if(!sorted.length)return null;
  const index=(sorted.length-1)*probability,lower=Math.floor(index),upper=Math.ceil(index);
  return sorted[lower]+(sorted[upper]-sorted[lower])*(index-lower);
 }
 function metrics(samples){
  const rows=(Array.isArray(samples)?samples:[]).filter(row=>row&&
   [row.actualMargin,row.actualTotal,row.oldMargin,row.oldTotal,row.newMargin,row.newTotal].every(finite));
  if(!rows.length)return null;
  const graded=rows.filter(row=>row.actualMargin!==0);
  const average=(values)=>values.length?values.reduce((sum,x)=>sum+x,0)/values.length:null;
  const mae=(key)=>average(rows.map(row=>Math.abs(row[key]-row.actualMargin)));
  const totalMae=(key)=>average(rows.map(row=>Math.abs(row[key]-row.actualTotal)));
  const brier=(probKey)=>average(graded.map(row=>{
   const actual=row.actualHomeWon?1:0,prob=row[probKey];
   return finite(prob)?(prob-actual)*(prob-actual):null;
  }).filter(finite));
  const coverage=(actualKey,lowKey,highKey)=>{
   if(!rows.length)return null;
   if(rows.some(row=>![row[actualKey],row[lowKey],row[highKey]].every(finite)||row[lowKey]>row[highKey]))return null;
   return rows.filter(row=>row[actualKey]>=row[lowKey]&&row[actualKey]<=row[highKey]).length/rows.length;
  };
  const oldMargin=mae('oldMargin'),oldTotal=totalMae('oldTotal'),oldBrier=brier('oldHomeWinProbability');
  const newMargin=mae('newMargin'),newTotal=totalMae('newTotal'),newBrier=brier('newHomeWinProbability');
  const newMarginCoverage=coverage('actualMargin','newMarginLow','newMarginHigh');
  const newTotalCoverage=coverage('actualTotal','newTotalLow','newTotalHigh');
  const improvement={
   margin:finite(oldMargin)&&finite(newMargin)&&oldMargin>0?(oldMargin-newMargin)/oldMargin:null,
   total:finite(oldTotal)&&finite(newTotal)&&oldTotal>0?(oldTotal-newTotal)/oldTotal:null,
   brier:finite(oldBrier)&&finite(newBrier)&&oldBrier>0?(oldBrier-newBrier)/oldBrier:null
  };
  const brierPass=finite(oldBrier)&&finite(newBrier)&&oldBrier>0&&
   newBrier<=oldBrier*(1-BRIER_RELATIVE_IMPROVEMENT)+EPSILON;
  const marginErrorPass=finite(oldMargin)&&finite(newMargin)&&oldMargin>0&&newMargin<=oldMargin+EPSILON;
  const totalErrorPass=finite(oldTotal)&&finite(newTotal)&&oldTotal>0&&newTotal<=oldTotal+EPSILON;
  const marginCoveragePass=finite(newMarginCoverage)&&
   newMarginCoverage>=COVERAGE90_MIN-EPSILON&&newMarginCoverage<=COVERAGE90_MAX+EPSILON;
  const totalCoveragePass=finite(newTotalCoverage)&&
   newTotalCoverage>=COVERAGE90_MIN-EPSILON&&newTotalCoverage<=COVERAGE90_MAX+EPSILON;
  const coveragePass=marginCoveragePass&&totalCoveragePass;
  const pass=brierPass&&marginErrorPass&&totalErrorPass&&coveragePass;
  const failed=[];
  if(!brierPass)failed.push('winner Brier score is not at least 2% better than the old model');
  if(!marginErrorPass)failed.push('margin MAE is worse than the old model or unavailable');
  if(!totalErrorPass)failed.push('total MAE is worse than the old model or unavailable');
  if(!marginCoveragePass)failed.push('margin 90% interval coverage is outside 85% to 95% or unavailable');
  if(!totalCoveragePass)failed.push('total 90% interval coverage is outside 85% to 95% or unavailable');
  return {games:rows.length,gradedNonTieGames:graded.length,
   old:{marginMae:oldMargin,totalMae:oldTotal,winnerBrier:oldBrier},
   new:{marginMae:newMargin,totalMae:newTotal,winnerBrier:newBrier,
    marginCoverage90:newMarginCoverage,totalCoverage90:newTotalCoverage},
   improvement,
   gate:{
    version:RULE_VERSION,
    brierRelativeImprovement:BRIER_RELATIVE_IMPROVEMENT,
    coverage90:{min:COVERAGE90_MIN,max:COVERAGE90_MAX},
    brierPass,marginErrorPass,totalErrorPass,
    marginCoveragePass,totalCoveragePass,coveragePass,
    pass
   },
   decision:pass?'REPLACE_PUBLISHED_SCORE_OUTPUT':'KEEP_PUBLISHED_SCORE_OUTPUT',
   explanation:pass
    ?'New draw scores meet all NFL score gate checks: winner Brier score is at least 2% better, margin and total error are no worse, and margin and total 90% interval coverage is between 85% and 95%, so the published score output may switch.'
    :'New draw scores fail the NFL score gate: '+failed.join('; ')+', so published game projections stay on the old model. Full-game legs (moneyline, spread, total) are paused in NFL combined slips until the gate passes; prop-only NFL slips remain available.'};
 }
 function compareStored({engine,dataDir=require('path').join(__dirname,'data'),count=4000,seed=6472026}={}){
  const fs=require('fs'),path=require('path'),centering=require('./nfl_score_centering.js');
  const resultDoc=JSON.parse(fs.readFileSync(path.join(dataDir,'game_score_results.json'),'utf8'));
  const forecastDoc=JSON.parse(fs.readFileSync(path.join(dataDir,'game_score_forecasts.json'),'utf8'));
  const actuals=resultDoc.games&&typeof resultDoc.games==='object'?resultDoc.games:{};
  const forecasts=new Map((forecastDoc.records||[]).map(record=>[String(record.game_id),record]));
  const historyDir=path.join(dataDir,'history');
  const files=fs.readdirSync(historyDir).filter(name=>/-game-.*\.json$/.test(name)).sort();
  const samples=[],modelVersions=new Set();
  for(const file of files){
   const gameId=file.replace(/^.*?-game-/,'').replace(/\.json$/,'');
   const actual=actuals[gameId],forecast=forecasts.get(gameId);
   if(!actual||!forecast||!forecast.projection)continue;
   const homeTeam=actual.home_team??forecast.home,awayTeam=actual.away_team??forecast.away;
   if(forecast.home!==homeTeam||forecast.away!==awayTeam)continue;
   if(!Number.isInteger(actual.home)||!Number.isInteger(actual.away))continue;
   let record;
   try{record=JSON.parse(fs.readFileSync(path.join(historyDir,file),'utf8'));}catch(_){continue;}
   if(!Array.isArray(record.players)||!record.players.length)continue;
   let simulated;
   try{simulated=engine.simulate(record.players,count,seed,[],{homeTeam,awayTeam,scoreScript:false});}
   catch(_){continue;}
   // Supply the published point forecast to the candidate score model. The
   // gate rule and thresholds are unchanged; this input lets the candidate
   // center its draw averages on the same old point forecasts it is judged on.
   simulated=centering.apply(simulated,forecast.projection);
   if(simulated?.modelVersion)modelVersions.add(String(simulated.modelVersion));
   const scores=simulated.finalScores;
   if(!scores||!Array.isArray(scores.home)||!Array.isArray(scores.away)||scores.home.length!==count)continue;
   const homePts=scores.home.reduce((sum,x)=>sum+x,0)/count,awayPts=scores.away.reduce((sum,x)=>sum+x,0)/count;
   let homeWins=0,decisive=0;
   const margins=[],totals=[];
   for(let i=0;i<count;i++){
    margins.push(scores.home[i]-scores.away[i]);
    totals.push(scores.home[i]+scores.away[i]);
    if(scores.home[i]!==scores.away[i]){decisive++;if(scores.home[i]>scores.away[i])homeWins++;}
   }
   margins.sort((a,b)=>a-b);totals.sort((a,b)=>a-b);
   const actualMargin=actual.home-actual.away,actualTotal=actual.home+actual.away;
   const oldMargin=forecast.projection.margin,oldTotal=forecast.projection.total;
   if(!finite(oldMargin)||!finite(oldTotal))continue;
   samples.push({
    gameId,homeTeam,awayTeam,
    actualMargin,actualTotal,actualHomeWon:actual.home>actual.away,
    oldMargin,oldTotal,oldHomeWinProbability:forecast.home_win_probability,
    newMargin:homePts-awayPts,newTotal:homePts+awayPts,
    newHomeWinProbability:decisive?homeWins/decisive:null,
    newHomePoints:homePts,newAwayPoints:awayPts,
    newMarginLow:percentile(margins,0.05),newMarginHigh:percentile(margins,0.95),
    newTotalLow:percentile(totals,0.05),newTotalHigh:percentile(totals,0.95)
   });
  }
  const summary=metrics(samples);
  if(!summary)throw Error('No stored graded games could be compared.');
  return {...summary,count,seed,modelVersion:modelVersions.size===1?[...modelVersions][0]:(modelVersions.size?[...modelVersions].join(','):engine.MODEL_VERSION||null),rule:RULE,
   sources:{historyGames:files.length,results:Object.keys(actuals).length,forecasts:forecasts.size},
   gamesCompared:samples.map(row=>({gameId:row.gameId,home:row.homeTeam,away:row.awayTeam,
    actualMargin:row.actualMargin,actualTotal:row.actualTotal,oldMargin:row.oldMargin,oldTotal:row.oldTotal,
    oldHomeWinProbability:row.oldHomeWinProbability,newMargin:row.newMargin,newTotal:row.newTotal,
    newHomeWinProbability:row.newHomeWinProbability,newMarginLow:row.newMarginLow,newMarginHigh:row.newMarginHigh,
    newTotalLow:row.newTotalLow,newTotalHigh:row.newTotalHigh}))};
 }
 return {RULE_VERSION,RULE,BRIER_RELATIVE_IMPROVEMENT,COVERAGE90_MIN,COVERAGE90_MAX,metrics,compareStored};
});
