'use strict';
const positions=new Set(['PG','SG','SF','PF','C']);
const aliases={GS:'GSW',NY:'NYK',NO:'NOP',SA:'SAS',UTAH:'UTA',WSH:'WAS',BKN:'BKN',BK:'BKN'};
const team=s=>aliases[String(s).toUpperCase()]||String(s).toUpperCase();
const name=s=>String(s||'').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^a-z0-9]/g,'');
function matchEvent(game,scoreboard){
 const events=scoreboard?.events;if(!Array.isArray(events))throw Error('Missing ESPN events');
 const matches=events.filter(e=>{const c=e.competitions?.[0];if(!c||c.status?.type?.completed!==true)return false;
 return ['home','away'].every(side=>{const t=game[side+'Team'],x=c.competitors?.find(p=>p.homeAway===side);return x&&team(x.team?.abbreviation)===team(t.teamTricode)&&Number(x.score)===Number(t.score);});
 });
 return matches.length===1?String(matches[0].id):null;
}
function mapPositions(game,summary,eventId,source){
 if(String(summary?.header?.id)!==String(eventId)||!source||!Array.isArray(summary?.boxscore?.players))return {};
 const result={};
 for(const side of ['homeTeam','awayTeam']){
 const t=game[side],groups=summary.boxscore.players.filter(x=>team(x.team?.abbreviation)===team(t.teamTricode));
 if(groups.length!==1)continue;
 const athletes=groups[0].statistics?.flatMap(x=>x.athletes||[])||[];
 for(const p of t.players){
 const n=name(p.name||[p.firstName,p.familyName].filter(Boolean).join(' '));if(!n)continue;
 const found=athletes.filter(x=>name(x.athlete?.displayName||x.athlete?.fullName)===n);
 if(found.length!==1)continue;
 const a=found[0],pos=a.athlete?.position?.abbreviation;
 if(!positions.has(pos)||a.didNotPlay===true||a.active===false)continue;
 result[String(p.personId)]={gameId:game.gameId,position:pos,verified:true,source,method:'ESPN listed primary position proxy, not observed on-court assignment'};
 }
 }
 return result;
}
module.exports={matchEvent,mapPositions};
