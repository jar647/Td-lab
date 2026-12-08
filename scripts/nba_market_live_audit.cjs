/* Independent read-only smoke audit of the published NBA feed with the current
 * branch's exact production selection engine. Does not place bets or modify data. */
'use strict';
const selection=require('../nba_selection_ui.js');
const gf=require('../nba_game_first.js');
const policy=require('../nba_prop_lines.js');
const autoAlt=require('../nba_auto_alt_ui.js');
const fs=require('node:fs'),path=require('node:path');
const identity=row=>[String(row.gameId),String(row.playerId),policy.canonical(row.market),row.side==='under'?'under':'over'].join('|');
function reconcileGame(game,inputs,accepted,recorded,now){
 const analysis=gf.analyze(game,inputs.feed,inputs.injuries,inputs.rosters,inputs.context,now,{count:gf.BOARD_RUNS||2000,recommendationRowsOnly:true});
 const rows=analysis.rows||[],byKey=new Map(rows.map(r=>[identity(r),r]));
 const candidates=accepted.filter(r=>String(r.gameId)===String(game.id));
 const safe=new Map(candidates.map(r=>[identity(r),r]));
 const shown=autoAlt.shortlist(candidates,{allQualified:true}).filter(r=>autoAlt.research(r,now).status==='research-only');
 const visible=new Set(shown.map(identity));
 const directions=Object.fromEntries(['over','under'].map(side=>{const source=rows.filter(r=>r.side===side),eligible=source.filter(r=>r.eligible===true&&!r.reviewRequired),rated=eligible.filter(r=>policy.qualifiesScore(r.matchupRating?.score,r.market,side));return [side,{simulated:source.length,eligible:eligible.length,rated:rated.length,lineQualified:rated.filter(r=>gf.candidate(r)).length,accepted:candidates.filter(r=>r.side===side).length,visible:shown.filter(r=>r.side===side).length,highestRated:eligible.length?Math.max(...eligible.map(r=>r.matchupRating?.score).filter(Number.isFinite)):null}]}));
 const prior=new Map();
 for(const p of recorded.filter(p=>p.sport==='NBA'&&String(p.gameId)===String(game.id)&&Number(p.score)>=80&&Date.parse(p.capturedAt)<now)){
  const key=identity(p),previous=prior.get(key);
  if(!previous||Date.parse(p.capturedAt)>Date.parse(previous.capturedAt))prior.set(key,p);
 }
 const priorComparison=[...prior].map(([key,p])=>{
  const raw=byKey.get(key),current=safe.get(key);
  let status,reason;
  if(!policy.recommendationAllowed(p.market,p.side==='under'?'under':'over')){status='EXCLUDED_MARKET';reason='Current market/direction policy';}
  else if(current){status=visible.has(key)?'VISIBLE':'RENDER_REJECTED';reason=visible.has(key)?null:autoAlt.research(current,now).reason;}
  else if(analysis.reason){status='MODEL_UNAVAILABLE';reason=analysis.reason;}
  else if(!raw){status='NO_SIMULATION_ROW';reason='Player/market did not reach the current simulation rows; inspect current starter, workload and outcome coverage.';}
  else if(raw.eligible!==true||raw.reviewRequired){status='ROLE_OR_EVIDENCE_REVIEW';reason=(raw.reviewReasons||[]).join('; ')||'Current matchup/role evidence is not eligible.';}
  else if(!policy.qualifiesScore(raw.matchupRating?.score,raw.market,raw.side)){status='BELOW_THRESHOLD';reason='Current supported matchup score is below the required minimum.';}
  else if(!gf.candidate(raw)){status='CANDIDATE_REJECTED';reason='Current game-first candidate validation rejected the row.';}
  else{status='FINAL_SAFETY_REJECTED';reason='Candidate did not pass the live provider final validation.';}
  return {player:p.player,playerId:p.playerId,market:p.market,priorBoard:p.board,priorScore:p.score,priorLine:p.line,priorCapturedAt:p.capturedAt,currentScore:current?.score??raw?.matchupRating?.score??null,currentLine:current?.line??null,status,reason};
 });
 return {id:String(game.id),match:game.away+' @ '+game.home,startsAt:game.date,modelReason:analysis.reason||null,
  simulated:rows.length,eligible:rows.filter(r=>r.eligible===true&&!r.reviewRequired).length,
  directions,currentQualified:candidates.length,visible:shown.length,missingVisible:candidates.filter(r=>!visible.has(identity(r))).map(r=>r.key),
  current:shown.map(r=>({player:r.name,market:r.market,side:r.side,score:r.score,line:r.line})),priorComparison};
}
const base='https://jar647.github.io/Td-lab/';
const markets=['points','rebounds','assists','threes','pr','pa','ra','pra','steals','blocks','stocks'];
const now=Date.now();
const url=path=>new URL(String(path).replace(/^\.\//,''),base).href;
const fetcher=(path,options={})=>fetch(url(path),{...options,cache:'no-store',signal:AbortSignal.timeout(30000)});
(async()=>{
 const provider=selection.create({now:()=>now,fetch:fetcher});
 const inputs=await provider.refreshInputs();
 if(!inputs.ready)throw Error(inputs.reason||'Live inputs unavailable');
 const report=await provider.getCandidates({reuseFreshInputs:true});
 const audit=report.diagnostics?.marketAudit||{};
 const counts=Object.fromEntries(markets.map(m=>[m,Object.fromEntries(['simulated','eligible','rated','beforeFinalSafety','afterFinalSafety'].map(stage=>[stage,audit[stage]?.[m]||0]))]));
 const out={at:new Date(now).toISOString(),ready:report.ready===true,reason:report.reason||null,
  gamesAnalyzed:report.diagnostics?.gamesAnalyzed??null,modelUnavailableGames:report.diagnostics?.modelUnavailableGames??null,
  qualified:report.candidates?.length||0,counts,preThresholdScoreBands:audit.preScoreBands||{},held:(report.held||[]).slice(0,12)};
 console.log('NBA_MARKET_LIVE_AUDIT '+JSON.stringify(out));
 const ledger=JSON.parse(fs.readFileSync(path.join(__dirname,'../data/recommendations/ledger.json'),'utf8'));
 const games=(inputs.games||[]).map(game=>reconcileGame(game,inputs,report.candidates||[],ledger.picks||[],now));
 console.log('NBA_SOURCE_TIMES '+JSON.stringify({games:inputs.feed?.generated_at,rosters:inputs.rosters?.generated_at,injuries:inputs.injuries?.generated_at,context:inputs.context?.generated_at}));
 for(const game of games)console.log('NBA_GAME_RECONCILIATION '+JSON.stringify(game));
 const visible=games.reduce((sum,g)=>sum+g.visible,0);
 const missingSimulation=games.filter(g=>g.simulated===0);
 const allMissing=games.length>0&&missingSimulation.length===games.length;
 if(allMissing)console.error('NBA_NO_SIMULATION_ROWS: upcoming games returned no simulated player rows; verify fresh starting-five evidence before interpreting this as no qualifying props.');
 console.log('NBA_BOARD_RECONCILIATION '+JSON.stringify({verdict:!games.length?'NO_UPCOMING_GAMES':games.some(g=>g.modelReason)?'MODEL_UNAVAILABLE':allMissing?'NO_SIMULATION_ROWS':visible!==out.qualified||games.some(g=>g.missingVisible.length)?'BOARD_MISMATCH':'CURRENT_BOARD_COUNTS_MATCH',games:games.length,qualified:out.qualified,visible,directions:Object.fromEntries(['over','under'].map(side=>[side,games.reduce((sum,g)=>sum+g.directions[side].visible,0)]))}));
 if(!report.ready||allMissing||games.some(g=>g.modelReason||g.missingVisible.length)||visible!==out.qualified)process.exitCode=1;
 provider.destroy();
 if(report.ready!==true)console.log('NBA_MARKET_LIVE_AUDIT_UNAVAILABLE: live source refresh or simulation failed; a successful Pages publication alone does not verify predictions.');
})().catch(error=>{
 console.log('NBA_MARKET_LIVE_AUDIT_UNAVAILABLE '+String(error?.stack||error));process.exitCode=1;
});
