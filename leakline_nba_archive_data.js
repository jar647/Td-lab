'use strict';
const positions=new Set(['PG','SG','SF','PF','C']);
const statuses=new Set(['OUT','DOUBTFUL','QUESTIONABLE','PROBABLE','AVAILABLE']);
const day=s=>{const t=Date.parse(s);return Number.isFinite(t)?new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(t)):null;};
function index(archive,season,asOf){
 if(!archive||archive.season!==season||!Number.isFinite(Date.parse(archive.asOf))||Date.parse(archive.asOf)>Date.parse(asOf)+60000||!Array.isArray(archive.positions)||!Array.isArray(archive.injuries))throw Error('Invalid archive envelope');
 const byPlayer=new Map(),rosterByPlayer=new Map(),injuries=new Map(),seen=new Set();
 for(const r of archive.positions){
 if(!r.playerId||!r.teamId||!positions.has(r.position)||!/^\d{4}-\d{2}-\d{2}$/.test(r.date)||!r.source?.startsWith('https://basketball-data.billmill.org/nba/'))continue;
 const k=String(r.playerId)+':'+String(r.teamId),tag=k+':'+r.date;
 if(seen.has(tag))throw Error('Duplicate archive position record');seen.add(tag);
 if(!byPlayer.has(k))byPlayer.set(k,[]);byPlayer.get(k).push(r);
 }
 for(const rows of byPlayer.values())rows.sort((a,b)=>b.date.localeCompare(a.date));
 const rosterSeen=new Set();
 for(const r of archive.rosterPositions??[]){
 if(!r.playerId||!r.teamId||!positions.has(r.position)||!/^\d{4}-\d{2}-\d{2}$/.test(r.date)||!r.source?.startsWith('https://basketball-data.billmill.org/nba/stats/rosters_daily/'))continue;
 const k=String(r.playerId)+':'+String(r.teamId),tag=k+':'+r.date;
 if(rosterSeen.has(tag))throw Error('Duplicate roster position record');rosterSeen.add(tag);
 if(!rosterByPlayer.has(k))rosterByPlayer.set(k,[]);rosterByPlayer.get(k).push(r);
 }
 for(const rows of rosterByPlayer.values())rows.sort((a,b)=>b.date.localeCompare(a.date));
 for(const r of archive.injuries){
 if(!r.gameId||!r.playerId||!r.teamId||!statuses.has(r.status)||r.archivedOfficialReport!==true||!Number.isFinite(Date.parse(r.reportAt))||Date.parse(r.reportAt)>Date.parse(archive.asOf)||!r.source?.startsWith('https://basketball-data.billmill.org/nba/'))continue;
 const k=String(r.gameId).padStart(10,'0')+':'+String(r.playerId)+':'+String(r.teamId);
 if(!injuries.has(k))injuries.set(k,[]);injuries.get(k).push(r);
 }
 for(const rows of injuries.values())rows.sort((a,b)=>Date.parse(b.reportAt)-Date.parse(a.reportAt));
 return {
 positionsFor(game,date){
 const d=day(date),out={};if(!d)return out;
 for(const team of [game.homeTeam,game.awayTeam])for(const p of team.players||[]){
 const k=String(p.personId)+':'+String(team.teamId),valid=x=>x.date<d&&Date.parse(d)-Date.parse(x.date)<=14*86400000;
 const r=(byPlayer.get(k)||[]).find(valid)??(rosterByPlayer.get(k)||[]).find(valid);
 if(r)out[String(p.personId)]={gameId:game.gameId,position:r.position,verified:true,source:r.source,method:'Prior-date archived listed position proxy ('+r.date+'); not on-court tracking'};
 }return out;
 },
 injuryFor({gameId,playerId,teamId,asOf,tipoff,maxAgeMs=6*3600000}){
 const t=Math.min(Date.parse(asOf),Date.parse(tipoff));if(!Number.isFinite(t)||!Number.isFinite(maxAgeMs)||maxAgeMs<=0)return null;
 const r=(injuries.get(String(gameId).padStart(10,'0')+':'+String(playerId)+':'+String(teamId))||[]).find(x=>Date.parse(x.reportAt)<=t);
 if(!r||t-Date.parse(r.reportAt)>maxAgeMs)return null;
 return {...r,archiveOnly:true,confirmedLineup:false};
 }
 };
}
module.exports={index};
