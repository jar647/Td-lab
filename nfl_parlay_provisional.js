'use strict';
/* Historical weighted-beam adapter is retired from live selection. The exact
   expected-profit optimizer is the one live search path for every ticket. */
(function(root,factory){const common=typeof module==='object'&&module.exports;const api=factory(common?require('./nfl_parlay_optimizer'):root.PropShopNFLParlayOptimizer);if(common)module.exports=api;root.PropShopNFLParlayProvisional=api;})(typeof globalThis!=='undefined'?globalThis:this,function provisionalModule(baseline){
 function select(candidates,offers,simulations,options){
  const result=baseline.optimize(candidates,offers,simulations,{...options,onePlayer:options?.research===true});
  return {...result,algorithm:'nfl-exact-profit-v1'};
 }
 return {select};
});
