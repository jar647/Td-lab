/* LeakLine NBA: independent scoring kernel. Inputs must be verified by the data adapter. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.LeakLineNBA=api;})(globalThis,function(){
'use strict';
const finite=Number.isFinite, clamp=(x,a,b)=>Math.min(b,Math.max(a,x));
const markets=['PTS','REB','AST','3PM','PRA'],positions=['PG','SG','SF','PF','C'];
function summarize(values){if(!Array.isArray(values)||!values.length||!values.every(x=>finite(x)&&x>=0))return null;const a=[...values].sort((x,y)=>x-y),m=Math.floor(a.length/2);return {values:[...values],mean:a.reduce((s,x)=>s+x,0)/a.length,median:a.length%2?a[m]:(a[m-1]+a[m])/2};}
function per100(rows){if(!Array.isArray(rows)||!rows.length||!rows.every(r=>finite(r.allowed)&&r.allowed>=0&&finite(r.possessions)&&r.possessions>0))return null;return 100*rows.reduce((s,r)=>s+r.allowed,0)/rows.reduce((s,r)=>s+r.possessions,0);}
function blend(recent,season){const a=per100(recent),b=per100(season);return a===null||b===null?null:.6*a+.4*b;}
function evaluate(x){
 const fail=reason=>({score:0,tier:'HIDE / DO NOT PLAY',eligible:false,reason});
 if(!x||!markets.includes(x.market)||!positions.includes(x.position)||x.verified!==true)return fail('Verified matchup inputs unavailable');
 const {allowed,league,rank,minutes,per36,line,odds}=x;
 if(![allowed,league,rank,minutes,per36,line,odds].every(finite)||allowed<0||league<=0||rank<1||rank>30||minutes<=0||per36<0||line<=0||Math.abs(odds)<100)return fail('Missing or invalid verified inputs or sportsbook quote');
 const leak=allowed/league-1;
 if(!(rank>=21||leak>=.06))return fail('No qualifying opponent leak');
 if(x.archetypeVerified!==true||x.profileMatch!==true)return fail('No verified archetype exploiter');
 if(minutes<24&&x.confirmedInjuryMinutes!==true)return fail('Minutes floor');
 if(x.market==='REB'&&(x.big===true?!(x.rebPct>=14||per36>=10.5)||x.perimeterOnly===true:x.reboundChancesVerified!==true))return fail('Rebounding role not supported');
 if(x.market==='3PM'&&!(x.threeAttempts36>=6&&x.threeShare>=.4))return fail('Three-point volume insufficient');
 if(x.market==='AST'&&!(x.astPct>=22&&x.creationVerified===true))return fail('Creation role insufficient');
 if(x.market==='PRA'&&x.comboFitVerified!==true)return fail('Combination role not supported');
 if(!finite(x.fit)||x.fit<0||x.fit>1||!finite(x.stability)||x.stability<0||x.stability>1)return fail('Role evidence unavailable');
 if(x.contextVerified!==true)return fail('Situational inputs unavailable');
 const blowout=finite(x.spread)&&Math.abs(x.spread)>=11.5;
 const trim=blowout?clamp(x.blowoutMinuteTrim??2,1,4):0;
 const projectedMinutes=Math.max(0,minutes-trim);
 const projection=projectedMinutes/36*per36*(1+leak),edge=(projection-line)/line;
 const leakPoints=clamp(15+(leak-.04)/.11*25,0,40);
 const fitPoints=20*x.fit+5*x.stability+10*clamp(projectedMinutes/30,0,1);
 const valuePoints=clamp(edge/.20*25,0,25);
 const penalties=(blowout?clamp(6+(Math.abs(x.spread)-11.5),6,10):0)+(x.fouls36>=3.4&&x.paintRisk===true?5:0)+(odds< -135&&edge<.12?5:0);
 let score=Math.round(clamp(leakPoints+fitPoints+valuePoints-penalties,0,100));
 if(leak<.04)score=Math.min(score,64);
 if(edge<=0)score=Math.min(score,64);
 const tier=score>=88?'BEST SINGLE':score>=75?'STRONG LEAN':score>=60?'PASS / NEUTRAL':'HIDE / DO NOT PLAY';
 return {score,tier,eligible:score>=75,leak,projection,edge,projectedMinutes,breakdown:{leak:leakPoints,fit:fitPoints,value:valuePoints,penalties},recent:summarize(x.recentValues)};
}
return {markets,positions,summarize,per100,blend,evaluate};
});
