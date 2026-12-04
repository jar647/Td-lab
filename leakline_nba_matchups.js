'use strict';
const defense=require('./leakline_nba_defense');
const fit=require('./leakline_nba_fit');
const qualifies=d=>d&&d.leak>=.04&&(d.rank>=21||d.leak>=.06);
const zoneProfiles={'paint-scorer':'shot-zone-paint','midrange-scorer':'shot-zone-midrange','perimeter-scorer':'shot-zone-perimeter'};
function build({profiles,defenseRows,games,scheduleCoverage,season,asOf}){
 const cutoff=Date.parse(asOf);
 if(!Array.isArray(profiles)||!Array.isArray(defenseRows)||!Array.isArray(games)||!Number.isFinite(cutoff)||!season)throw Error('Invalid matchup input');
 if(scheduleCoverage?.leagueReady!==true||scheduleCoverage.season!==season||scheduleCoverage.asOf!==asOf)return {matches:[],passes:[],blocked:'Complete league defensive sample unavailable',recommendationReady:false};
 const ranks=new Map(),matches=[],passes=[];
 function leak(p,opponent,market,profile){
 const key=JSON.stringify([market,p.position,profile]);
 if(!ranks.has(key))ranks.set(key,defense.rank(defenseRows,{market,position:p.position,profile,season,asOf}));
 return ranks.get(key)?.find(x=>x.team===opponent)||null;
 }
 for(const g of games){
 const tip=Date.parse(g.gameDateTimeUTC);if(g.gameStatus!==1||!Number.isFinite(tip)||tip<=cutoff||tip>cutoff+36*3600000)continue;
 for(const [team,opponent] of [[g.homeTeam?.teamTricode,g.awayTeam?.teamTricode],[g.awayTeam?.teamTricode,g.homeTeam?.teamTricode]]){
 if(!team||!opponent||team===opponent)continue;
 for(const p of profiles.filter(x=>x.team===team&&x.season===season))for(const market of ['PTS','REB','AST','3PM','PRA']){
 const id=[g.gameId,p.playerId,market].join(':');
 const d=leak(p,opponent,market,'all');
 const reject=reason=>passes.push({id,reason});
 if(!qualifies(d)){reject(d?'Opponent lacks qualifying positional leak':'Opponent ranking unavailable');continue;}
 const role=fit.screen(p,market);if(!role.eligible){reject(role.reason);continue;}
 let detail=null,componentLeaks=[];
 if(market==='PTS'){
 detail=leak(p,opponent,'PTS',zoneProfiles[role.profile]);
 if(!qualifies(detail)){reject('Matching shot-zone weakness unavailable or insufficient');continue;}
 }
 if(market==='PRA'){
 componentLeaks=role.components.filter(c=>qualifies(leak(p,opponent,c.market,'all'))).map(c=>c.market);
 if(componentLeaks.length<2){reject('Fewer than two matching component leaks');continue;}
 }
 matches.push({id,gameId:g.gameId,tipoff:g.gameDateTimeUTC,playerId:p.playerId,name:p.name,team,opponent,market,position:p.position,role,defense:d,shotZoneDefense:detail,componentLeaks,proxyOnly:true,recommendationReady:false,remaining:['Current roster and lineup confirmation','Market-specific opportunity and scheme verification','Projected minutes and context','Sportsbook quote']});
 }
 }}
 return {matches,passes,blocked:null,recommendationReady:false};
}
module.exports={build};
