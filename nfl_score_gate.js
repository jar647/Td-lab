/* Gate comparison for the NFL drive-score simulator.
 * Measures the new shared-draw score outputs against the published old NFL
 * game model on stored graded games. Margin error and total error are mean
 * absolute errors; winner Brier score uses home win conditioned on non-ties.
 * The new scores replace the published game simulator output only when they
 * beat the old model by at least 5% on BOTH margin error and total error.
 * Research only; no parameter is tuned to pass the gate.
 */
(function(root,factory){
 const common=typeof module==='object'&&module.exports;
 const api=factory();
 if(common)module.exports=api;
 root.PropShopNFLScoreGate=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const GATE=0.05;
 const finite=value=>typeof value==='number'&&Number.isFinite(value);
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
  const oldMargin=mae('oldMargin'),oldTotal=totalMae('oldTotal'),oldBrier=brier('oldHomeWinProbability');
  const newMargin=mae('newMargin'),newTotal=totalMae('newTotal'),newBrier=brier('newHomeWinProbability');
  const improvement={
   margin:oldMargin>0?(oldMargin-newMargin)/oldMargin:null,
   total:oldTotal>0?(oldTotal-newTotal)/oldTotal:null,
   brier:oldBrier>0?(oldBrier-newBrier)/oldBrier:null
  };
  const marginPass=oldMargin>0&&newMargin<=oldMargin*(1-GATE)+1e-12;
  const totalPass=oldTotal>0&&newTotal<=oldTotal*(1-GATE)+1e-12;
  const pass=marginPass&&totalPass;
  return {games:rows.length,gradedNonTieGames:graded.length,
   old:{marginMae:oldMargin,totalMae:oldTotal,winnerBrier:oldBrier},
   new:{marginMae:newMargin,totalMae:newTotal,winnerBrier:newBrier},
   improvement,gate:{threshold:GATE,requiresBothMarginAndTotal:true,marginPass,totalPass,pass},
   decision:pass?'REPLACE_PUBLISHED_SCORE_OUTPUT':'KEEP_PUBLISHED_SCORE_OUTPUT',
   explanation:pass
    ?'New draw scores beat the old model by at least 5% on both margin error and total error, so the published score output may switch.'
    :'New draw scores do not beat the old model by at least 5% on both margin error and total error, so published game projections stay on the old model. Full-game legs (moneyline, spread, total) are paused in NFL combined slips until the score model is closer; prop-only NFL slips remain available.'};
 }
 function compareStored({engine,dataDir=require('path').join(__dirname,'data'),count=4000,seed=6472026}={}){
  const fs=require('fs'),path=require('path');
  const resultDoc=JSON.parse(fs.readFileSync(path.join(dataDir,'game_score_results.json'),'utf8'));
  const forecastDoc=JSON.parse(fs.readFileSync(path.join(dataDir,'game_score_forecasts.json'),'utf8'));
  const actuals=resultDoc.games&&typeof resultDoc.games==='object'?resultDoc.games:{};
  const forecasts=new Map((forecastDoc.records||[]).map(record=>[String(record.game_id),record]));
  const historyDir=path.join(dataDir,'history');
  const files=fs.readdirSync(historyDir).filter(name=>/-game-.*\.json$/.test(name)).sort();
  const samples=[];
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
   const scores=simulated.finalScores;
   if(!scores||!Array.isArray(scores.home)||!Array.isArray(scores.away)||scores.home.length!==count)continue;
   const homePts=scores.home.reduce((sum,x)=>sum+x,0)/count,awayPts=scores.away.reduce((sum,x)=>sum+x,0)/count;
   let homeWins=0,decisive=0;
   for(let i=0;i<count;i++){if(scores.home[i]!==scores.away[i]){decisive++;if(scores.home[i]>scores.away[i])homeWins++;}}
   const actualMargin=actual.home-actual.away,actualTotal=actual.home+actual.away;
   const oldMargin=forecast.projection.margin,oldTotal=forecast.projection.total;
   if(!finite(oldMargin)||!finite(oldTotal))continue;
   samples.push({
    gameId,homeTeam,awayTeam,
    actualMargin,actualTotal,actualHomeWon:actual.home>actual.away,
    oldMargin,oldTotal,oldHomeWinProbability:forecast.home_win_probability,
    newMargin:homePts-awayPts,newTotal:homePts+awayPts,
    newHomeWinProbability:decisive?homeWins/decisive:null,
    newHomePoints:homePts,newAwayPoints:awayPts
   });
  }
  const summary=metrics(samples);
  if(!summary)throw Error('No stored graded games could be compared.');
  return {...summary,count,seed,modelVersion:engine.MODEL_VERSION||null,
   sources:{historyGames:files.length,results:Object.keys(actuals).length,forecasts:forecasts.size},
   gamesCompared:samples.map(row=>({gameId:row.gameId,home:row.homeTeam,away:row.awayTeam,
    actualMargin:row.actualMargin,actualTotal:row.actualTotal,oldMargin:row.oldMargin,oldTotal:row.oldTotal,
    oldHomeWinProbability:row.oldHomeWinProbability,newMargin:row.newMargin,newTotal:row.newTotal,
    newHomeWinProbability:row.newHomeWinProbability}))};
 }
 return {GATE,metrics,compareStored};
});
