'use strict';
const engine=require('./leakline_nba_engine');
const defense=require('./leakline_nba_defense');
const bounds=require('./leakline_nba_defense_bounds');
const profiles=require('./leakline_nba_player_profiles');
const fit=require('./leakline_nba_fit');
const finite=Number.isFinite;
const formatter=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'});
const day=t=>formatter.format(new Date(t));
const mean=a=>a.reduce((s,v)=>s+v,0)/a.length;
const actual=(r,m)=>m==='PRA'?['PTS','REB','AST'].every(k=>finite(r[k])&&r[k]>=0)?r.PTS+r.REB+r.AST:NaN:r[m];
function summarize(rows){
 if(!rows.length)return {n:0,baselineMAE:null,baselineBias:null,matchupMAE:null,matchupBias:null};
 const paired=rows.filter(r=>finite(r.matchupProjection));
 const metric=(a,k,abs)=>a.length?mean(a.map(r=>abs?Math.abs(r[k]-r.actual):r[k]-r.actual)):null;
 return {n:rows.length,baselineMAE:metric(rows,'baselineProjection',true),baselineBias:metric(rows,'baselineProjection',false),pairedN:paired.length,pairedBaselineMAE:metric(paired,'baselineProjection',true),matchupMAE:metric(paired,'matchupProjection',true),matchupBias:metric(paired,'matchupProjection',false)};
}
function build({games,playerRows,defenseRows,boundedGames=[],season,asOf}){
 const now=Date.parse(asOf);if(!season||!finite(now)||![games,playerRows,defenseRows,boundedGames].every(Array.isArray))throw Error('Invalid backtest inputs');
 const completed=games.filter(g=>g.gameStatus===3&&/^002/.test(g.gameId)&&finite(Date.parse(g.gameDateTimeUTC))&&Date.parse(g.gameDateTimeUTC)<now);
 const gameIndex=new Map(completed.map(g=>[g.gameId,g]));if(gameIndex.size!==completed.length)throw Error('Duplicate backtest game');
 const eligible=playerRows.filter(r=>r.season===season&&r.verified===true&&r.source&&r.playerId&&gameIndex.has(r.gameId)&&finite(r.minutes)&&r.minutes>0&&finite(Date.parse(r.date))&&Date.parse(r.date)===Date.parse(gameIndex.get(r.gameId).gameDateTimeUTC));
 const ids=new Set();for(const r of eligible){const k=JSON.stringify([r.gameId,r.playerId]);if(ids.has(k))throw Error('Duplicate backtest player game');ids.add(k);}
 const gameDays=new Map(completed.map(g=>[g.gameId,day(g.gameDateTimeUTC)]));
 const byDay=new Map(),defenseByDay=new Map();
 for(const r of eligible){const d=gameDays.get(r.gameId);if(!byDay.has(d))byDay.set(d,[]);byDay.get(d).push(r);}
 for(const r of defenseRows){if(!gameIndex.has(r.gameId)||Date.parse(r.date)!==Date.parse(gameIndex.get(r.gameId).gameDateTimeUTC))continue;const d=gameDays.get(r.gameId);if(!defenseByDay.has(d))defenseByDay.set(d,[]);defenseByDay.get(d).push(r);}
 const dates=[...new Set([...byDay.keys(),...defenseByDay.keys()])].sort(),predictions=[],past=[],priorDefense=[];
 for(const d of dates){
 const targets=byDay.get(d)||[],todayDefense=defenseByDay.get(d)||[];
 if(!past.length||!targets.length){past.push(...targets);priorDefense.push(...todayDefense);continue;}
 const cutoff=new Date(Math.min(...targets.map(r=>Date.parse(r.date)))).toISOString();
 const priorProfiles=profiles.build(past,{season,asOf:cutoff});
 const priorGames=completed.filter(g=>gameDays.get(g.gameId)<d);
 const priorIds=new Set(priorGames.map(g=>g.gameId));
 const bounded=boundedGames.length?bounds.build({games:priorGames,boundedGames:boundedGames.filter(g=>priorIds.has(g.gameId)),season,asOf:cutoff}).rows:[];
 const boundedIndex=new Map(bounded.map(r=>[JSON.stringify([r.team,r.position,r.market]),r]));
 const index=new Map(priorProfiles.map(p=>[JSON.stringify([p.team,String(p.playerId)]),p])),rankCache=new Map();
 const getRank=(p,opp,m,profile)=>{
 const k=JSON.stringify([m,p.position,profile]);if(!rankCache.has(k))rankCache.set(k,defense.rank(priorDefense,{market:m,position:p.position,profile,season,asOf:cutoff}));
 return rankCache.get(k)?.find(r=>r.team===opp)||null;
 };
 const leakOK=r=>r&&r.leak>=.04&&(r.rank>=21||r.leak>=.06);
 for(const target of targets){
 const p=index.get(JSON.stringify([target.team,String(target.playerId)]));if(!p)continue;
 const g=gameIndex.get(target.gameId),home=g.homeTeam?.teamTricode,away=g.awayTeam?.teamTricode,opp=target.team===home?away:target.team===away?home:null;
 if(!opp)continue;
 const minutes=Math.min(48,.7*p.last5Minutes+.3*p.seasonMinutes);
 for(const market of engine.markets){
 const role=fit.screen(p,market),y=actual(target,market),rate=p.per36[market];
 if(!role.eligible||!finite(y)||y<0||!finite(rate)||rate<0)continue;
 const baseline=minutes*rate/36,dRank=getRank(p,opp,market,'all');
 let match=leakOK(dRank);
 if(match&&market==='PTS'){const zones={'paint-scorer':'paint','midrange-scorer':'midrange','perimeter-scorer':'perimeter'};match=leakOK(getRank(p,opp,'PTS','shot-zone-'+zones[role.profile]));}
 if(match&&market==='PRA')match=role.components.filter(c=>leakOK(getRank(p,opp,c.market,'all'))).length>=2;
 const interval=boundedIndex.get(JSON.stringify([opp,p.position,market]));
 const conservativeLeak=interval?.robustLeak===true?interval.leakLower:null;
 predictions.push({conservativeLeak,gameId:target.gameId,date:d,playerId:target.playerId,team:target.team,opponent:opp,market,actual:y,baselineProjection:baseline,matchupProjection:match?baseline*(1+dRank.leak):null,historyGames:p.sampleGames,minutesProjection:minutes,actualMinutes:target.minutes});
 }
 }
 past.push(...targets);priorDefense.push(...todayDefense);
 }
 return {season,asOf,method:'Walk-forward by Eastern calendar date; prior played games only; no target-game stats in predictors; conditional on players who actually played; provisional primary-position proxies; no odds or injury-adjusted predictions',coverageNote:'Diagnostic only: prior defense ranks require 30 teams and 15 observed games each, but may omit missing scheduled games; not a production coverage waiver',markets:Object.fromEntries(engine.markets.map(m=>[m,summarize(predictions.filter(r=>r.market===m))])),boundedDiagnostics:Object.fromEntries(engine.markets.map(m=>[m,summarizeBounds(predictions.filter(r=>r.market===m))])),predictionCount:predictions.length,pairedCount:predictions.filter(r=>finite(r.matchupProjection)).length,predictions,recommendationReady:false};
}
function summarizeBounds(rows){
 const paired=rows.filter(r=>finite(r.conservativeLeak)&&r.conservativeLeak>=.04);
 const metric=w=>paired.length?mean(paired.map(r=>Math.abs(r.baselineProjection*(1+w*r.conservativeLeak)-r.actual))):null;
 return {n:paired.length,maeByLeakWeight:[0,.25,.5,.75,1].map(weight=>({weight,mae:metric(weight)})),method:'Same observations for every fixed weight; conservative positional leak only, not scheme-matched or injury-adjusted; exploratory, no selected weight'};
}
module.exports={build,summarize,summarizeBounds};
