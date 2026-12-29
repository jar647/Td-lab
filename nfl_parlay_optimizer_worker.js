/* Exact expected-profit NFL search on existing aligned game outcomes off the page thread. No new model. */
'use strict';
importScripts('./market_odds.js','./nfl_goal1.js?v=20261229-full-season-defense-v1','./nfl_book_review.js?v=20261227-passing-td-sim-v1','./nfl_parlay.js?v=20261228-main-discovery-v1','./nfl_parlay_optimizer.js?v=20261227-passing-td-sim-v1','./nfl_parlay_provisional.js?v=20261227-nfl-exact-profit-v1');
self.onmessage=function(event){
 const {requestId,candidates,offers,simulations,options}=event.data||{};
 try{const result=PropShopNFLParlayProvisional.select(candidates,offers,new Map(simulations),options);self.postMessage({requestId,result})}
 catch(error){self.postMessage({requestId,error:error.message||'Offered-line comparison failed'})}
};
