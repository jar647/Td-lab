'use strict';
const finite=Number.isFinite, day=86400000;
const dateET=t=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(t));
const gameKey=x=>String(x).padStart(10,'0');
const markets=['PTS','REB','AST','3PM','PRA'];
const stat=(r,m)=>m==='PRA'?['PTS','REB','AST'].every(k=>finite(r[k]))?r.PTS+r.REB+r.AST:NaN:r[m];
function estimate(exposed,control,market){
 if(!markets.includes(market)||exposed.length<5||control.length<5)return null;
 const all=[...exposed,...control];
 if(new Set(all.map(r=>r.gameId)).size!==all.length||all.some(r=>!finite(r.minutes)||r.minutes<=0||!finite(stat(r,market))||stat(r,market)<0||!r.source))return null;
 const sum=(rs,f)=>rs.reduce((s,r)=>s+f(r),0),mins=rs=>sum(rs,r=>r.minutes),rate=rs=>36*sum(rs,r=>stat(r,market))/mins(rs);
 const a=rate(exposed),b=rate(control);if(!(a>0&&b>0))return null;
 return {minutesDelta:mins(exposed)/exposed.length-mins(control)/control.length,rateMultiplier:a/b,sampleGames:Math.min(exposed.length,control.length),exposedGames:exposed.length,controlGames:control.length,exposedPer36:a,controlPer36:b,source:[...new Set(all.map(r=>r.source))],verified:false,method:'Observational same-team split, not causal; requires calibration and context validation'};
}
function build({games,playerRows,archiveInjuries=[],pregame,season,asOf}){
 const at=Date.parse(asOf);if(!finite(at)||!season||!Array.isArray(games)||!Array.isArray(playerRows)||!Array.isArray(pregame?.teams))throw Error('Invalid effects inputs');
 const completed=games.filter(g=>g.gameStatus===3&&finite(Date.parse(g.gameDateTimeUTC))&&Date.parse(g.gameDateTimeUTC)<at);
 const byGame=new Map(),byTeam=new Map(),fatigue=new Map();
 for(const g of completed){
 const id=gameKey(g.gameId);if(byGame.has(id))throw Error('Duplicate schedule game');byGame.set(id,g);
 for(const side of ['homeTeam','awayTeam']){const team=g[side]?.teamTricode;if(!team)continue;if(!byTeam.has(team))byTeam.set(team,[]);byTeam.get(team).push({id,date:Date.parse(g.gameDateTimeUTC),road:side==='awayTeam'});}
 }
 for(const [team,rs] of byTeam){
 rs.sort((a,b)=>a.date-b.date);
 for(let i=0;i<rs.length;i++){
 const g=rs[i],d=Date.parse(dateET(g.date)),prior=rs.slice(0,i).map(x=>(d-Date.parse(dateET(x.date)))/day);
 const b2b=prior.includes(1),three=prior.filter(n=>n>=1&&n<=3).length>=2;
 fatigue.set(team+':'+g.id,{backToBack:b2b,roadBackToBack:b2b&&g.road,threeInFour:three});
 }}
 const groups=new Map(),played=new Set();
 for(const r of playerRows){
 if(r.season!==season||r.verified!==true||!r.source||!r.team||!r.playerId||!byGame.has(gameKey(r.gameId))||!finite(Date.parse(r.date))||Date.parse(r.date)>=at||!finite(r.minutes)||r.minutes<=0)continue;
 const key=r.team+':'+r.playerId,gid=gameKey(r.gameId);
 if(!groups.has(key))groups.set(key,[]);
 if(played.has(key+':'+gid))throw Error('Duplicate player game');played.add(key+':'+gid);groups.get(key).push(r);
 }
 const latest=new Map();
 for(const r of archiveInjuries){
 const gid=gameKey(r.gameId),g=byGame.get(gid),t=Date.parse(r.reportAt);
 if(!g||r.archivedOfficialReport!==true||!r.source||!r.playerId||!r.teamId||!finite(t)||t>=Date.parse(g.gameDateTimeUTC)||t>=at||Date.parse(g.gameDateTimeUTC)-t>6*3600000)continue;
 const team=[g.homeTeam,g.awayTeam].find(x=>String(x?.teamId)===String(r.teamId))?.teamTricode;if(!team)continue;
 const k=team+':'+r.playerId+':'+gid,prev=latest.get(k);
 if(!prev||Date.parse(prev.reportAt)<t)latest.set(k,r);
 }
 const effects=[];
 for(const team of pregame.teams){
 const ids=new Set((team.rosterPlayers||[]).map(p=>String(p.playerId)));
 const out=(team.statuses||[]).filter(s=>s.status==='OUT'&&ids.has(String(s.playerId))&&s.source&&team.reportFresh&&!team.notSubmitted);
 const category=team.roadBackToBack?'roadBackToBack':team.backToBack?'backToBack':team.threeInFour?'threeInFour':null;
 for(const id of ids){
 const rs=groups.get(team.team+':'+id)||[];if(rs.length<10)continue;
 const base={gameId:team.gameId,team:team.team,playerId:id};
 for(const market of markets){
 if(category){
 const exposed=rs.filter(r=>{const f=fatigue.get(team.team+':'+gameKey(r.gameId));return f&&f[category]&&(category!=='backToBack'||!f.roadBackToBack);});
 const control=rs.filter(r=>{const f=fatigue.get(team.team+':'+gameKey(r.gameId));return f&&!f.backToBack&&!f.threeInFour;});
 const effect=estimate(exposed,control,market);if(effect)effects.push({...base,market,type:'fatigue',category,...effect});
 }
 for(const teammate of out){
 const other=String(teammate.playerId);if(other===id)continue;
 const k=team.team+':'+other+':';
 const exposed=rs.filter(r=>latest.get(k+gameKey(r.gameId))?.status==='OUT'&&!played.has(k+gameKey(r.gameId)));
 const control=rs.filter(r=>played.has(k+gameKey(r.gameId))&&latest.get(k+gameKey(r.gameId))?.status!=='OUT');
 const effect=estimate(exposed,control,market);if(effect)effects.push({...base,market,type:'teammate-out',teammateId:other,injurySource:teammate.source,...effect});
 }
 }
 }}
 return {season,asOf,effects,recommendationReady:false};
}
module.exports={build,estimate};
