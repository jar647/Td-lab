'use strict';
(function(root,factory){const common=typeof module==='object'&&module.exports;const api=factory(common?require('./nfl_parlay_shadow'):root.PropShopNFLParlayShadow,common?require('./nfl_parlay_optimizer'):root.PropShopNFLParlayOptimizer);if(common)module.exports=api;root.PropShopNFLParlayProvisional=api;})(typeof globalThis!=='undefined'?globalThis:this,function provisionalModule(shadow,baseline){
 const id=c=>String(c.fixture?.game_id??c.fixture?.id??''),person=c=>String(c.p?.player_id??'');
 function select(candidates,offers,simulations,options){
  const fallback=(fallbackReason=null)=>({...baseline.optimize(candidates,offers,simulations,{...options,onePlayer:options?.research===true}),algorithm:'baseline',fallbackReason});
  if(!options?.provisional||!options.research||!Number.isInteger(options.count)||options.count<2||options.count>10||!Array.isArray(candidates)||!Array.isArray(offers)||offers.length!==candidates.length||new Set(candidates.map(c=>c.key)).size!==candidates.length)return fallback(options?.provisional&&options?.research?'Weighted search requires complete eligible input coverage.':null);
  try{
   const draft=shadow.search(candidates,simulations,options);
   if(draft.coverage?.missingOutcome||draft.coverage?.rateMismatch)return fallback('Weighted search could not verify every eligible simulation.');
   if(draft.shortfall||draft.legs.length!==options.count)return fallback('Weighted search found '+draft.legs.length+' compatible distinct-player legs of '+options.count+' requested.');
   const groups=new Map();
   for(const c of draft.legs){
    const game=id(c),sim=simulations.get(game),rows=sim?.playerOutcomes?.filter(r=>String(r.id)===person(c)&&r.market===c.market&&r.outcomeSetId===sim.outcomeSetId);
    if(!sim||rows?.length!==1||!Number.isSafeInteger(sim.count)||rows[0].values.length!==sim.count||!Number.isSafeInteger(c.line))return fallback();
    if(!groups.has(game))groups.set(game,{sim,legs:[]});groups.get(game).legs.push({line:c.line,values:rows[0].values});
   }
   const counts=[...groups].map(([game,{sim,legs}])=>{
    let wins=0;for(let i=0;i<sim.count;i++)if(legs.every(l=>l.values[i]>=l.line))wins++;
    return {gameId:game,outcomeSetId:sim.outcomeSetId,parlay:{count:sim.count,legs:legs.length,allWinCount:wins,nonLossCount:wins,pushOnlyCount:0,lossCount:sim.count-wins,allWinRate:wins/sim.count,nonLossRate:wins/sim.count,pushOnlyRate:0,lossRate:1-wins/sim.count}};
   });
   const joint=counts.reduce((n,g)=>n*g.parlay.allWinRate,1);
   if(!Number.isFinite(joint)||Math.abs(joint-draft.jointProbability)>1e-10)return fallback();
   return {available:true,status:'READY',requested:options.count,shortfall:0,algorithm:'nfl-beam-provisional-v1',groups:counts,jointFrequency:joint,legs:draft.legs.map(c=>({...c,offerId:c.key,bookLine:c.line-.5,bookOdds:null})),reason:'Provisional weighted NFL research generator; unvalidated probabilities.',calibrated:false,play:false};
  }catch(e){return fallback('Weighted search could not complete safely.');}
 }
 return {select};
});
