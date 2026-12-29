/* Use the existing game-first engine off the UI thread. No separate simulation; tickets use exact expected-profit search. */
'use strict';
importScripts('./nba_game_context.js?v=leakline-until-tipoff-v1',
 './nba_possession_engine.js?v=20261229-all-team-season-v1',
 './nba_prop_evidence.js?v=leakline-until-tipoff-v1',
 './nba_prop_lines.js?v=20261228-main-research-v1',
 './nba_matchup_discovery.js?v=20261229-all-team-season-v1',
 './nba_game_first.js?v=20261229-all-team-exact-ui-v1',
 './nba_parlay.js?v=20261228-main-research-v1');
self.onmessage=function(event){
 const {requestId,feed,rosters,injuries,context,games,now}=event.data||{};
 const mainOnly=event.data?.mainOnly===true;
 try{
  if(event.data?.type==='ticket'){
   const {candidates,settings}=event.data;
   if(!Array.isArray(candidates)||!settings||!Number.isFinite(settings.now))throw Error('Invalid NBA ticket inputs.');
   self.postMessage({type:'ticket',result:PropShopNBAParlay.generate(candidates,settings)});
   return;
  }
  if(!Array.isArray(games)||!Array.isArray(feed?.games)||!Number.isFinite(now))throw Error('Invalid NBA source inputs. Refresh and retry.');
  if(event.data?.type==='game-analysis'){
   if(games.length!==1||games[0]?.status!=='STATUS_SCHEDULED'||!Number.isFinite(Date.parse(games[0]?.date))||Date.parse(games[0].date)<=now)throw Error('Select one upcoming NBA matchup.');
   const game=games[0],count=100000;
   const result=CookNBAGameFirst.analyze(game,feed,injuries,rosters,context,now,{
    count,recommendationRowsOnly:true,mainOnly,includeGameOutcomes:false,onProgress:(completed,total)=>{if(completed%5000===0)self.postMessage({type:'draw-progress',requestId,completed,total});}
   });
   if(result.reason||!Array.isArray(result.rows)||!result.rows.length)throw Error(result.reason||'No supported game outcome rows.');
   if(result.rows.some(r=>r.samples?.length!==count||r.distribution?.sampleCount!==count))throw Error('Incomplete deep simulation outcome set.');
   // Transfer only supported rating-eligible rows; keep manual-line research
   // possible even if a row has no default alternate. Never alter scores.
   const rows=result.rows.filter(r=>(mainOnly?CookNBAPropLines.mainResearchSupported(r):CookNBAPropLines.recommendationSupported(r))&&r.eligible===true&&!r.reviewRequired&&Number.isFinite(r.matchupRating?.score)&&r.matchupRating.score>=CookNBAGameFirst.minimumScore(r.market,r.side));
   self.postMessage({type:'game-analysis',requestId,result:{...result,rows,runCount:count,mode:'deep-props',analyzedRows:result.rows.length}});
   return;
  }
  const candidates=[],held=[],gameOutcomes={},diagnostics={gamesAnalyzed:0,modelRows:0,eligibleRows:0,ratedRows:0,qualifiedRows:0,modelUnavailableGames:0};
  const stages={simulated:{},eligible:{},rated:{}};
  const bands={};
  const recordBands=source=>{for(const [market,counts] of Object.entries(source||{})){if(!bands[market])bands[market]={under60:0,from60to69:0,from70to79:0,atLeast80:0};for(const key of Object.keys(bands[market]))bands[market][key]+=counts[key]||0;}};
  const increment=(stage,market)=>{const key=CookNBAPropLines.canonical(market)||String(market||'unknown').toLowerCase();stages[stage][key]=(stages[stage][key]||0)+1;};
  games.forEach((game,index)=>{
   if(game.status!=='STATUS_SCHEDULED'||Date.parse(game.date)<=now)return;
   const result=CookNBAGameFirst.analyze(game,feed,injuries,rosters,context,now,{count:CookNBAGameFirst.BOARD_RUNS,recommendationRowsOnly:true,mainOnly});
   if(result.gameOutcomes)gameOutcomes[String(game.id)]=result.gameOutcomes;
   diagnostics.gamesAnalyzed++;
   const sourceRows=result.rows||[];
   recordBands(result.scoreBands);
   diagnostics.modelRows+=sourceRows.length;
   for(const row of sourceRows){
    increment('simulated',row.market);
    if(!['over','under'].includes(row.side)||row.eligible!==true||row.reviewRequired)continue;
    increment('eligible',row.market);
    if(Number.isFinite(row.matchupRating?.score)&&row.matchupRating.score>=CookNBAGameFirst.minimumScore(row.market,row.side))increment('rated',row.market);
   }
   diagnostics.eligibleRows+=sourceRows.filter(r=>['over','under'].includes(r.side)&&r.eligible===true&&!r.reviewRequired).length;
   diagnostics.ratedRows+=sourceRows.filter(r=>['over','under'].includes(r.side)&&Number.isFinite(r.matchupRating?.score)&&r.matchupRating.score>=CookNBAGameFirst.minimumScore(r.market,r.side)).length;
   if(result.reason&&!sourceRows.length)diagnostics.modelUnavailableGames++;
   const rows=sourceRows.map(row=>CookNBAGameFirst.candidate(row,[],{},{mainOnly})).filter(Boolean);
   diagnostics.qualifiedRows+=rows.length;
   candidates.push(...rows);
   if(!rows.length)held.push({gameId:String(game.id),reason:result.reason||'No supported OVER or UNDER matchup meets 80/100.'});
   self.postMessage({type:'progress',requestId,completed:index+1,total:games.length});
  });
  diagnostics.marketStages=stages;
  diagnostics.scoreBands=bands;
  self.postMessage({type:'result',requestId,candidates,held,gameOutcomes,diagnostics});
 }catch(error){self.postMessage({type:'error',requestId,error:error.message||'NBA analysis unavailable.'});}
};

