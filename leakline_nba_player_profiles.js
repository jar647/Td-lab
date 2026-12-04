'use strict';
const finite=Number.isFinite;
const sum=(rows,fn)=>rows.reduce((n,r)=>n+fn(r),0);
const ratio=(rows,num,den,scale=1)=>{
 if(!rows.length||rows.some(r=>!finite(num(r))||num(r)<0||!finite(den(r))||den(r)<0))return null;
 const d=sum(rows,den);return d>0?scale*sum(rows,num)/d:null;
};
function build(rows,{season,asOf}){
 const cutoff=Date.parse(asOf);if(!season||!finite(cutoff)||!Array.isArray(rows))throw Error('Invalid profile inputs');
 const groups=new Map();
 for(const r of rows){
 if(r.season!==season||r.verified!==true||!r.source||!r.playerId||!r.team||!r.gameId||!finite(Date.parse(r.date))||Date.parse(r.date)>=cutoff||!finite(r.minutes)||r.minutes<=0)continue;
 const k=JSON.stringify([r.playerId,r.team]);if(!groups.has(k))groups.set(k,new Map());const g=groups.get(k);if(g.has(r.gameId))throw Error('Duplicate profile game');g.set(r.gameId,r);
 }
 const profiles=[];
 for(const g of groups.values()){
 const full=[...g.values()].sort((a,b)=>Date.parse(b.date)-Date.parse(a.date));if(full.length<5)continue;
 const last=full[0],minutes=sum(full,r=>r.minutes),recent=full.slice(0,5),l5=sum(recent,r=>r.minutes)/5;
 const fields={REB:r=>r.REB,AST:r=>r.AST,PTS:r=>r.PTS,'3PM':r=>r['3PM'],PRA:r=>r.PTS+r.REB+r.AST};
 const per36=Object.fromEntries(Object.entries(fields).map(([k,fn])=>[k,ratio(full,fn,r=>r.minutes,36)]));
 const rebPct=ratio(full,r=>r.REB,r=>r.proxy?.rebOpportunitiesEstimate,100);
 const astPct=ratio(full,r=>r.AST,r=>r.proxy?.assistOpportunitiesEstimate,100);
 const threeShare=ratio(full,r=>r.proxy?.threeAttempts,r=>r.proxy?.fga);
 const threeAttempts36=ratio(full,r=>r.proxy?.threeAttempts,r=>r.minutes,36);
 const fouls36=ratio(full,r=>r.proxy?.fouls,r=>r.minutes,36);
 const shots=full.filter(r=>r.proxy?.shotMix&&r.proxy.shotMix.unknown===0);
 const mix=shots.length===full.length?Object.fromEntries(['rim','paintNonRim','midrange','three'].map(k=>[k,ratio(shots,r=>r.proxy.shotMix[k],r=>r.proxy.shotMix.fga)])):null;
 profiles.push({playerId:last.playerId,name:last.name,team:last.team,position:last.position??null,positionMethod:last.positionMethod??null,season,asOf,sampleGames:full.length,minutes,seasonMinutes:minutes/full.length,last5Minutes:l5,per36,rebPct,astPct,threeShare,threeAttempts36,fouls36,shotMix:mix,shotSampleGames:shots.length,opponentMissedFGPerGame:ratio(full,r=>r.proxy?.opponentMissedFG,()=>1),ownMissedFGPerGame:ratio(full,r=>r.proxy?.ownMissedFG,()=>1),sources:[...new Set(full.map(r=>r.source))],method:'Season box-score opportunity estimates; reconciled PBP shot locations; recent minutes for role context only',trackingVerified:false});
 }
 return profiles;
}
module.exports={build};
