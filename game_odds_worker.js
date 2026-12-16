/* Game-only simulator runs 100k independent draws off the UI thread. */
importScripts('./nba_game_context.js?v=nba-sim-availability-1','./nba_possession_engine.js?v=game-candidate-audit-v1','./nba_spread_strength.js?v=game-parlay-v1','./game_odds_engine.js?v=game-candidate-v1');
self.onmessage=function(event){
 const data=event.data||{};
 try{
  const source=data.parlaySource;
  const game=source?.sport==='NBA'?
   self.CookGameOdds.nbaGame(source.game,source.feed,{injuries:source.injuries,rosters:source.rosters,gameContext:source.context,integrateStrength:true}):
   source?.sport==='NFL'?
    self.CookGameOdds.nflGame(source.game,source.history,{...source.meta,live:true}):data.game;
  const result=self.CookGameOdds.simulate(game,data.market||{},data.count||100000,data.seed||6472026,{captureJointScores:data.captureJointScores===true,onProgress:(completed,total)=>self.postMessage({requestId:data.requestId,progress:{completed,total}})});
  if(source){
   if(game.rotationFallback)throw Error('Supported player rotations are unavailable');
   self.postMessage({requestId:data.requestId,result:{sport:result.sport,runCount:result.runCount,
    audit:result.audit,jointScores:result.jointScores,model:result.simulationMethod,
    warnings:source.sport==='NBA'?(game.possessionModel?.uncertain||[]).map(x=>x+' availability uncertain'):
     ['NFL baseline uses historical scoring; lineup changes may be unmodeled.']}});
  }else self.postMessage({requestId:data.requestId,result});
 }catch(error){
  self.postMessage({requestId:data.requestId,error:String(error&&error.message||error)});
 }
};



