/* Search existing aligned game outcomes off the page thread. No new model. */
'use strict';
importScripts('./market_odds.js','./nfl_goal1.js?v=rb-combo-v1','./nfl_book_review.js?v=rb-combo-v1','./nfl_parlay.js?v=hit-band-75-v1','./nfl_parlay_optimizer.js?v=distinct-player-v1','./nfl_parlay_shadow.js?v=provisional-v3','./nfl_parlay_provisional.js?v=provisional-v3');
self.onmessage=function(event){
 const {requestId,candidates,offers,simulations,options}=event.data||{};
 try{const result=PropShopNFLParlayProvisional.select(candidates,offers,new Map(simulations),options);self.postMessage({requestId,result})}
 catch(error){self.postMessage({requestId,error:error.message||'Offered-line comparison failed'})}
};
