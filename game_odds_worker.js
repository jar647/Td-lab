/* Game-only simulator runs 100k independent draws off the UI thread. */
importScripts('./nba_game_context.js?v=nba-sim-availability-1','./nba_possession_engine.js?v=20261229-all-team-season-v1','./nba_spread_strength.js?v=deferred-pilot-v1','./game_odds_engine.js?v=deferred-pilot-v1');
self.onmessage=function(event){
 const data=event.data||{};
 try{
  const model=self.CookGameOdds.completeNBA(data.game);
  const result=self.CookGameOdds.simulate(model,data.market||{},data.count||100000,data.seed||6472026,{onProgress:(completed,total)=>self.postMessage({requestId:data.requestId,progress:{completed,total}})});
  self.postMessage({requestId:data.requestId,result,...(data.game?.deferredPilot?{model}:{})});
 }catch(error){
  self.postMessage({requestId:data.requestId,error:String(error&&error.message||error)});
 }
};




