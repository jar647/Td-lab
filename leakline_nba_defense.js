(function(root,factory){const common=typeof module==='object'&&module.exports;const api=factory(common?require('./leakline_nba_engine'):root.LeakLineNBA);if(common)module.exports=api;else root.LeakLineDefense=api;})(globalThis,function(engine){
'use strict';
function rank(rows,{market,position,profile,asOf,season,regimes={}}){
 const cutoff=Date.parse(asOf);if(!Array.isArray(rows)||!regimes||typeof regimes!=='object'||!Number.isFinite(cutoff)||!engine.markets.includes(market)||!engine.positions.includes(position)||!profile)return null;
 const teams=new Map();
 for(const r of rows){if((season&&r.season!==season)||r.verified!==true||r.market!==market||r.position!==position||r.profile!==profile||!r.team||!r.gameId||!Number.isFinite(Date.parse(r.date))||Date.parse(r.date)>=cutoff)continue;
 if(!teams.has(r.team))teams.set(r.team,new Map());const games=teams.get(r.team);if(games.has(r.gameId))return null;games.set(r.gameId,r);}
 if(teams.size!==30)return null;
 const rates=[];
 for(const [team,games] of teams){const full=[...games.values()].sort((a,b)=>Date.parse(b.date)-Date.parse(a.date));
 if(full.length<15)return null;
 const regime=Object.prototype.hasOwnProperty.call(regimes,team)?regimes[team]:null;
 let sample=full, note='60% last 15 / 40% season, per 100 possessions';
 if(regime){
 const start=Date.parse(regime.effectiveAt);
 if(regime.verified!==true||!regime.source||!Number.isFinite(start)||start>=cutoff)return null;
 sample=full.filter(r=>Date.parse(r.date)>=start);
 if(sample.length<5)return null;
 note='60% last '+Math.min(15,sample.length)+' / 40% verified current regime ('+sample.length+' games), per 100 possessions; '+regime.source;
 }
 const allowed=engine.blend(sample.slice(0,15),sample);
 if(allowed===null)return null;
 rates.push({team,allowed,games:sample.length,blendNote:note,regimeAdjusted:!!regime});}
 const league=rates.reduce((s,r)=>s+r.allowed,0)/rates.length;if(!(league>0))return null;
 rates.sort((a,b)=>a.allowed-b.allowed);
 return rates.map(r=>({...r,league,rank:1+rates.filter(t=>t.allowed<r.allowed).length,leak:r.allowed/league-1}));
}
return {rank};
});