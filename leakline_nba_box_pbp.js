'use strict';
const finite=Number.isFinite;
const positions=['PG','SG','SF','PF','C'];
function minutes(s){const m=/^PT(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(s||'');return m?Number(m[1]||0)+Number(m[2]||0)/60:NaN;}
const keys=['fieldGoalsAttempted','fieldGoalsMade','freeThrowsAttempted','reboundsOffensive','reboundsTotal','turnovers','assists','threePointersAttempted','threePointersMade','points'];
const valid=(s,ks)=>s&&ks.every(k=>finite(s[k])&&s[k]>=0);
function possessionEstimate(s){return valid(s,['fieldGoalsAttempted','freeThrowsAttempted','reboundsOffensive','turnovers'])?s.fieldGoalsAttempted+.44*s.freeThrowsAttempted-s.reboundsOffensive+s.turnovers:null;}
function build({game,actions,boxSource,pbpSource,date,season,positionMap={}}){
 if(!game?.gameId||game.gameStatus!==3||!boxSource||!pbpSource||!Array.isArray(actions)||!actions.length||!finite(Date.parse(date))||!season)throw Error('Missing completed-game evidence');
 const teams=[game.homeTeam,game.awayTeam];if(teams.some(t=>!t?.teamId||!t.teamTricode||!Array.isArray(t.players)||!valid(t.statistics,keys)))throw Error('Invalid team totals');
 const shots=new Map(),ids=new Set();
 for(const a of actions){
 if(a.isFieldGoal!==1&&a.isFieldGoal!==true)continue;
 if(!a.actionNumber||ids.has(a.actionNumber)||!a.personId||!['Made','Missed'].includes(a.shotResult)||!['2pt','3pt'].includes(a.actionType))throw Error('Invalid or duplicate PBP shot');
 ids.add(a.actionNumber);
 const k=String(a.personId),p=shots.get(k)||{fga:0,fgm:0,three:0,threeMade:0,rim:0,paintNonRim:0,midrange:0,unknown:0,rimMade:0,paintNonRimMade:0,midrangeMade:0};
 p.fga++;p.fgm+=Number(a.shotResult==='Made');
 if(a.actionType==='3pt'){p.three++;p.threeMade+=Number(a.shotResult==='Made');}
 else if(!finite(a.shotDistance)||a.shotDistance<0)p.unknown++;
 else {const zone=a.shotDistance<=4?'rim':a.shotDistance<=14?'paintNonRim':'midrange';p[zone]++;p[zone+'Made']+=Number(a.shotResult==='Made');}
 shots.set(k,p);
 }
 const playerRows=[],defensiveGames=[],boundedGames=[],zoneRows=[],issues=[];
 for(let i=0;i<2;i++){
 const team=teams[i],opp=teams[1-i],ts=team.statistics,os=opp.statistics;
 const played=team.players.filter(p=>['1',1,true].includes(p.played)&&minutes(p.statistics?.minutes)>0);
 const teamMinutes=played.reduce((n,p)=>n+minutes(p.statistics.minutes),0)/5;
 if(!finite(teamMinutes)||teamMinutes<47||teamMinutes>80)throw Error('Invalid team minutes');
 const poss=possessionEstimate(ts);
 if(!finite(poss)||poss<=0)throw Error('Invalid estimated possessions');
 const buckets=positions.map(position=>({position,profile:'all',PTS:0,REB:0,AST:0,'3PM':0,verified:true,source:boxSource}));
 let coverage=true,listedProxy=false,zoneCoverage=true;
 const unknown={PTS:0,REB:0,AST:0,'3PM':0};
 const zones=Object.fromEntries(positions.map(p=>[p,{paint:0,midrange:0,perimeter:0}]));
 for(const p of played){
 const s=p.statistics,m=minutes(s.minutes),id=String(p.personId);
 if(!p.personId||!valid(s,keys))throw Error('Invalid player box totals');
 const shot=shots.get(id)||{fga:0,fgm:0,three:0,threeMade:0,rim:0,paintNonRim:0,midrange:0,unknown:0,rimMade:0,paintNonRimMade:0,midrangeMade:0};
 const matched=shot.fga===s.fieldGoalsAttempted&&shot.fgm===s.fieldGoalsMade&&shot.three===s.threePointersAttempted&&shot.threeMade===s.threePointersMade;
 const rebDen=m*(ts.reboundsTotal+os.reboundsTotal),astDen=m/teamMinutes*ts.fieldGoalsMade-s.fieldGoalsMade;
 const listed=positionMap[id];const mapped=listed?.verified===true&&listed.source&&listed.gameId===game.gameId&&positions.includes(listed.position)?listed:null;
 const position=positions.includes(p.position)?p.position:mapped?.position;
 if(!position){coverage=false;unknown.PTS+=s.points;unknown.REB+=s.reboundsTotal;unknown.AST+=s.assists;unknown['3PM']+=s.threePointersMade;issues.push({id,gameId:game.gameId,reason:'No explicit five-position assignment'});}
 else {const b=buckets.find(x=>x.position===position);b.PTS+=s.points;b.REB+=s.reboundsTotal;b.AST+=s.assists;b['3PM']+=s.threePointersMade;if(mapped){b.source=[...new Set([].concat(b.source,mapped.source))];if(!positions.includes(p.position)&&mapped.method){listedProxy=true;b.positionMethod=mapped.method;}}}
 if(!matched||shot.unknown!==0||!position)zoneCoverage=false;
 else {zones[position].paint+=2*(shot.rimMade+shot.paintNonRimMade);zones[position].midrange+=2*shot.midrangeMade;zones[position].perimeter+=3*shot.threeMade;}
 if(!matched)issues.push({id,gameId:game.gameId,reason:'PBP shots do not reconcile with box score'});
 playerRows.push({playerId:id,name:p.name,team:team.teamTricode,gameId:game.gameId,date,season,minutes:m,position:position??null,positionMethod:positions.includes(p.position)?'NBA listed position':mapped?.method||null,PTS:s.points,REB:s.reboundsTotal,AST:s.assists,'3PM':s.threePointersMade,verified:true,source:boxSource,proxy:{method:'box-score estimated opportunity rates, not tracking',fga:s.fieldGoalsAttempted,threeAttempts:s.threePointersAttempted,rebOpportunitiesEstimate:rebDen/teamMinutes,assistOpportunitiesEstimate:astDen>0?astDen:null,fouls:Number.isFinite(s.foulsPersonal)?s.foulsPersonal:null,rebPct:rebDen>0?100*s.reboundsTotal*teamMinutes/rebDen:null,astPct:astDen>0?100*s.assists/astDen:null,threeAttempts36:36*s.threePointersAttempted/m,threeShare:s.fieldGoalsAttempted>0?s.threePointersAttempted/s.fieldGoalsAttempted:null,opponentMissedFG:os.fieldGoalsAttempted-os.fieldGoalsMade,ownMissedFG:ts.fieldGoalsAttempted-ts.fieldGoalsMade,shotMix:matched?shot:null,pbpSource:matched?pbpSource:null}});
 }
 if(coverage&&zoneCoverage)for(const position of positions)for(const [zone,allowed] of Object.entries(zones[position]))zoneRows.push({team:opp.teamTricode,gameId:game.gameId,date,season,position,profile:'shot-zone-'+zone,market:'PTS',allowed,possessions:poss,verified:true,source:[boxSource,pbpSource],positionMethod:'Listed positions',possessionMethod:'Estimated possessions; field-goal points only, no free throws'});
 boundedGames.push({team:opp.teamTricode,gameId:game.gameId,date,season,verified:true,source:boxSource,possessions:poss,buckets,unknown,positionMethod:'Known listed-position totals plus unassigned-player bounds'});
 if(coverage)defensiveGames.push({team:opp.teamTricode,gameId:game.gameId,date,season,verified:true,source:boxSource,possessions:poss,possessionSource:boxSource,possessionMethod:'estimated FGA + .44 FTA - OREB + TOV',positionMethod:listedProxy?'Listed primary-position proxy; not on-court matchup tracking':'Source-listed positions',buckets});
 }
 return {playerRows,defensiveGames,boundedGames,zoneRows,issues};
}
module.exports={build,possessionEstimate};
