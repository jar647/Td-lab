'use strict';
function normalize(payload,{scheduled,source,retrievedAt}){
 const game=payload?.game,at=Date.parse(retrievedAt),tip=Date.parse(scheduled?.gameDateTimeUTC);
 if(!game||!scheduled?.gameId||game.gameId!==scheduled.gameId||game.gameStatus!==1||!Number.isFinite(at)||!Number.isFinite(tip)||at>=tip||source!=='https://cdn.nba.com/static/json/liveData/boxscore/boxscore_'+scheduled.gameId+'.json')throw Error('Not a verified upcoming-game box score');
 const result=[];
 for(const side of ['homeTeam','awayTeam']){
 const t=game[side],expected=scheduled[side];
 if(!t?.teamId||String(t.teamId)!==String(expected?.teamId)||t.teamTricode!==expected.teamTricode||!Array.isArray(t.players)||!t.players.length)throw Error('Incomplete upcoming-game roster');
 const seen=new Set(),players=[];
 for(const p of t.players){
 const playerId=String(p.personId??''),name=p.name||[p.firstName,p.familyName].filter(Boolean).join(' ');
 if(!playerId||!name||seen.has(playerId))throw Error('Invalid or duplicate roster player');seen.add(playerId);
 players.push({playerId,name,team:t.teamTricode,listedStatus:typeof p.status==='string'?p.status:null,starterListed:['1',1,true].includes(p.starter),position:p.position||null});
 }
 const starterIds=players.filter(p=>p.starterListed).map(p=>p.playerId);
 result.push({gameId:game.gameId,team:t.teamTricode,retrievedAt,tipoff:scheduled.gameDateTimeUTC,source,players,rosterListed:true,starterIds:starterIds.length===5?starterIds:[],fiveStartersListed:starterIds.length===5,lineupConfirmed:false,availabilityComplete:false});
 }
 return result;
}
module.exports={normalize};
