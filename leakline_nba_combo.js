(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.LeakLineCombo=api;})(globalThis,function(){
'use strict';
function check(legs){
 const blocks=[],warnings=[];if(!Array.isArray(legs)||legs.length<2)return {allowed:false,blocks:['At least two legs required'],warnings};
 const ids=new Set();
 for(const l of legs){
 if(!l.id||!l.gameId||!l.result?.eligible||!Number.isFinite(l.odds)||Math.abs(l.odds)<100){blocks.push('Unverified or ineligible leg');continue;}
 if(ids.has(l.id))blocks.push('Duplicate leg');ids.add(l.id);
 if(l.odds< -135){warnings.push(l.id+': heavy juice');if(l.result.edge<.12)blocks.push(l.id+': heavy juice with thin projection edge');}
 }
 for(let i=0;i<legs.length;i++)for(let j=i+1;j<legs.length;j++){
 const a=legs[i],b=legs[j];if(a.gameId!==b.gameId)continue;
 if(!a.scriptVerified||!b.scriptVerified){warnings.push('Same-game script compatibility unverified');continue;}
 for(const [key,value] of Object.entries(a.script||{})){if(Object.hasOwn(b.script||{},key)&&b.script[key]!==value)blocks.push('Contradictory game script: '+key);}
 if(a.playerId&&a.playerId===b.playerId&&(a.market==='PRA'||b.market==='PRA'))warnings.push('Overlapping player production; correlation pricing required');
 }
 return {allowed:blocks.length===0,blocks:[...new Set(blocks)],warnings:[...new Set(warnings)]};
}
return {check};
});