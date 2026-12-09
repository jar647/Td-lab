'use strict';
// Diagnostic replay only: identical published pregame inputs and simulations.
// No production score, threshold or frozen ledger mutation.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),snapshot='b8c316b9a08cec9d2d59bbcfc35c890aedbb4191',now=Date.parse('2026-12-06T00:57:38Z');
const load=name=>JSON.parse(execFileSync('git',['show',snapshot+':data/'+name+'.json'],{cwd:root,encoding:'utf8',maxBuffer:128*1024*1024}));
const feed=load('nba_games'),rosters=load('nba_rosters'),injuries=load('nba_injuries'),context=load('nba_game_context');
const game=feed.games.find(g=>String(g.id)==='401909453');
if(!game||game.status!=='STATUS_SCHEDULED'||Date.parse(game.date)<=now)throw Error('Frozen pregame fixture unavailable');
const sourcePath=require.resolve('../nba_matchup_discovery'),gfPath=require.resolve('../nba_game_first');
const source=fs.readFileSync(sourcePath,'utf8');
const anchor='    if(!rating)continue;';
const trace="    if(side==='over')options.onRatingAudit?.({player:player.name,market,production:starterBaseline/peerProduction,opportunity:opportunityRatio,allowance:shrunk/adjustedReference,advantage:standardizedAdvantage,minutes:role.projectedMinutes,scenarioSpread,paceEstimate,restDays,score:rating?.score??null});\n"+anchor;
if(!source.includes(anchor))throw Error('Rating audit anchor changed');
const current="if(side==='over')rating=matchupFirstScore({production:starterBaseline/peerProduction,opportunity:opportunityRatio,allowance:shrunk/adjustedReference,advantage:standardizedAdvantage,minutes:role.projectedMinutes,scenarioSpread,paceEstimate,restDays});";
const old="if(side==='over')rating=nflStyleScore({production:starterBaseline/peerProduction,opportunity:opportunityRatio,allowance:shrunk/adjustedReference,exposure:leagueExposure>0?opponentExposure/leagueExposure:NaN,trend:earlierAverage>0?playerAverage/earlierAverage:1,minutes:role.projectedMinutes});";
const gate=' if(allowance<=1||advantage<0.5||production<0.8||opportunity<0.8||minutes<20)return null;';
if(!source.includes(old)||!source.includes(gate))throw Error('Scoring comparison anchors changed');
const policy=require('../nba_prop_lines');
for(const [name,variant] of [['current',source.replace(old,current)],['legacy_score_only',source],['continuous_shadow',source.replace(old,current).replace(gate,' if(minutes<20)return null;').replace('35*clamp(advantage/1.5)','35*clamp((allowance>1?advantage:0)/1.5)')]]){
 const m=new Module(sourcePath,module);m.filename=sourcePath;m.paths=Module._nodeModulePaths(path.dirname(sourcePath));m._compile(variant.replace(anchor,trace),sourcePath);require.cache[sourcePath]=m;delete require.cache[gfPath];
 const gf=require(gfPath),audit=[];
 const original=m.exports.analyze;
 m.exports.analyze=(g,f,r,i,t,o)=>original(g,f,r,i,t,{...o,onRatingAudit:x=>audit.push(x)});
 const result=gf.analyze(game,feed,injuries,rosters,context,now,{count:gf.BOARD_RUNS||2000,recommendationRowsOnly:true,includeUnderResearch:false});
 if(result.reason)throw Error(name+': '+result.reason);
 const rows=result.rows||[],accepted=rows.map(r=>gf.candidate(r)).filter(Boolean).filter(r=>!policy.researchLineIssue(r.market,r.line,r.probability));
 const active=audit.filter(r=>policy.recommendationAllowed(r.market,'over'));
 const gateCounts={missingContext:0,allowance:0,advantage:0,production:0,opportunity:0,minutes:0};
 for(const r of active.filter(x=>x.score===null)){
 if([r.production,r.opportunity,r.allowance,r.advantage,r.minutes,r.scenarioSpread,r.paceEstimate,r.restDays].some(v=>!Number.isFinite(v)))gateCounts.missingContext++;
 if(r.allowance<=1)gateCounts.allowance++;if(r.advantage<.5)gateCounts.advantage++;if(r.production<.8)gateCounts.production++;if(r.opportunity<.8)gateCounts.opportunity++;if(r.minutes<20)gateCounts.minutes++;
 }
 console.log('SCORE_REPLAY '+JSON.stringify({name,snapshot,at:new Date(now).toISOString(),game:game.id,scoringInputs:active.length,scored:active.filter(r=>r.score!==null).length,atLeast80:active.filter(r=>r.score>=80).length,gateCounts,rows:rows.length,accepted:accepted.map(r=>({player:r.name,market:r.market,score:r.score,line:r.line})),audit:active}));
}
