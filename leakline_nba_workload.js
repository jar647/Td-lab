'use strict';
const finite=Number.isFinite;
const mean=a=>a.reduce((s,x)=>s+x,0)/a.length;
function build({playerRows,pregame,season,asOf}){
 const at=Date.parse(asOf);if(!Array.isArray(playerRows)||!Array.isArray(pregame?.teams)||!season||!finite(at))throw Error('Invalid workload inputs');
 const byTeam=new Map();
 for(const r of playerRows){
 if(r.season!==season||r.verified!==true||!r.source||!r.team||!r.playerId||!r.gameId||!finite(r.minutes)||r.minutes<=0||!finite(Date.parse(r.date))||Date.parse(r.date)>=at)continue;
 const k=JSON.stringify([r.team,String(r.playerId)]);if(!byTeam.has(k))byTeam.set(k,new Map());const g=byTeam.get(k);if(g.has(r.gameId))throw Error('Duplicate workload game');g.set(r.gameId,r);
 }
 const estimates=[],blocked=[];
 for(const team of pregame.teams){
 if(Date.parse(team.tipoff)<=at)continue;
 const rosterIds=new Set((team.rosterPlayers||[]).map(p=>String(p.playerId)));
 for(const [key,rows] of byTeam){
 const [code,id]=JSON.parse(key);if(code!==team.team)continue;
 const games=[...rows.values()].sort((a,b)=>Date.parse(b.date)-Date.parse(a.date)),last=games[0];
 const base={gameId:team.gameId,team:code,playerId:id,name:last.name,tipoff:team.tipoff};
 const injury=team.statuses?.find(s=>String(s.playerId)===id);
 if(!rosterIds.has(id)){blocked.push({...base,reason:'Current roster identity unavailable'});continue;}
 if(games.length<5){blocked.push({...base,reason:'Fewer than five same-team games'});continue;}
 if(!team.reportFresh||team.notSubmitted||team.unmatched?.length){blocked.push({...base,reason:'Injury report incomplete or stale'});continue;}
 if(injury&&['OUT','DOUBTFUL','QUESTIONABLE','DAY_TO_DAY'].includes(injury.status)){blocked.push({...base,reason:'Official status: '+injury.status});continue;}
 const recent=games.slice(0,5).map(r=>r.minutes),seasonMean=mean(games.map(r=>r.minutes)),recentMean=mean(recent);
 const sd=Math.sqrt(mean(recent.map(m=>(m-recentMean)**2)));
 const baseline=Math.min(48,Math.max(0,.7*recentMean+.3*seasonMean));
 const risks=[];
 if(sd>5)risks.push('Variable rotation minutes');
 if(at-Date.parse(last.date)>7*86400000)risks.push('No recent played game within seven days');
 if(team.backToBack||team.threeInFour)risks.push('Fatigue adjustment not yet estimated');
 if(!team.lineupConfirmed)risks.push('Starting lineup unconfirmed');
 if(!injury||injury.status!=='AVAILABLE')risks.push('Explicit game availability unconfirmed');
 estimates.push({...base,baselineMinutes:baseline,seasonMinutes:seasonMean,last5Minutes:recentMean,minuteStdDev:sd,stability:Math.max(0,1-sd/Math.max(recentMean,1)),sampleGames:games.length,injuryStatus:injury?.status??null,risks,method:'70% last-five played-game minutes / 30% same-team season minutes; baseline only',sources:[...new Set(games.map(g=>g.source))],contextVerified:false,recommendationReady:false});
 }
 }
 return {season,asOf,estimates,blocked,recommendationReady:false};
}
module.exports={build};
