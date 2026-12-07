'use strict';
function gateModule(){
 const thresholds=Object.freeze({settledPairs:200,distinctGames:30,slates:30,changedTickets:50,minMatchedCoverage:.8,minDraws:100000,relativeBrierGain:.03});
 const finite=x=>typeof x==='number'&&Number.isFinite(x);
 function assess(g){
  const reasons=[],key=Array.isArray(g.key)?g.key:JSON.parse(g.key),draws=key[5]||[];
  if(!draws.length||draws.some(d=>d!==thresholds.minDraws))reasons.push('Production-equivalent 100,000-draw trials required');
  if(!(g.settledPairs>=thresholds.settledPairs))reasons.push('Fewer than 200 settled matched pairs');
  if(!(g.distinctGames>=thresholds.distinctGames))reasons.push('Fewer than 30 distinct games');
  if(!(g.days>=thresholds.slates))reasons.push('Fewer than 30 settled slate dates');
  if(!(g.changedTickets>=thresholds.changedTickets))reasons.push('Fewer than 50 changed settled tickets');
  if(!(g.controlSlots>0&&g.challengerSlots>0&&g.matched/g.controlSlots>=thresholds.minMatchedCoverage&&g.matched/g.challengerSlots>=thresholds.minMatchedCoverage))reasons.push('Insufficient matched complete-slot coverage');
  if(reasons.length)return {status:'COLLECTING_EVIDENCE',reasons,promotionAllowed:false};
  const base=g.control?.brier,next=g.challenger?.brier,relative=finite(base)&&base>0&&finite(next)?(base-next)/base:null;
  if(!finite(g.slateWinDelta95?.[0])||g.slateWinDelta95[0]<=0)reasons.push('All-win improvement not supported by slate-block interval');
  if(relative===null||relative<thresholds.relativeBrierGain||!finite(g.slateBrierGain95?.[0])||g.slateBrierGain95[0]<=0)reasons.push('Brier improvement not supported');
  if(!finite(g.control?.logLoss)||!finite(g.challenger?.logLoss)||g.challenger.logLoss>g.control.logLoss)reasons.push('Log loss not improved or maintained');
  if(reasons.length)return {status:'REJECT_OR_CONTINUE',reasons,promotionAllowed:false};
  return {status:'ELIGIBLE_FOR_INDEPENDENT_HOLDOUT',reasons:['Freeze the candidate version and predeclare a new prospective holdout before requesting deployment approval'],promotionAllowed:false};
 }
 return {thresholds,assess};
}
module.exports=gateModule();
