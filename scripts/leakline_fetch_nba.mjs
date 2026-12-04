import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import assert from 'node:assert/strict';
import boxPbp from '../leakline_nba_box_pbp.js';
import positionSource from '../leakline_nba_position_source.js';
import injuryData from '../leakline_nba_injury_data.js';
import archiveData from '../leakline_nba_archive_data.js';
import defenseData from '../leakline_nba_defense_data.js';
import coverageData from '../leakline_nba_coverage.js';
import playerProfiles from '../leakline_nba_player_profiles.js';
import playerFit from '../leakline_nba_fit.js';
import matchupData from '../leakline_nba_matchups.js';
import pregameData from '../leakline_nba_pregame.js';
import rosterData from '../leakline_nba_roster.js';
import workloadData from '../leakline_nba_workload.js';
import effectsData from '../leakline_nba_effects.js';
import snapshotData from '../leakline_nba_snapshot.js';
import backtestData from '../leakline_nba_backtest.js';
import boundsData from '../leakline_nba_defense_bounds.js';
import {openCache,select} from './leakline_season_cache.mjs';
const base='https://cdn.nba.com/static/json/';
const headers={'User-Agent':'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36','Referer':'https://www.nba.com/','Origin':'https://www.nba.com','Accept':'application/json, text/plain, */*'};
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const preview=s=>String(s).slice(0,300).replace(/[\r\n]/g,' ');
const exec=promisify(execFile);
const python=String.raw`import json,sys
from curl_cffi import requests
r=requests.get(sys.argv[1],headers=json.loads(sys.argv[2]),impersonate="chrome",timeout=15)
print(json.dumps({"status":r.status_code,"body":r.text}))`;
async function normal(url){
 const r=await fetch(url,{signal:AbortSignal.timeout(15000),headers});
 return {status:r.status,body:await r.text()};
}
async function browser(url){
 const {stdout}=await exec('python3',['-c',python,url,JSON.stringify(headers)],{timeout:20000,maxBuffer:32*1024*1024});
 return JSON.parse(stdout);
}
function client({standard=normal,fallback=browser,sleep=delay,log=console.warn}={}){
 let previous=false;
 return async function get(path){
 const url=new URL(path,base).href;
 if(!['https://cdn.nba.com','https://stats.nba.com','https://site.api.espn.com'].includes(new URL(url).origin))throw Error('Unexpected NBA endpoint');
 if(previous)await sleep(1200);previous=true;
 let last;
 for(let attempt=0;attempt<3;attempt++){
 if(attempt)await sleep(1200*2**(attempt-1));
 const transport=attempt===0?standard:fallback;
 try{
 const r=await transport(url);
 if(r.status!==200)throw Error('HTTP '+r.status+' body: '+preview(r.body));
 try{return {url,data:JSON.parse(r.body)};}catch(e){throw Error('HTTP 200 invalid JSON: '+e.message+' body: '+preview(r.body));}
 }catch(e){last=e;log(url+' attempt '+(attempt+1)+' ('+(attempt?'Chrome TLS':'fetch')+'): '+e.message);}
 }
 throw Error(url+' exhausted retries: '+last?.message);
 };
}
function slate(data){const games=data?.scoreboard?.games;if(!Array.isArray(games))throw Error('Invalid scoreboard games array');return games;}
if(process.argv.includes('--self-test')){
 const logs=[],waits=[];let calls=0;
 const get=client({standard:async()=>({status:403,body:'<html>blocked</html>'}),fallback:async()=>++calls===1?{status:200,body:'not JSON'}:{status:200,body:'{"scoreboard":{"games":[]}}'},sleep:async ms=>waits.push(ms),log:s=>logs.push(s)});
 assert.deepEqual(slate((await get('liveData/scoreboard/todaysScoreboard_00.json')).data),[]);
 assert.match(logs[0],/HTTP 403 body: <html>blocked/);assert.match(logs[1],/HTTP 200 invalid JSON/);
 assert.deepEqual(waits,[1200,2400]);assert.throws(()=>slate({scoreboard:{games:null}}));
 const timeout=client({standard:async()=>{throw Error('timeout')},fallback:async()=>({status:200,body:'{}'}),sleep:async()=>{},log:()=>{}});
 assert.deepEqual((await timeout('staticData/scheduleLeagueV2.json')).data,{});
 const fail=client({standard:async()=>({status:429,body:'rate limit'}),fallback:async()=>({status:503,body:'unavailable'}),sleep:async()=>{},log:()=>{}});
 await assert.rejects(()=>fail('staticData/scheduleLeagueV2.json'),/HTTP 503 body: unavailable/);
 console.log('Source transport and empty-slate fixture tests passed');process.exit(0);
}
const get=client();
const scoreboard=await get('liveData/scoreboard/todaysScoreboard_00.json');
const slateGames=slate(scoreboard.data);
console.log('Live scoreboard schema valid: '+slateGames.length+' games'+(slateGames.length===0?' (valid empty slate)':''));
console.log('Paid odds feed not configured; skipped (no secrets required).');
function minutes(value){const m=/^PT(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(value||'');return m?Number(m[1]||0)+Number(m[2]||0)/60:NaN;}
const now=new Date(),year=now.getUTCFullYear()-(now.getUTCMonth()<9?1:0),season=year+'-'+String(year+1).slice(-2);
let schedule;
for(const path of ['staticData/scheduleLeagueV2.json','staticData/scheduleLeagueV2_1.json']){try{const s=await get(path);if([season,year+'-'+(year+1)].includes(s.data.leagueSchedule?.seasonYear)&&Array.isArray(s.data.leagueSchedule.gameDates)){schedule=s;break;}console.warn(s.url+' unexpected season or schedule schema: '+String(s.data.leagueSchedule?.seasonYear));}catch(e){console.error(e.message);}}
if(!schedule)throw Error('Current-season official schedule unavailable: '+season);
const games=schedule.data.leagueSchedule.gameDates.flatMap(d=>d.games||[]);
const done=games.filter(g=>g.gameStatus===3&&/^002/.test(g.gameId)&&Number.isFinite(Date.parse(g.gameDateTimeUTC))&&Date.parse(g.gameDateTimeUTC)<now.getTime()).sort((a,b)=>Date.parse(b.gameDateTimeUTC)-Date.parse(a.gameDateTimeUTC));
const max=Number(process.env.LEAKLINE_GAME_LIMIT||2);if(!Number.isInteger(max)||max<1||max>1500)throw Error('Invalid game limit');
const logs=[],gameEvidence=[],coreRows=[],defensiveGames=[],boundedGames=[],zoneRows=[],coreIssues=[];
const espnDays=new Map(),espnBase='https://site.api.espn.com/apis/site/v2/sports/basketball/nba/';
let archiveIndex=null,archiveEvidence=null;
try{
 archiveEvidence=JSON.parse(await readFile(process.env.LEAKLINE_PUBLIC_ARCHIVE||'leakline-ingest/public-archive.json','utf8'));
 archiveIndex=archiveData.index(archiveEvidence,season,new Date().toISOString());
 console.log('Public archive loaded: '+archiveEvidence.positions.length+' position rows, '+archiveEvidence.injuries.length+' injury rows');
}catch(e){console.warn('Public archive unavailable: '+e.message);archiveEvidence=null;}
let positionMap={};
if(process.env.LEAKLINE_POSITION_MAP)positionMap=JSON.parse(await readFile(process.env.LEAKLINE_POSITION_MAP,'utf8'));
const cache=await openCache(process.env.LEAKLINE_SEASON_CACHE_DIR,season,done);
const selected=select(done,cache.records,max);
const work=done.filter(g=>cache.records.has(g.gameId)||selected.some(s=>s.gameId===g.gameId));
console.log('Season cache: '+cache.records.size+' completed games retained; '+selected.length+' new games requested');
for(const g of work){
 const cached=cache.records.get(g.gameId);
 const b=cached?{url:cached.boxSource,data:{game:cached.game}}:await get('liveData/boxscore/boxscore_'+g.gameId+'.json');const game=b.data.game;
 if(game?.gameId!==g.gameId||game.gameStatus!==3)throw Error('Unconfirmed completed boxscore: '+g.gameId);
 for(const team of [game.homeTeam,game.awayTeam]){
 if(!team?.teamTricode||!Array.isArray(team.players))throw Error('Invalid team boxscore');
 for(const p of team.players){if(p.played!=='1'&&p.played!==1&&p.played!==true)continue;
 const s=p.statistics||{},min=minutes(s.minutes);if(min===0)continue;
 const fields={PTS:s.points,REB:s.reboundsTotal,AST:s.assists,'3PM':s.threePointersMade};
 if(!p.personId||!Number.isFinite(min)||min<=0||Object.values(fields).some(v=>!Number.isFinite(v)||v<0))throw Error('Invalid played-player statistics: '+g.gameId);
 logs.push({playerId:String(p.personId),name:p.name,team:team.teamTricode,gameId:g.gameId,date:g.gameDateTimeUTC,season,minutes:min,...fields,verified:true,source:b.url});
 }}
 const pbp=cached?{url:cached.pbpSource,data:{game:{gameId:g.gameId,actions:cached.actions}}}:await get('liveData/playbyplay/playbyplay_'+g.gameId+'.json');
 if(pbp.data.game?.gameId!==g.gameId)throw Error('Mismatched PBP game');
 const archived=archiveIndex?.positionsFor(game,g.gameDateTimeUTC)??{};
 let mapped=cached?.mapped??{};
 if(!(cached&&process.env.LEAKLINE_REPLAY_OFFLINE_POSITIONS==='1')&&game.homeTeam.players.concat(game.awayTeam.players).some(p=>['1',1,true].includes(p.played)&&!['PG','SG','SF','PF','C'].includes(p.position)&&!archived[String(p.personId)]&&!mapped[String(p.personId)]))try{
 const date=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(g.gameDateTimeUTC)).replaceAll('-','');
 if(!/^\d{8}$/.test(date))throw Error('Invalid ESPN scoreboard date');
 if(!espnDays.has(date))espnDays.set(date,await get(espnBase+'scoreboard?dates='+date+'&limit=100'));
 const eventId=positionSource.matchEvent(game,espnDays.get(date).data);
 if(!eventId)throw Error('No unique ESPN final score match');
 const summary=await get(espnBase+'summary?event='+encodeURIComponent(eventId));
 mapped={...mapped,...positionSource.mapPositions(game,summary.data,eventId,summary.url)};
 console.log('ESPN listed position evidence '+g.gameId+': '+Object.keys(mapped).length+' players');
 }catch(e){coreIssues.push({gameId:g.gameId,reason:'ESPN position source unavailable: '+e.message});}
 const core=boxPbp.build({game,actions:pbp.data.game.actions,boxSource:b.url,pbpSource:pbp.url,date:g.gameDateTimeUTC,season,positionMap:{...mapped,...archived,...(positionMap[g.gameId]??{})}});
 await cache.save({season,gameId:g.gameId,date:g.gameDateTimeUTC,game,actions:pbp.data.game.actions,boxSource:b.url,pbpSource:pbp.url,mapped},g);
 coreRows.push(...core.playerRows);defensiveGames.push(...core.defensiveGames);boundedGames.push(...core.boundedGames);zoneRows.push(...core.zoneRows);coreIssues.push(...core.issues);
 gameEvidence.push({gameId:g.gameId,source:b.url,pbpSource:pbp.url});
}
if(done.length&&!logs.length)throw Error('No completed player records despite completed games');
if(!done.length)console.log('Valid schedule contains no completed regular-season games yet.');
await mkdir('leakline-ingest',{recursive:true});
await writeFile('leakline-ingest/official-boxscores.json',JSON.stringify({asOf:now.toISOString(),season,scheduleSource:schedule.url,games:gameEvidence,playerRows:logs,scoreboardSource:scoreboard.url,slateCount:slateGames.length,coverage:{playerBoxscores:logs.length>0,defensiveProfiles:false,tracking:false,injuryContext:false,bookQuotes:false}},null,2));
console.log('Official NBA source ingestion: '+gameEvidence.length+' games, '+logs.length+' player records; no recommendation snapshot published.');

let injuryEvidence=null;
try{
 const response=await get(espnBase+'injuries');
 injuryEvidence=injuryData.normalize(response.data,{source:response.url,asOf:new Date().toISOString()});
 await writeFile('leakline-ingest/injury-evidence.json',JSON.stringify(injuryEvidence,null,2));
 console.log('ESPN injury feed: '+injuryEvidence.rows.length+' timestamped reports; '+injuryEvidence.unresolved.length+' unresolved; not official lineup confirmation');
}catch(e){console.warn('Injury feed unavailable: '+e.message);}
let officialInjuries=null;
try{officialInjuries=JSON.parse(await readFile('leakline-ingest/official-injury-current.json','utf8'));}catch(e){console.warn('Official injury report unavailable: '+e.message);}
const rosterEvidence=[];
for(const g of games.filter(g=>g.gameStatus===1&&Date.parse(g.gameDateTimeUTC)>Date.now()&&Date.parse(g.gameDateTimeUTC)<=Date.now()+6*3600000)){
 try{
 const response=await get('liveData/boxscore/boxscore_'+g.gameId+'.json');
 const evidence=rosterData.normalize(response.data,{scheduled:g,source:response.url,retrievedAt:new Date().toISOString()});
 rosterEvidence.push(...evidence);
 console.log('Official pregame roster '+g.gameId+': '+evidence.reduce((s,t)=>s+t.players.length,0)+' listed players; '+evidence.filter(t=>t.fiveStartersListed).length+' five-starter lists');
 }catch(e){console.warn('Official pregame roster unavailable for '+g.gameId+': '+e.message);}
}
const pregame=pregameData.build({games,playerRows:coreRows,report:officialInjuries,rosters:rosterEvidence,dailyRosters:archiveEvidence?.rosters??[],asOf:new Date().toISOString()});
console.log('Pregame context: '+pregame.teams.length+' team-game schedules, '+pregame.matchedStatuses+' matched official injury statuses, '+pregame.unmatchedStatuses+' unmatched, daily roster teams: '+pregame.dailyRosterTeams+', report fresh: '+pregame.reportFresh);
await writeFile('leakline-ingest/pregame-context.json',JSON.stringify(pregame,null,2));
const workload=workloadData.build({playerRows:coreRows,pregame,season,asOf:pregame.asOf});
console.log('Workload baseline: '+workload.estimates.length+' upcoming players; '+workload.blocked.length+' blocked; not adjusted predictions');
await writeFile('leakline-ingest/workload-evidence.json',JSON.stringify(workload,null,2));
const historicalEffects=effectsData.build({games,playerRows:coreRows,archiveInjuries:archiveEvidence?.injuries??[],pregame,season,asOf:pregame.asOf});
console.log('Historical context effects: '+historicalEffects.effects.length+' provisional fatigue and teammate absence splits; not validated adjustments');
await writeFile('leakline-ingest/context-effects.json',JSON.stringify(historicalEffects,null,2));
let trackingCache=null;
try{
 const cache=JSON.parse(await readFile(process.env.LEAKLINE_TRACKING_CACHE||'data/leakline_tracking_cache.json','utf8'));
 const age=now.getTime()-Date.parse(cache.asOf);
 const expected=['passing','rebounding','catchShoot','defensiveSpotUp'];
 if(cache.season!==season||!Number.isFinite(age)||age<0||age>7*86400000||cache.failures?.length!==0||!expected.every(k=>Array.isArray(cache.feeds?.[k]?.rows)&&cache.feeds[k].rows.length&&typeof cache.feeds[k].source==='string'&&cache.feeds[k].source.startsWith('https://stats.nba.com/')))throw Error('Stale or incomplete tracking cache');
 trackingCache=cache;console.log('Optional local tracking cache loaded');
}catch(e){console.log('Optional tracking cache unavailable: '+e.message+'; using labeled box-score proxies only');}
const profiles=playerProfiles.build(coreRows,{season,asOf:now.toISOString()});
const roleScreens=profiles.flatMap(p=>['PTS','REB','AST','3PM','PRA'].map(market=>({playerId:p.playerId,team:p.team,market,...playerFit.screen(p,market)})));
console.log('Player archetype screens: '+roleScreens.filter(x=>x.eligible).length+'/'+roleScreens.length+' provisional role matches; not recommendations');
await writeFile('leakline-ingest/role-screens.json',JSON.stringify({season,asOf:now.toISOString(),roleScreens,recommendationReady:false},null,2));
console.log('Season player profiles: '+profiles.length+' with minimum five games');
await writeFile('leakline-ingest/player-profiles.json',JSON.stringify({season,asOf:now.toISOString(),profiles,coverageComplete:false},null,2));
const positionGaps=coreRows.filter(r=>!r.position);
const missingByDate=new Map(),missingByPlayer=new Map(),methods=new Map();
for(const r of coreRows){
 const method=r.positionMethod??'unassigned';methods.set(method,(methods.get(method)||0)+1);
 if(r.position)continue;
 const date=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(r.date));
 missingByDate.set(date,(missingByDate.get(date)||0)+1);
 const key=r.playerId+' '+r.name+' '+r.team;missingByPlayer.set(key,(missingByPlayer.get(key)||0)+1);
}
const ranked=m=>[...m].sort((a,b)=>b[1]-a[1]);
const gapAudit={unassigned:positionGaps.length,byDate:ranked(missingByDate),byPlayer:ranked(missingByPlayer),methods:ranked(methods),missing:positionGaps.map(r=>({gameId:r.gameId,playerId:r.playerId,name:r.name,team:r.team,date:r.date}))};
console.log('Position gaps: '+positionGaps.length+' player-games; by date '+JSON.stringify(gapAudit.byDate.slice(0,15))+'; top players '+JSON.stringify(gapAudit.byPlayer.slice(0,15)));
await writeFile('leakline-ingest/position-gap-audit.json',JSON.stringify(gapAudit,null,2));
const normalized=defenseData.build(defensiveGames,{season,asOf:now.toISOString()});
const scheduleCoverage=coverageData.analyze({games,defensiveGames,season,asOf:now.toISOString()});
console.log('Defensive schedule coverage: '+scheduleCoverage.coveredTeamGames+'/'+scheduleCoverage.expectedTeamGames+' team-games; '+scheduleCoverage.readyTeams+'/30 teams complete');
await writeFile('leakline-ingest/defensive-coverage.json',JSON.stringify(scheduleCoverage,null,2));
const matchups=matchupData.build({profiles,defenseRows:[...normalized.rows,...zoneRows],games,scheduleCoverage,season,asOf:now.toISOString()});
console.log('Matchup evidence: '+matchups.matches.length+' provisional matches; '+(matchups.blocked||matchups.passes.length+' passed evaluations'));
await writeFile('leakline-ingest/matchup-evidence.json',JSON.stringify({season,asOf:now.toISOString(),...matchups},null,2));
const researchSnapshot=snapshotData.build({season,asOf:pregame.asOf,playerRows:coreRows,profiles,pregame,workload,matchups,historicalEffects,scheduleCoverage});
console.log('Unified snapshot: '+researchSnapshot.research.length+' research evaluations; '+researchSnapshot.candidates.length+' recommendation-ready; '+researchSnapshot.blocked);
await writeFile('leakline-ingest/leakline_nba_snapshot.json',JSON.stringify(researchSnapshot,null,2));
const validationStart=Date.now();
const backtest=backtestData.build({games,playerRows:coreRows,defenseRows:[...normalized.rows,...zoneRows],boundedGames,season,asOf:now.toISOString()});
console.log('Backtest elapsed ms: '+(Date.now()-validationStart));
console.log('Walk-forward backtest: '+backtest.predictionCount+' held-out player-market observations, '+backtest.pairedCount+' paired matchup projections');
console.log('Backtest market errors: '+JSON.stringify(backtest.markets));
console.log('Conservative leak weight diagnostics: '+JSON.stringify(backtest.boundedDiagnostics));
await writeFile('leakline-ingest/backtest-evidence.json',JSON.stringify(backtest,null,2));
const defenseBounds=boundsData.build({games,boundedGames,season,asOf:now.toISOString()});
console.log('Defensive uncertainty bounds: '+defenseBounds.rows.length+' league-position-market intervals; '+(defenseBounds.blocked||defenseBounds.robustLeaks+' robust leak intervals')+'; diagnostic only');
await writeFile('leakline-ingest/defensive-uncertainty.json',JSON.stringify(defenseBounds,null,2));
const archiveInjuries=[];
if(archiveIndex)for(const g of games.filter(x=>x.gameStatus===1&&Date.parse(x.gameDateTimeUTC)>now.getTime())){
 for(const team of [g.homeTeam,g.awayTeam]){
 const ids=new Set(coreRows.filter(p=>p.team===team.teamTricode).map(p=>p.playerId));
 for(const playerId of ids){const r=archiveIndex.injuryFor({gameId:g.gameId,playerId,teamId:team.teamId,asOf:now.toISOString(),tipoff:g.gameDateTimeUTC});if(r)archiveInjuries.push(r);}
 }}
console.log('Normalized defensive rows: '+normalized.rows.length+'; fresh upcoming archive injury reports: '+archiveInjuries.length);
await writeFile('leakline-ingest/core-evidence.json',JSON.stringify({asOf:now.toISOString(),season,playerRows:coreRows,playerProfiles:profiles,roleScreens,defensiveGames,defenseRows:normalized.rows,zoneRows,matchups,defenseRejected:normalized.rejected,scheduleCoverage,issues:coreIssues,trackingCache,injuryEvidence,officialInjuries,rosterEvidence,pregame,workload,historicalEffects,archiveInjuries,coverage:{injuryReports:!!injuryEvidence?.rows?.length,archivePositionRows:archiveEvidence?.positions?.length??0,freshArchiveInjuries:archiveInjuries.length,boxPbp:coreRows.length>0,positionGames:defensiveGames.length,tracking:!!trackingCache,completedGames:done.length,processedGames:gameEvidence.length,newGames:selected.length},recommendationReady:false},null,2));
console.log('Core evidence: '+coreRows.length+' player rows, '+defensiveGames.length+' fully assigned team-games, '+coreIssues.length+' evidence gaps');
if(process.argv.includes('--advanced')){
 const evidence={asOf:now.toISOString(),season,feeds:{},failures:[],recommendationReady:false};
 const tracking=(measure)=>({College:'',Conference:'',Country:'',DateFrom:'',DateTo:'',Division:'',DraftPick:'',DraftYear:'',GameScope:'',Height:'',LastNGames:0,LeagueID:'00',Location:'',Month:0,OpponentTeamID:0,Outcome:'',PORound:0,PerMode:'Totals',PlayerExperience:'',PlayerOrTeam:'Player',PlayerPosition:'',PtMeasureType:measure,Season:season,SeasonSegment:'',SeasonType:'Regular Season',StarterBench:'',TeamID:0,VsConference:'',VsDivision:'',Weight:''});
 const endpoint=(name,params)=>'https://stats.nba.com/stats/'+name+'?'+new URLSearchParams(params);
 function table(payload,required){const sets=payload?.resultSets??payload?.resultSet;const all=Array.isArray(sets)?sets:[sets];const t=all.find(x=>Array.isArray(x?.headers)&&required.every(k=>x.headers.includes(k)));if(!t||!Array.isArray(t.rowSet)||!t.rowSet.length||new Set(t.headers).size!==t.headers.length||t.rowSet.some(r=>!Array.isArray(r)||r.length!==t.headers.length))throw Error('Missing or malformed table: '+required.join(','));return t.rowSet.map(r=>Object.fromEntries(t.headers.map((k,i)=>[k,r[i]])));}
 const specs=[
 ['passing',endpoint('leaguedashptstats',tracking('Passing')),['PLAYER_ID','TEAM_ID','GP','MIN','POTENTIAL_AST']],
 ['rebounding',endpoint('leaguedashptstats',tracking('Rebounding')),['PLAYER_ID','TEAM_ID','GP','MIN','REB_CHANCES']],
 ['catchShoot',endpoint('leaguedashptstats',tracking('CatchShoot')),['PLAYER_ID','TEAM_ID','GP','MIN','CATCH_SHOOT_FG3A']],
 ['defensiveSpotUp',endpoint('synergyplaytypes',{LeagueID:'00',PerMode:'Totals',PlayType:'Spotup',PlayerOrTeam:'T',SeasonType:'Regular Season',SeasonYear:season,TypeGrouping:'defensive'}),['TEAM_ID','GP','POSS','PTS','PPP']]
 ];
 for(const [name,url,required] of specs){
 try{const response=await get(url);const rows=table(response.data,required);
 if(rows.some(r=>required.some(k=>!Number.isFinite(r[k])||r[k]<0)))throw Error('Invalid required numeric fields');
 if(name==='defensiveSpotUp'&&new Set(rows.map(r=>r.TEAM_ID)).size!==30)throw Error('Incomplete league coverage');
 evidence.feeds[name]={source:url,rows};console.log(name+': '+rows.length+' validated source rows');
 }catch(e){evidence.failures.push({name,source:url,error:e.message});console.warn(name+': '+e.message);}
 }
 await writeFile('leakline-ingest/advanced-source-probe.json',JSON.stringify(evidence,null,2));
 if(evidence.failures.length)throw Error('Advanced sources incomplete: '+evidence.failures.map(x=>x.name).join(', '));
 await mkdir('data',{recursive:true});
 await writeFile('data/leakline_tracking_cache.json',JSON.stringify(evidence,null,2));
 console.log('Advanced local tracking cache saved; positional per-100 and lineup regime integration still required.');
}
