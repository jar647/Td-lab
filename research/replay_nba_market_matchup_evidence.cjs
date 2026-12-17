'use strict';
const assert=require('node:assert/strict'),path=require('node:path'),{execFileSync}=require('node:child_process');
const capture=require('./nba_market_capture.cjs'),mechanism=require('./nba_market_matchup_evidence.cjs'),possessions=require('../nba_possession_engine'),matchups=require('../nba_matchup_discovery');
const root=path.resolve(__dirname,'..'),git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',maxBuffer:128*1024*1024}).trim();
const [label,snapshot,at,scope='ALL']=(process.argv[2]||'').split(','),now=Date.parse(at),prospective=label?.startsWith('prospective');
assert(label&&snapshot&&Number.isFinite(now),'A pinned pregame snapshot and as-of time are required');
assert(Date.parse(git('show','-s','--format=%cI',snapshot))<=now,'Pregame revision must exist as-of the forecast');
const load=n=>JSON.parse(git('show',snapshot+':data/'+n+'.json'));
const feed=load('nba_games'),rosters=load('nba_rosters'),injuries=load('nba_injuries'),context=load('nba_game_context');
const excluded=scope.startsWith('EXCLUDE:')?new Set(scope.slice(8).split('|')):new Set();
const games=feed.games.filter(g=>g.status==='STATUS_SCHEDULED'&&Date.parse(g.date)>now&&Date.parse(g.date)-now<=86400000&&(scope==='ALL'||scope.startsWith('EXCLUDE:')?!excluded.has(String(g.id)):String(g.id)===scope));
assert(games.length,'No scheduled fixture in the frozen window');
// Separate pinned final source; NEVER load even a final source for prospective forecasts.
const finalRef=prospective?null:process.env.REPLAY_FINAL_REF||'62aa9a84c6fc3dbb6ad0ed0e88b320cfee05ed76';
const finals=finalRef?JSON.parse(git('show',finalRef+':data/nba_games.json')):null,finalBlob=finalRef?git('rev-parse',finalRef+':data/nba_games.json'):null;
const markets=['points','rebounds','assists'];
const engineCommit=git('rev-parse','HEAD'),createdAt=new Date().toISOString();
const meta=game=>({version:mechanism.VERSION,label,snapshot,at,tipoff:game.date,createdAt,engineCommit,gameId:String(game.id),home:game.home,away:game.away,finalRef,finalBlob,prospective});
const emit=record=>{record.createdAt=new Date().toISOString();
 if(record.prospective&&record.rows.length&&Date.parse(record.createdAt)>=Date.parse(record.tipoff))record={...record,status:'HOLD_TOO_LATE_TO_CAPTURE',ready:false,reason:'Forecast completed after tipoff',supported:0,paired:0,roleOnly:0,rows:[]};
 record.forecastHash=capture.forecastHash(record);capture.verifyCapture(record);console.log('MARKET_MECHANISM '+JSON.stringify(record));};
let league,leagueError;try{league=mechanism.leagueControl(feed,now);}catch(e){leagueError=e.message;}
for(const game of games){
 const base=meta(game);const final=finals?.games?.find(g=>String(g.id)===base.gameId&&g.status==='STATUS_FINAL');
 if(final)assert.deepEqual([final.home,final.away],[game.home,game.away],'Final fixture identity mismatch');
 if(prospective&&Date.parse(createdAt)>=Date.parse(game.date)){emit({...base,status:'HOLD_TOO_LATE_TO_CAPTURE',ready:false,reason:'Prospective capture attempted after tipoff',finalAvailable:false,rows:[]});continue;}
 if(leagueError){emit({...base,status:'HOLD_LEAGUE_INPUT',ready:false,reason:leagueError,finalAvailable:!!final,rows:[]});continue;}
 let model;try{model=possessions.build(game,feed,injuries,rosters,now,{context,propRecentRates:true,propLongRunRates:true,propRecentWorkloadWithAbsences:true});}
 catch(e){emit({...base,status:'HOLD_MODEL_INPUT',ready:false,reason:e.message,finalAvailable:!!final,rows:[]});continue;}
 const audit=[];const positional=matchups.analyze(game,feed,rosters,injuries,now,{model,context,reuseHistory:true,includeResearchCandidates:true,includeUnderResearch:true,onOverScoreAudit:r=>audit.push(r)});
 const original=JSON.stringify(model),evidence=mechanism.assess(model,league,positional.roleEvidence);assert.equal(JSON.stringify(model),original,'Research must not mutate the engine model');
 const rows=[],seen=new Set(),audited=new Map();let paired=0,roleOnly=0,missing=0;
 for(const a of audit.filter(a=>markets.includes(a.market))){const key=String(a.playerId)+'|'+a.market;assert(!audited.has(key),'Duplicate audited market');audited.set(key,a);}
 const rolePlayers=Object.values(positional.roleEvidence?.players||{}),supportedRoles=rolePlayers.filter(p=>p.eligible===true),holdReasons={};
 for(const p of rolePlayers.filter(p=>!p.eligible))for(const reason of p.holdReasons||[])holdReasons[reason]=(holdReasons[reason]||0)+1;
 for(const e of evidence.rows){const key=e.key;if(e.ratio===null){missing++;continue;}assert(!seen.has(key),'Duplicate mechanism market');seen.add(key);
  const role=positional.roleEvidence.players[e.playerId],a=audited.get(key);assert(role?.eligible&&role.team===e.team&&[game.home,game.away].includes(e.team));
  // New evidence does not require a position rank. Preserve the exact old
  // projection where available for paired validation; keep role-only rows
  // separate so missing legacy evidence cannot bias the comparison.
  const isPaired=a&&Number.isFinite(a.neutralProjection)&&a.neutralProjection>=0&&Number.isFinite(a.adjustedAllowance)&&a.minutes>0;
  const history=(role.observedHistory||[]).slice(0,10),starts=history.filter(r=>r.starter===true),neutral=isPaired?a.neutralProjection:matchups.productionProjection(starts.length>=5?starts:history,e.market,role.projectedMinutes),minutes=isPaired?a.minutes:role.projectedMinutes;
  if(!Number.isFinite(neutral)||neutral<0||!(minutes>0)){missing++;continue;}if(isPaired){assert.equal(a.team,e.team);paired++;}else roleOnly++;
  const old=isPaired?matchups.matchupProjection(neutral,a.adjustedAllowance,1):null,shadow=matchups.matchupProjection(neutral,e.ratio,1);
  assert(shadow);const forecast={key,playerId:e.playerId,team:e.team,name:role.name,market:e.market,minutes,baselineBasis:isPaired?'paired_positional_neutral':'role_only_neutral',neutral,oldPositional:old?.projected??null,mechanismShadow:shadow.projected,mechanismState:e.state,mechanismRatio:e.ratio,oldAllowance:isPaired?a.adjustedAllowance:null,oldRank:isPaired?a.defenseRank?.rank??null:null,included:e.included,excluded:e.excluded};
  rows.push(prospective?forecast:{...forecast,actual:capture.resultFor(final,forecast)});
 }
 const status=rows.length?'CAPTURED':!evidence.ready?'HOLD_MECHANISM_INPUT':!supportedRoles.length?'HOLD_NO_SUPPORTED_STARTERS':'HOLD_NO_COMPLETE_MECHANISM_ROWS';
 // No grading or score threshold decides inclusion. A passing job with no
 // rows is explicitly a HOLD, never a successful prospective forecast.
 emit({...base,status,ready:rows.length>0,reason:rows.length?null:evidence.reason||status,leagueGames:league.games,finalAvailable:!!final,audited:audited.size,supported:rows.length,paired,roleOnly,missing,supportedRoles:supportedRoles.length,holdReasons,rows});
}
