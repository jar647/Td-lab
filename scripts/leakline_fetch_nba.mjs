import {mkdir,writeFile} from 'node:fs/promises';
const base='https://cdn.nba.com/static/json/';
async function get(path){const url=base+path;const response=await fetch(url,{signal:AbortSignal.timeout(25000),headers:{accept:'application/json'}});if(!response.ok)throw Error(url+' HTTP '+response.status);return {url,data:await response.json()};}
function minutes(value){const m=/^PT(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(value||'');return m?Number(m[1]||0)+Number(m[2]||0)/60:NaN;}
const now=new Date(),year=now.getUTCFullYear()-(now.getUTCMonth()<9?1:0),season=year+'-'+String(year+1).slice(-2);
let schedule;
for(const path of ['staticData/scheduleLeagueV2.json','staticData/scheduleLeagueV2_1.json']){try{const s=await get(path);if(s.data.leagueSchedule?.seasonYear===season){schedule=s;break;}}catch(e){console.error(e.message);}}
if(!schedule)throw Error('Current-season official schedule unavailable: '+season);
const games=schedule.data.leagueSchedule.gameDates.flatMap(d=>d.games||[]);
const done=games.filter(g=>g.gameStatus===3&&/^002/.test(g.gameId)&&Number.isFinite(Date.parse(g.gameDateTimeUTC))&&Date.parse(g.gameDateTimeUTC)<now.getTime()).sort((a,b)=>Date.parse(b.gameDateTimeUTC)-Date.parse(a.gameDateTimeUTC));
const max=Number(process.env.LEAKLINE_GAME_LIMIT||2);if(!Number.isInteger(max)||max<1||max>1500)throw Error('Invalid game limit');
const logs=[],gameEvidence=[];
for(const g of done.slice(0,max)){
 const b=await get('liveData/boxscore/boxscore_'+g.gameId+'.json');const game=b.data.game;
 if(game?.gameId!==g.gameId||game.gameStatus!==3)throw Error('Unconfirmed completed boxscore: '+g.gameId);
 for(const team of [game.homeTeam,game.awayTeam]){
 if(!team?.teamTricode||!Array.isArray(team.players))throw Error('Invalid team boxscore');
 for(const p of team.players){if(p.played!=='1'&&p.played!==1&&p.played!==true)continue;
 const s=p.statistics||{},min=minutes(s.minutes);if(min===0)continue;
 const fields={PTS:s.points,REB:s.reboundsTotal,AST:s.assists,'3PM':s.threePointersMade};
 if(!p.personId||!Number.isFinite(min)||min<=0||Object.values(fields).some(v=>!Number.isFinite(v)||v<0))throw Error('Invalid played-player statistics: '+g.gameId);
 logs.push({playerId:String(p.personId),name:p.name,team:team.teamTricode,gameId:g.gameId,date:g.gameDateTimeUTC,season,minutes:min,...fields,verified:true,source:b.url});
 }}
 gameEvidence.push({gameId:g.gameId,source:b.url});
}
if(!logs.length)throw Error('No completed player records');
await mkdir('leakline-ingest',{recursive:true});
await writeFile('leakline-ingest/official-boxscores.json',JSON.stringify({asOf:now.toISOString(),season,scheduleSource:schedule.url,games:gameEvidence,playerRows:logs,coverage:{playerBoxscores:true,defensiveProfiles:false,tracking:false,injuryContext:false,bookQuotes:false}},null,2));
console.log('Official NBA source ingestion: '+gameEvidence.length+' games, '+logs.length+' player records; no recommendation snapshot published.');
