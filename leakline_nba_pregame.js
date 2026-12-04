'use strict';
const names=['Atlanta Hawks','Boston Celtics','Brooklyn Nets','Charlotte Hornets','Chicago Bulls','Cleveland Cavaliers','Dallas Mavericks','Denver Nuggets','Detroit Pistons','Golden State Warriors','Houston Rockets','Indiana Pacers','LA Clippers','Los Angeles Lakers','Memphis Grizzlies','Miami Heat','Milwaukee Bucks','Minnesota Timberwolves','New Orleans Pelicans','New York Knicks','Oklahoma City Thunder','Orlando Magic','Philadelphia 76ers','Phoenix Suns','Portland Trail Blazers','Sacramento Kings','San Antonio Spurs','Toronto Raptors','Utah Jazz','Washington Wizards'];
const codes='ATL BOS BKN CHA CHI CLE DAL DEN DET GSW HOU IND LAC LAL MEM MIA MIL MIN NOP NYK OKC ORL PHI PHX POR SAC SAS TOR UTA WAS'.split(' ');
const norm=s=>String(s??'').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^a-z0-9]/g,'');
const teamCodes=new Map(names.map((n,i)=>[norm(n),codes[i]]));teamCodes.set(norm('Los Angeles Clippers'),'LAC');
const dateET=s=>{const t=Date.parse(s);return Number.isFinite(t)?new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(t)):null;};
const pair=g=>g.awayTeam?.teamTricode+'@'+g.homeTeam?.teamTricode;
function build({games,playerRows,report,rosters=[],dailyRosters=[],asOf}){
 const now=Date.parse(asOf);if(!Array.isArray(games)||!Array.isArray(playerRows)||!Number.isFinite(now))throw Error('Invalid pregame inputs');
 const stamp=Date.parse(report?.reportAt),retrieved=Date.parse(report?.retrievedAt);
 const fresh=Number.isFinite(stamp)&&Number.isFinite(retrieved)&&stamp<=retrieved&&retrieved<=now&&now-stamp<=3*3600000&&Array.isArray(report?.rows)&&Array.isArray(report?.notSubmitted)&&Array.isArray(report?.issues)&&report.issues.length===0&&/^https:\/\/(ak-static\.cms\.nba\.com|official\.nba\.com)\/referee\/injury\//.test(report.source||'');
 const upcoming=games.filter(g=>g.gameStatus===1&&Date.parse(g.gameDateTimeUTC)>now&&Date.parse(g.gameDateTimeUTC)<=now+36*3600000);
 const result=[];
 for(const g of upcoming){
 const tip=Date.parse(g.gameDateTimeUTC),date=dateET(g.gameDateTimeUTC),matchup=pair(g);
 for(const side of ['homeTeam','awayTeam']){
 const team=g[side]?.teamTricode;if(!codes.includes(team))continue;
 const historical=new Map();
 for(const p of playerRows.filter(p=>p.team===team&&p.verified===true&&p.playerId&&p.name&&Date.parse(p.date)<now).sort((a,b)=>Date.parse(b.date)-Date.parse(a.date))){
 if(!historical.has(p.playerId))historical.set(p.playerId,p);
 }
 const roster=rosters.find(r=>r.gameId===g.gameId&&r.team===team&&r.rosterListed===true&&Array.isArray(r.players)&&r.players.length&&r.source==='https://cdn.nba.com/static/json/liveData/boxscore/boxscore_'+g.gameId+'.json'&&Date.parse(r.retrievedAt)<=now&&now-Date.parse(r.retrievedAt)<=15*60000);
 const daily=dailyRosters.find(r=>String(r.teamId)===String(g[side]?.teamId)&&Array.isArray(r.players)&&r.players.length>=13&&r.players.length<=21&&new Set(r.players.map(p=>p.playerId)).size===r.players.length&&r.players.every(p=>p.playerId&&p.name)&&r.source?.startsWith('https://basketball-data.billmill.org/nba/stats/rosters_daily/')&&/^\d{4}-\d{2}-\d{2}$/.test(r.date)&&Date.parse(r.date)<=Date.parse(dateET(asOf))&&Date.parse(dateET(asOf))-Date.parse(r.date)<=86400000);
 const identity=roster?new Map(roster.players.map(p=>[p.playerId,p])):daily?new Map(daily.players.map(p=>[p.playerId,p])):historical;
 const rows=fresh?report.rows.filter(r=>r.gameDate===date&&r.matchup===matchup&&teamCodes.get(norm(r.team))===team):[];
 const notSubmitted=fresh&&report.notSubmitted.some(r=>r.gameDate===date&&r.matchup===matchup&&teamCodes.get(norm(r.team))===team);
 const statuses=[],unmatched=[];
 for(const r of rows){
 const parts=String(r.name).split(',');const playerName=parts.length===2?norm(parts[1]+' '+parts[0]):norm(r.name);
 const hits=[...identity.values()].filter(p=>norm(p.name)===playerName);
 if(hits.length!==1){unmatched.push({name:r.name,status:r.status});continue;}
 statuses.push({playerId:hits[0].playerId,name:hits[0].name,status:r.status,source:report.source,reportAt:report.reportAt,identityMethod:roster?'Official game roster name match':daily?'Daily NBA roster archive name match; game availability unconfirmed':'Historical team/player name match; current roster not confirmed'});
 }
 const previous=games.filter(x=>x.gameId!==g.gameId&&x.gameStatus===3&&Date.parse(x.gameDateTimeUTC)<tip&&[x.homeTeam?.teamTricode,x.awayTeam?.teamTricode].includes(team)).sort((a,b)=>Date.parse(b.gameDateTimeUTC)-Date.parse(a.gameDateTimeUTC));
 const d=dateET(g.gameDateTimeUTC),dayMs=86400000,dayN=Date.parse(d);
 const priorDays=previous.map(x=>(dayN-Date.parse(dateET(x.gameDateTimeUTC)))/dayMs);
 const backToBack=priorDays.includes(1),threeInFour=priorDays.filter(x=>x>=0&&x<=3).length>=2;
 result.push({gameId:g.gameId,team,matchup,tipoff:g.gameDateTimeUTC,reportFresh:fresh,notSubmitted,statuses,unmatched,rosterPlayers:roster?roster.players:daily?daily.players:[],rosterConfirmed:false,rosterListed:!!roster,dailyRosterListed:!!daily,dailyRosterDate:daily?.date??null,rosterSource:roster?.source??daily?.source??null,rosterRetrievedAt:roster?.retrievedAt??null,starterIds:roster?.starterIds??[],fiveStartersListed:roster?.fiveStartersListed===true,lineupConfirmed:false,availabilityComplete:false,backToBack,roadBackToBack:backToBack&&side==='awayTeam',threeInFour,restDays:priorDays.length?Math.max(0,priorDays[0]-1):null,scheduleEvidence:true,contextVerified:false});
 }}
 return {asOf,reportFresh:fresh,teams:result,dailyRosterTeams:result.filter(r=>r.dailyRosterListed).length,matchedStatuses:result.reduce((s,r)=>s+r.statuses.length,0),unmatchedStatuses:result.reduce((s,r)=>s+r.unmatched.length,0),recommendationReady:false};
}
module.exports={build};
