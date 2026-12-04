'use strict';
const finite=Number.isFinite;
const validRate=x=>finite(x)&&x>=0;
function screen(p,market){
 const fail=reason=>({eligible:false,reason,profile:null,proxyOnly:true});
 if(!p||p.sampleGames<5||!Array.isArray(p.sources)||!p.sources.length||!['PG','SG','SF','PF','C'].includes(p.position)||!validRate(p.last5Minutes)||p.last5Minutes<24||!validRate(p.per36?.[market]))return fail('Incomplete season role or minutes below 24');
 const big=['PF','C'].includes(p.position);
 const pass=(profile,reason,needs=[])=>({eligible:true,profile,reason,needs,proxyOnly:true});
 if(market==='REB'){
 const rim=p.shotMix&&finite(p.shotMix.rim)?p.shotMix.rim:null;
 if(big){
 if(!(p.rebPct>=14||p.per36.REB>=10.5))return fail('Big lacks season rebounding rate');
 if(!finite(p.threeShare)||rim===null)return fail('Cannot establish interior versus perimeter role');
 if(p.threeShare>=.5&&rim<.15)return fail('Perimeter-heavy big lacks verified interior role');
 return pass('interior-rebounder','Big meets REB% or REB/36 threshold; interior shot mix supports role',['opponent positional rebound leak']);
 }
 if(!(p.rebPct>=12&&p.per36.REB>=7&&validRate(p.opponentMissedFGPerGame)))return fail('Guard/wing rebounding proxy insufficient');
 return pass('wing-rebounder','Season rebound rate and missed-shot environment support role',['opponent positional rebound leak','tracked or independently verified rebound opportunity fit']);
 }
 if(market==='AST'){
 if(!(p.astPct>=22&&p.per36.AST>=5))return fail('Season assist share or creation rate insufficient');
 return pass('creator','Estimated AST% and AST/36 support playmaking role',['opponent positional assist leak','creation/coverage fit']);
 }
 if(market==='3PM'){
 if(!(p.threeAttempts36>=6&&p.threeShare>=.4))return fail('Three-point volume insufficient');
 return pass('volume-three-shooter','Season 3PA/36 and three-point share meet thresholds',['opponent positional 3PM leak','catch-and-shoot versus pull-up coverage fit']);
 }
 if(market==='PTS'){
 if(!p.shotMix||!['rim','paintNonRim','midrange','three'].every(k=>validRate(p.shotMix[k])))return fail('Reconciled shot location profile unavailable');
 const paint=p.shotMix.rim+p.shotMix.paintNonRim;
 const profile=paint>=.5?'paint-scorer':p.shotMix.three>=.4?'perimeter-scorer':p.shotMix.midrange>=.35?'midrange-scorer':null;
 if(!profile)return fail('No dominant shot-location archetype');
 return pass(profile,'Season shot location mix supports '+profile,['opponent matching shot-zone or play-type leak']);
 }
 if(market==='PRA'){
 const components=['PTS','REB','AST'].map(m=>({market:m,...screen(p,m)})).filter(x=>x.eligible);
 if(components.length<2)return fail('Fewer than two supported component roles');
 return {...pass('multi-stat','Multiple component roles supported',['opponent matching component leaks']),components};
 }
 return fail('Unsupported market');
}
module.exports={screen};
