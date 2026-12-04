'use strict';
const engine=require('./leakline_nba_engine');
const teams='ATL BOS BKN CHA CHI CLE DAL DEN DET GSW HOU IND LAC LAL MEM MIA MIL MIN NOP NYK OKC ORL PHI PHX POR SAC SAS TOR UTA WAS'.split(' ');
const value=(r,m)=>m==='PRA'?r.PTS+r.REB+r.AST:r[m];
const valid=r=>r&&['PTS','REB','AST','3PM'].every(k=>Number.isFinite(r[k])&&r[k]>=0);
function build({games,boundedGames,season,asOf}){
 const cutoff=Date.parse(asOf);
 if(!season||!Number.isFinite(cutoff)||!Array.isArray(games)||!Array.isArray(boundedGames))throw Error('Invalid bound inputs');
 const expected=new Map(teams.map(t=>[t,new Map()])),actual=new Map(teams.map(t=>[t,new Map()]));
 for(const g of games){
 const t=Date.parse(g.gameDateTimeUTC);if(g.gameStatus!==3||!/^002/.test(g.gameId)||!Number.isFinite(t)||t>=cutoff)continue;
 for(const team of [g.homeTeam?.teamTricode,g.awayTeam?.teamTricode]){
 if(!expected.has(team)||expected.get(team).has(g.gameId))throw Error('Invalid or duplicate scheduled team-game');
 expected.get(team).set(g.gameId,t);
 }}
 for(const g of boundedGames){
 if(g.season!==season||g.verified!==true||!g.source||!Number.isFinite(g.possessions)||g.possessions<=0||!valid(g.unknown)||!Array.isArray(g.buckets)||g.buckets.length!==5||!engine.positions.every(p=>g.buckets.filter(b=>b.position===p&&valid(b)).length===1))continue;
 if(!expected.get(g.team)?.has(g.gameId)||Date.parse(g.date)!==expected.get(g.team).get(g.gameId))throw Error('Unmatched bounded team-game');
 if(actual.get(g.team).has(g.gameId))throw Error('Duplicate bounded team-game');
 actual.get(g.team).set(g.gameId,g);
 }
 const missing=teams.flatMap(team=>[...expected.get(team).keys()].filter(id=>!actual.get(team).has(id)).map(gameId=>({team,gameId})));
 if(missing.length||teams.some(t=>expected.get(t).size<15))return {season,asOf,rows:[],missing,blocked:'Complete box-score schedule and minimum 15 games required',recommendationReady:false};
 const rows=[];
 for(const position of engine.positions)for(const market of engine.markets){
 const rates=teams.map(team=>{
 const sample=[...actual.get(team).values()].sort((a,b)=>Date.parse(b.date)-Date.parse(a.date));
 const per=(rs,upper)=>engine.per100(rs.map(g=>({possessions:g.possessions,allowed:value(g.buckets.find(b=>b.position===position),market)+(upper?value(g.unknown,market):0)})));
 const blend=upper=>.6*per(sample.slice(0,15),upper)+.4*per(sample,upper);
 return {team,lower:blend(false),upper:blend(true),games:sample.length,uncertainGames:sample.filter(g=>value(g.unknown,market)>0).length};
 });
 for(const r of rates){
 const others=rates.filter(t=>t.team!==r.team);
 // The team's own value is part of the league mean; preserve that dependence.
 const leagueAtLower=(r.lower+others.reduce((n,t)=>n+t.upper,0))/30;
 const leagueAtUpper=(r.upper+others.reduce((n,t)=>n+t.lower,0))/30;
 const leakLower=leagueAtLower>0?r.lower/leagueAtLower-1:null;
 const leakUpper=leagueAtUpper>0?r.upper/leagueAtUpper-1:null;
 const rankLower=1+others.filter(t=>t.upper<r.lower).length;
 const rankUpper=1+others.filter(t=>t.lower<r.upper).length;
 const robustLeak=Number.isFinite(leakLower)&&leakLower>=.04&&(rankLower>=21||leakLower>=.06);
 rows.push({...r,position,market,rankLower,rankUpper,leakLower,leakUpper,robustLeak,recommendationReady:false});
 }
 }
 return {season,asOf,rows,missing,blocked:null,robustLeaks:rows.filter(r=>r.robustLeak).length,method:'Worst-case unassigned-player totals allocated to each position separately; complete schedule; primary-position proxy, not actual defender assignment; diagnostics only',recommendationReady:false};
}
module.exports={build};
