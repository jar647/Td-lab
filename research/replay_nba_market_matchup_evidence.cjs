'use strict';
const assert=require('node:assert/strict'),path=require('node:path'),{execFileSync}=require('node:child_process');
const mechanism=require('./nba_market_matchup_evidence.cjs'),possessions=require('../nba_possession_engine'),matchups=require('../nba_matchup_discovery');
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
function resultFor(final,c){if(!final)return null;const p=final.players?.find(p=>String(p.id)===c.playerId&&p.team===c.team);
 if(!p||p.didNotPlay||!p.stats)return null;const raw=String(p.stats.MIN??'').trim();let minutes=null;
 if(/^\d+(?:\.\d+)?$/.test(raw))minutes=Number(raw);else if(/^\d+:\d{2}$/.test(raw)){const [m,s]=raw.split(':').map(Number);if(s<60)minutes=m+s/60;}
 const v=p.stats[{points:'PTS',rebounds:'REB',assists:'AST'}[c.market]],n=Number(v);
 if(!(minutes>0)||v==null||String(v).trim()===''||!Number.isInteger(n)||n<0)return null;return {count:n,minutes,actualStarter:p.starter===true};}
const meta=game=>({version:mechanism.VERSION,label,snapshot,at,gameId:String(game.id),home:game.home,away:game.away,finalRef,finalBlob,prospective});
let league,leagueError;try{league=mechanism.leagueControl(feed,now);}catch(e){leagueError=e.message;}
for(const game of games){
 const base=meta(game);const final=finals?.games?.find(g=>String(g.id)===base.gameId&&g.status==='STATUS_FINAL');
 if(final)assert.deepEqual([final.home,final.away],[game.home,game.away],'Final fixture identity mismatch');
 if(leagueError){console.log('MARKET_MECHANISM '+JSON.stringify({...base,ready:false,reason:leagueError,finalAvailable:!!final,rows:[]}));continue;}
 let model;try{model=possessions.build(game,feed,injuries,rosters,now,{context,propRecentRates:true,propLongRunRates:true,propRecentWorkloadWithAbsences:true});}
 catch(e){console.log('MARKET_MECHANISM '+JSON.stringify({...base,ready:false,reason:e.message,finalAvailable:!!final,rows:[]}));continue;}
 const audit=[];const positional=matchups.analyze(game,feed,rosters,injuries,now,{model,context,reuseHistory:true,includeResearchCandidates:true,includeUnderResearch:true,onOverScoreAudit:r=>audit.push(r)});
 const original=JSON.stringify(model),evidence=mechanism.assess(model,league,positional.roleEvidence);assert.equal(JSON.stringify(model),original,'Research must not mutate the engine model');
 const rows=[];const ev=new Map(evidence.rows.map(r=>[r.key,r])),seen=new Set();let supported=0,missing=0;
 for(const a of audit.filter(a=>markets.includes(a.market))){const key=String(a.playerId)+'|'+a.market;assert(!seen.has(key),'Duplicate audited market');seen.add(key);const e=ev.get(key);
  if(!e||e.ratio===null||!Number.isFinite(a.neutralProjection)||a.neutralProjection<0||!(a.minutes>0)){missing++;continue;}assert.equal(e.team,a.team);assert([game.home,game.away].includes(e.team));supported++;
  const neutral=a.neutralProjection,old=matchups.matchupProjection(neutral,a.adjustedAllowance,1),shadow=matchups.matchupProjection(neutral,e.ratio,1);
  assert(shadow&&old);const forecast={key,playerId:String(a.playerId),team:a.team,name:a.player,market:a.market,minutes:a.minutes,neutral,oldPositional:old.projected,mechanismShadow:shadow.projected,mechanismState:e.state,mechanismRatio:e.ratio,oldAllowance:a.adjustedAllowance,oldRank:a.defenseRank?.rank??null,included:e.included,excluded:e.excluded};
  rows.push(prospective?forecast:{...forecast,actual:resultFor(final,forecast)});
 }
 // No grading or score threshold decides inclusion. Every role-supported
 // base market with complete mechanism evidence is captured, including HOLD/neutral.
 console.log('MARKET_MECHANISM '+JSON.stringify({...base,ready:evidence.ready,reason:evidence.reason||null,leagueGames:league.games,finalAvailable:!!final,audited:seen.size,supported,missing,rows}));
}
