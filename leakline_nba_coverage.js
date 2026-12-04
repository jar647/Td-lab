'use strict';
const TEAMS=new Set('ATL BOS BKN CHA CHI CLE DAL DEN DET GSW HOU IND LAC LAL MEM MIA MIL MIN NOP NYK OKC ORL PHI PHX POR SAC SAS TOR UTA WAS'.split(' '));
function analyze({games,defensiveGames,season,asOf}){
 const cutoff=Date.parse(asOf);
 if(!season||!Number.isFinite(cutoff)||!Array.isArray(games)||!Array.isArray(defensiveGames))throw Error('Invalid coverage inputs');
 const expected=new Map([...TEAMS].map(t=>[t,[]])),seen=new Set();
 for(const g of games){
 const date=Date.parse(g.gameDateTimeUTC);
 if(g.gameStatus!==3||!/^002/.test(g.gameId)||!Number.isFinite(date)||date>=cutoff)continue;
 if(seen.has(g.gameId))throw Error('Duplicate schedule game');seen.add(g.gameId);
 const teams=[g.homeTeam?.teamTricode,g.awayTeam?.teamTricode];
 if(teams[0]===teams[1]||teams.some(t=>!TEAMS.has(t)))throw Error('Invalid schedule teams');
 for(const t of teams)expected.get(t).push({id:g.gameId,date});
 }
 const actual=new Map([...TEAMS].map(t=>[t,new Set()]));
 for(const g of defensiveGames){
 if(g.season!==season||g.verified!==true||!actual.has(g.team))continue;
 if(!expected.get(g.team).some(e=>e.id===g.gameId))throw Error('Defensive game not in completed schedule');
 if(actual.get(g.team).has(g.gameId))throw Error('Duplicate team-game');
 actual.get(g.team).add(g.gameId);
 }
 const teams=[...expected].map(([team,entries])=>{
 const sorted=entries.sort((a,b)=>b.date-a.date),ids=actual.get(team);
 const missing=sorted.filter(g=>!ids.has(g.id)).map(g=>g.id);
 const recent=sorted.slice(0,15),recentMissing=recent.filter(g=>!ids.has(g.id)).map(g=>g.id);
 return {team,expected:sorted.length,covered:ids.size,missing,recentMissing,ready:sorted.length>=15&&missing.length===0};
 });
 return {season,asOf,scheduledCompleted:seen.size,coveredTeamGames:teams.reduce((s,t)=>s+t.covered,0),expectedTeamGames:teams.reduce((s,t)=>s+t.expected,0),readyTeams:teams.filter(t=>t.ready).length,leagueReady:teams.every(t=>t.ready),teams,method:'Full completed season and actual most recent 15 required; no substitution of older games for missing recent records'};
}
module.exports={analyze};
