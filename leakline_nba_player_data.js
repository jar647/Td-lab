(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.LeakLinePlayerData=api;})(globalThis,function(){
'use strict';
const markets=['PTS','REB','AST','3PM','PRA'],finite=Number.isFinite;
function derive(rows,{playerId,market,asOf,season,projectedMinutes}){
const cutoff=Date.parse(asOf);if(!Array.isArray(rows)||!markets.includes(market)||!finite(cutoff)||!finite(projectedMinutes)||projectedMinutes<=0||projectedMinutes>48||!season)return null;
const games=rows.filter(r=>r.playerId===playerId&&r.season===season&&r.verified===true&&r.source&&Date.parse(r.date)<cutoff&&finite(r.minutes)&&r.minutes>0).sort((a,b)=>Date.parse(b.date)-Date.parse(a.date));
if(games.length<5||new Set(games.map(g=>g.gameId)).size!==games.length||games.some(g=>!g.gameId))return null;
const stat=g=>market==='PRA'?g.PTS+g.REB+g.AST:g[market];
if(!games.every(g=>finite(stat(g))&&stat(g)>=0&&(market!=='PRA'||['PTS','REB','AST'].every(k=>finite(g[k])&&g[k]>=0))))return null;
const sum=(a,f)=>a.reduce((s,g)=>s+f(g),0),minutes=sum(games,g=>g.minutes),recent=games.slice(0,5),last5Minutes=sum(recent,g=>g.minutes)/recent.length;
const rate=36*sum(games,stat)/minutes;
const variance=sum(recent,g=>(g.minutes-last5Minutes)**2)/recent.length;
const stability=Math.max(0,Math.min(1,1-Math.sqrt(variance)/Math.max(last5Minutes,1)));
return {per36:rate,last5Minutes,minutes:projectedMinutes,stability,recentValues:recent.map(stat),sampleGames:games.length,source:[...new Set(games.map(g=>g.source))],sampleNote:'Season production per 36; last five minutes used only for role stability'};
}
return {derive};
});