(function(root,factory){const common=typeof module==='object'&&module.exports;const api=factory(common?require('./leakline_nba_engine'):root.LeakLineNBA);if(common)module.exports=api;else root.LeakLineDefense=api;})(globalThis,function(engine){
'use strict';
function rank(rows,{market,position,profile,asOf}){
 const cutoff=Date.parse(asOf);if(!Number.isFinite(cutoff)||!engine.markets.includes(market)||!engine.positions.includes(position)||!profile)return null;
 const teams=new Map();
 for(const r of rows){if(r.verified!==true||r.market!==market||r.position!==position||r.profile!==profile||!r.team||!r.gameId||!Number.isFinite(Date.parse(r.date))||Date.parse(r.date)>=cutoff)continue;
 if(!teams.has(r.team))teams.set(r.team,new Map());const games=teams.get(r.team);if(games.has(r.gameId))return null;games.set(r.gameId,r);}
 if(teams.size!==30)return null;
 const rates=[];
 for(const [team,games] of teams){const season=[...games.values()].sort((a,b)=>Date.parse(b.date)-Date.parse(a.date));if(season.length<15)return null;const allowed=engine.blend(season.slice(0,15),season);if(allowed===null)return null;rates.push({team,allowed,games:season.length});}
 const league=rates.reduce((s,r)=>s+r.allowed,0)/rates.length;if(!(league>0))return null;
 rates.sort((a,b)=>a.allowed-b.allowed);
 return rates.map(r=>({...r,league,rank:1+rates.filter(t=>t.allowed<r.allowed).length,leak:r.allowed/league-1,blendNote:'60% last 15 / 40% supplied season, per 100 possessions'}));
}
return {rank};
});