'use strict';
const engine=require('./leakline_nba_engine');
const fit=require('./leakline_nba_fit');
const playerData=require('./leakline_nba_player_data');
const key=(g,t,p)=>JSON.stringify([String(g),t,String(p)]);
const finite=Number.isFinite;
function build({season,asOf,playerRows,profiles,pregame,workload,matchups,historicalEffects,scheduleCoverage}){
 const now=Date.parse(asOf);
 if(!season||!finite(now)||!Array.isArray(playerRows)||!Array.isArray(profiles)||!Array.isArray(workload?.estimates)||!Array.isArray(pregame?.teams)||!Array.isArray(matchups?.matches)||!Array.isArray(historicalEffects?.effects))throw Error('Invalid research snapshot');
 const pIndex=new Map(profiles.filter(p=>p.season===season&&Date.parse(p.asOf)<=now).map(p=>[JSON.stringify([p.team,String(p.playerId)]),p]));
 const teamIndex=new Map(pregame.teams.map(t=>[JSON.stringify([String(t.gameId),t.team]),t]));
 const matchIndex=new Map(matchups.matches.map(m=>[key(m.gameId,m.team,m.playerId)+':'+m.market,m]));
 const research=[],passes=[];
 const leagueReady=scheduleCoverage?.leagueReady===true&&scheduleCoverage.season===season&&Date.parse(scheduleCoverage.asOf)<=now;
 for(const w of workload.estimates){
 const tip=Date.parse(w.tipoff);
 if(!finite(tip)||tip<=now)continue;
 const p=pIndex.get(JSON.stringify([w.team,String(w.playerId)])),team=teamIndex.get(JSON.stringify([String(w.gameId),w.team]));
 if(!p||!team||!finite(w.baselineMinutes)||w.baselineMinutes<=0||w.baselineMinutes>48)continue;
 for(const market of engine.markets){
 const id=[w.gameId,w.playerId,market].join(':');
 const role=fit.screen(p,market);
 const d=playerData.derive(playerRows.filter(r=>r.team===w.team),{playerId:w.playerId,market,asOf,season,projectedMinutes:w.baselineMinutes});
 if(!d||!role.eligible){passes.push({id,reason:!d?'Missing same-team season production':role.reason});continue;}
 const match=leagueReady?matchIndex.get(key(w.gameId,w.team,w.playerId)+':'+market):null;
 const baseline=d.minutes*d.per36/36;
 const leak=match?.defense?.leak;
 const blockers=[];
 if(!leagueReady)blockers.push('Complete league defense coverage unavailable');
 else if(!match)blockers.push('No supported opponent leak or archetype match');
 if(!team.lineupConfirmed)blockers.push('Starting lineup not confirmed');
 if(!team.availabilityComplete)blockers.push('Game availability not fully verified');
 if(w.contextVerified!==true)blockers.push('Workload adjustments not verified');
 const observedEffects=historicalEffects.effects.filter(e=>String(e.gameId)===String(w.gameId)&&e.team===w.team&&String(e.playerId)===String(w.playerId)&&e.market===market);
 if(observedEffects.some(e=>e.verified!==true))blockers.push('Observed injury/fatigue splits not calibrated');
 if(market==='AST'||market==='3PM'||(market==='REB'&&!['PF','C'].includes(p.position))||market==='PRA')blockers.push('Market-specific opportunity or scheme verification required');
 blockers.push('Validated context-adjusted model and current sportsbook quote required');
 research.push({id,gameId:w.gameId,tipoff:w.tipoff,playerId:w.playerId,name:w.name,team:w.team,opponent:match?.opponent??null,market,position:p.position,role:role.profile,roleReason:role.reason,baselineMinutes:d.minutes,per36:d.per36,baselineProjection:baseline,matchupProjection:finite(leak)?baseline*(1+leak):null,defense:match?.defense??null,shotZoneDefense:match?.shotZoneDefense??null,recent:engine.summarize(d.recentValues),last5Minutes:d.last5Minutes,observedEffects,risks:w.risks||[],blockers,verified:false,recommendationReady:false});
 }
 }
 return {schemaVersion:1,season,asOf,verified:false,candidates:[],defenseRows:[],research,passes,coverage:{leagueReady,coveredTeamGames:scheduleCoverage?.coveredTeamGames??0,expectedTeamGames:scheduleCoverage?.expectedTeamGames??0},blocked:'Research only: verified recommendation inputs incomplete',recommendationReady:false};
}
module.exports={build};
