/* NFL combined slips: shared-draw final scores, prop-only slips while full-game
 * legs are paused, quote blocking, provider alignment, builder/today NFL UI
 * and bumped cache tags. Research only. */
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const engine=require('./nfl_game_engine.js');
const bestSlip=require('./cross_market_best_slip.js');
const builderUI=require('./cross_market_best_slip_ui.js');
const todayUI=require('./best_slips_today_ui.js');
const providerModule=require('./nfl_combined_slip_provider.js');

const now=Date.parse('2026-12-01T20:00:00Z');
const stamp=new Date(now-60000).toISOString();
const gameDate=new Date(now+5*3600000).toISOString();
const PAUSED='Full-game legs paused until the score model is closer.';
function history(count,patch={}){
 return Array.from({length:count},(_,i)=>({gameId:'g'+i,week:i+1,
  passAttempts:35,passYards:250,rushAttempts:0,rushYards:0,targets:0,receptions:0,recYards:0,passTDs:1,...patch}));
}
function skill(team,opp,id,pos,patch={},tds=[2,1,2,1,2]){
 const rows=history(5,patch).map((r,i)=>({...r,passTDs:pos==='QB'?tds[i]:r.passTDs}));
 return {player_id:id,player:id,team,opp,pos,market:'ATD',playerAppearancesVerified:true,seasonGameStats:rows,last5GameStats:rows.slice(-5),
  availability:'ROSTER_ACTIVE',injuryReportStatus:'NOT_REPORTED',defenseOpponentRatio:{PASS:1,REC:1,RUSH:1}};
}
function lineup(){
 return [
  skill('A','B','A-qb','QB',{passAttempts:35,passYards:260,rushAttempts:4,rushYards:18},[2,1,2,1,2]),
  skill('A','B','A-wr','WR',{targets:9,receptions:6,recYards:85}),
  skill('A','B','A-te','TE',{targets:4,receptions:3,recYards:35}),
  skill('A','B','A-rb','RB',{rushAttempts:14,rushYards:60,targets:3,receptions:2,recYards:15}),
  skill('B','A','B-qb','QB',{passAttempts:32,passYards:225,rushAttempts:3,rushYards:12},[1,1,2,0,1]),
  skill('B','A','B-wr','WR',{targets:8,receptions:5,recYards:70}),
  skill('B','A','B-te','TE',{targets:5,receptions:3,recYards:40}),
  skill('B','A','B-rb','RB',{rushAttempts:16,rushYards:70,targets:2,receptions:1,recYards:10})
 ];
}
const inputTimes={games:stamp,injuries:stamp,rosters:stamp};
function propQuote(candidate,line,options={}){
 return {line_type:options.line_type??'main',bookmaker:options.bookmaker??'hardrockbet',
  line,american_odds:options.american_odds??100,display_selection:'Over '+line,
  observed_at:options.observed_at??stamp,commence_time:options.commence_time??candidate.game.date,side:options.side??'over'};
}
function gameQuote(kind,options={}){
 const market={},groups=[kind];
 if(kind==='h2h'){market.homeML=options.homeML??150;market.awayML=options.awayML??150;}
 if(kind==='spreads'){market.homeSpread=options.homeSpread??-3;market.homeATS=options.homeATS??-110;market.awayATS=options.awayATS??-110;}
 if(kind==='totals'){market.total=options.total??44.5;market.over=options.over??-110;market.under=options.under??-110;}
 return {market,groups,observedAt:options.observedAt??stamp,expiresAt:now+600000,reason:null};
}
function candidateFromOutcome({gameId,game,row,side,market,key,team='A',opp='B'}){
 return {key:key||[gameId,row.id,market,side].join('|'),playerId:row.id,name:row.id,p:{player_id:row.id,player:row.id,team,opp},
  gameId,game,fixture:{game_id:gameId,home:game.home,away:game.away,kickoff_at:game.date},
  team,opponent:opp,market,side:side||'at_least',line:null,samples:row.values,
  outcomeSetId:row.outcomeSetId,inputTimes};
}
function host(){return {innerHTML:'',listeners:{},addEventListener(type,fn){this.listeners[type]=fn},removeEventListener(type){delete this.listeners[type]}};}

(async()=>{
 // 1. Final team scores come from the same seeded draw as player outcomes.
 const records=lineup();
 const fixture={game_id:'AB',home:'A',away:'B',kickoff_at:gameDate};
 const run=engine.simulate(records,1000,123,[{id:'A-wr',market:'recYards',line:40}],{
  weatherFixture:fixture,collectSettlements:true,
  collectPlayerOutcomes:[{id:'A-wr',market:'recYards'},{id:'A-qb',market:'passTDs'},{id:'A-rb',market:'rushYards'},{id:'B-qb',market:'passTDs'},{id:'B-wr',market:'receptions'}]
 });
 assert.equal(run.modelVersion,'game-first-volume-v8-calibrated-drive-score-model');
 assert.equal(run.audit.rushingTouchdowns,true);assert.equal(run.audit.otherTouchdowns,true);
 assert.equal(run.audit.fieldGoals,true);assert.equal(run.audit.extraPoints,true);
 assert.equal(run.audit.turnovers,true);assert.equal(run.audit.driveClockModel,true);
 assert.equal(run.audit.finalScoreOutcomes,true);
 assert.equal(run.audit.scoreCalibration,'nfl-drive-score-calibration-v1');
 assert.deepEqual(run,engine.simulate(records,1000,123,[{id:'A-wr',market:'recYards',line:40}],{
  weatherFixture:fixture,collectSettlements:true,
  collectPlayerOutcomes:[{id:'A-wr',market:'recYards'},{id:'A-qb',market:'passTDs'},{id:'A-rb',market:'rushYards'},{id:'B-qb',market:'passTDs'},{id:'B-wr',market:'receptions'}]
 }),'final score draws must keep the deterministic seeded path');
 assert.equal(run.finalScores.count,1000);assert.equal(run.finalScores.homeTeam,'A');assert.equal(run.finalScores.awayTeam,'B');
 assert.equal(run.finalScores.outcomeSetId,run.outcomeSetId);
 assert.equal(run.finalScores.home.length,1000);assert.equal(run.finalScores.away.length,1000);
 assert(run.finalScores.home.every(v=>Number.isInteger(v)&&v>=0));
 assert(run.finalScores.away.every(v=>Number.isInteger(v)&&v>=0));
 assert(run.finalScores.home.some(v=>v>0)&&run.finalScores.away.some(v=>v>0));
 for(const team of ['A','B']){
  const summary=run.teams.find(t=>t.team===team);
  for(const field of ['scenarioAvgPoints','scenarioAvgRushingTds','scenarioAvgOtherTouchdowns','scenarioAvgFieldGoals','scenarioAvgFieldGoalAttempts',
   'scenarioAvgExtraPoints','scenarioAvgExtraPointAttempts','scenarioAvgTurnovers','scenarioAvgDrives','scenarioAvgTimeOfPossession'])
   assert(Number.isFinite(summary[field]),team+' '+field+' must be reported');
  assert(summary.scenarioAvgPoints>=0&&summary.scenarioAvgRushingTds>=0&&summary.scenarioAvgFieldGoals>=0);
  assert(summary.scenarioAvgDrives>=5);
 }
 assert(run.assumptions.some(text=>/Final team scores equal/.test(text)));
 assert(run.assumptions.some(text=>/drive and 60-minute clock/.test(text)));
 assert(run.assumptions.some(text=>/turnovers are drawn in the same game draw/.test(text)));
 assert(run.assumptions.some(text=>/Drive-score event rates are fitted once/.test(text)));
 const meanHome=run.finalScores.home.reduce((a,b)=>a+b,0)/run.count;
 const meanAway=run.finalScores.away.reduce((a,b)=>a+b,0)/run.count;
 assert(Math.abs(meanHome-run.teams.find(t=>t.team==='A').scenarioAvgPoints)<.11);
 assert(Math.abs(meanAway-run.teams.find(t=>t.team==='B').scenarioAvgPoints)<.11);
 const possession=run.teams.reduce((sum,t)=>sum+t.scenarioAvgTimeOfPossession,0);
 assert(Math.abs(possession-3600)<=2,'drive clock must describe one 60-minute game');
 const wrOutcome=run.playerOutcomes.find(r=>r.id==='A-wr'&&r.market==='recYards');
 const qbOutcome=run.playerOutcomes.find(r=>r.id==='A-qb'&&r.market==='passTDs');
 const rbOutcome=run.playerOutcomes.find(r=>r.id==='A-rb'&&r.market==='rushYards');
 for(const row of [wrOutcome,qbOutcome,rbOutcome]){
  assert.equal(row.outcomeSetId,run.outcomeSetId);
  assert.equal(row.values.length,1000);
 }
 // Final scores and prop outcomes are aligned by trial index in one draw.
 let wrWins=0,totalOverWins=0,both=0;
 for(let i=0;i<run.count;i++){
  const wr=wrOutcome.values[i]>10.5;
  const over=run.finalScores.home[i]+run.finalScores.away[i]>44.5;
  if(wr)wrWins++;if(over)totalOverWins++;if(wr&&over)both++;
 }
 assert(wrWins>0&&totalOverWins>0);
 assert(both>=0&&both<=Math.min(wrWins,totalOverWins));

 // 2. NFL full-game legs are paused, with a clear reason; prop-only slips still form.
 const game={id:'AB',home:'A',away:'B',date:gameDate,status:'STATUS_SCHEDULED'};
 const wrCandidate=candidateFromOutcome({gameId:'AB',game,row:wrOutcome,side:'at_least',market:'recYards'});
 const qbCandidate=candidateFromOutcome({gameId:'AB',game,row:qbOutcome,side:'at_least',market:'passTDs'});
 const gameOutcomes={AB:{gameId:'AB',outcomeSetId:run.outcomeSetId,home:run.finalScores.home,away:run.finalScores.away,
  homeTeam:'A',awayTeam:'B',date:gameDate,status:'STATUS_SCHEDULED',inputTimes}};
 const quoteFor=candidate=>{
  if(candidate.playerId==='A-wr'&&candidate.market==='recYards'&&candidate.side==='at_least')return propQuote(candidate,10.5);
  if(candidate.playerId==='A-qb'&&candidate.market==='passTDs'&&candidate.side==='at_least')return propQuote(candidate,0.5);
  return null;
 };
 for(const kind of ['h2h','spreads','totals']){
  const result=bestSlip.generate({sport:'NFL',count:2,stake:10,now,gameIds:['AB'],propCandidates:[wrCandidate,qbCandidate],
   gameOutcomes,gameQuotes:{AB:gameQuote(kind)},getMainQuote:quoteFor});
  assert.equal(result.available,true,kind+': '+result.reason);
  assert.equal(result.sport,'NFL');assert.equal(result.legs.length,2);
  assert(result.legs.every(leg=>leg.legType==='prop'),'NFL slips must use player props only while full-game legs are paused');
  assert(!result.legs.some(leg=>leg.legType==='game'),kind+' full-game leg must be blocked');
  assert(result.exclusions.some(row=>row.key==='game|AB'&&row.reason===PAUSED),kind+' must show the paused reason');
  assert(result.limits.some(line=>/full-game legs.*paused until the score model is closer/i.test(line)));
  assert(result.limits.some(line=>/Uncalibrated model chances/.test(line)));
  assert(result.limits.some(line=>/NBA and NFL legs are never mixed/.test(line)));
  assert.equal(result.calibrated,false);assert.equal(result.researchOnly,true);
  assert.equal(result.sameGameGroups,1);
  const group=result.gameGroups.find(g=>g.gameId==='AB');
  assert.equal(group.legs,2);assert.equal(group.count,1000);
  // Two same-game prop legs are counted jointly on the same trial indices.
  let joint=0;
  for(let i=0;i<run.count;i++)if(wrOutcome.values[i]>10.5&&qbOutcome.values[i]>0.5)joint++;
  assert(Math.abs(group.allWinFrequency-joint/run.count)<1e-12);
  assert(Math.abs(result.jointWinProbability-joint/run.count)<1e-12);
  assert(Math.abs(result.expectedProfitPerUnit-(joint/run.count*result.totalDecimal-1))<1e-12);
 }
 // With only full-game outcomes and no props, no slip forms and the paused reason is shown.
 const onlyGame=bestSlip.generate({sport:'NFL',count:2,stake:10,now,gameIds:['AB'],propCandidates:[],
  gameOutcomes,gameQuotes:{AB:gameQuote('totals')},getMainQuote:()=>null});
 assert.equal(onlyGame.available,false);
 assert(onlyGame.exclusions.some(row=>row.reason===PAUSED));

 // 3. Quote blocking and unsettleable legs are excluded with clear reasons.
 {
  const stale=bestSlip.generate({sport:'NFL',count:2,stake:10,now,gameIds:['AB'],propCandidates:[wrCandidate,qbCandidate],
   gameOutcomes,gameQuotes:{AB:gameQuote('totals')},getMainQuote:c=>propQuote(c,10.5,{observed_at:new Date(now-16*60000).toISOString()})});
  assert.equal(stale.available,false);
  assert(stale.exclusions.some(row=>row.reason==='Fresh Hard Rock main-line quote is required.'));
  assert(stale.exclusions.some(row=>row.reason===PAUSED));
  const noDraw={...wrCandidate,samples:null};
  const blocked=bestSlip.generate({sport:'NFL',count:2,stake:10,now,gameIds:['AB'],propCandidates:[noDraw,qbCandidate],
   gameOutcomes,gameQuotes:{AB:gameQuote('totals')},getMainQuote:quoteFor});
  assert.equal(blocked.available,false);
  assert(blocked.exclusions.some(row=>/Aligned shared-draw outcomes are unavailable/.test(row.reason)));
  const anytime={...wrCandidate,key:'ATD|A-wr',market:'anytime_td',side:'winner',samples:[1,1,0,1]};
  const blockedTD=bestSlip.generate({sport:'NFL',count:2,stake:10,now,gameIds:['AB'],propCandidates:[anytime,qbCandidate],
   gameOutcomes,gameQuotes:{AB:gameQuote('totals')},getMainQuote:quoteFor});
  assert.equal(blockedTD.available,false);
  assert(blockedTD.exclusions.some(row=>/Anytime TD is not settled from the shared NFL game draws/.test(row.reason)));
  for(const bad of [{line_type:'alternate'},{line_type:'milestone'},{bookmaker:'draftkings'},
   {american_odds:50},{american_odds:-50},{observed_at:new Date(now+60000).toISOString()},
   {commence_time:new Date(now-60000).toISOString()}]){
   const blockedQuote=bestSlip.generate({sport:'NFL',count:2,stake:10,now,gameIds:['AB'],propCandidates:[wrCandidate,qbCandidate],
    gameOutcomes,gameQuotes:{AB:gameQuote('totals')},getMainQuote:c=>propQuote(c,c.market==='recYards'?10.5:.5,bad)});
   assert(blockedQuote.exclusions.some(row=>row.reason==='Fresh Hard Rock main-line quote is required.'),JSON.stringify(bad));
  }
 }

 // 4. Shared provider feeds aligned player samples and final score draws; prop-only slip forms.
 {
  const fakeWorkerFactory=()=>{
   const worker={onmessage:null,onerror:null,terminate(){},
    postMessage(request){
     const result=engine.simulate(request.players,request.count,request.seed,request.selected,request.options);
     worker.onmessage({data:{requestId:request.requestId,result}});
    }};
   return worker;
  };
  const state={ready:true,signature:'nfl-test',fixtures:[fixture],records,
   candidates:[{key:'ATD|A-wr',p:records[1],fixture,market:'anytime_td',side:'winner',line:null,scenarioRate:null}]};
  const provider=providerModule.create({getState:()=>state,workerFactory:fakeWorkerFactory,now:()=>now});
  const payload=await provider.getCandidates({sport:'NFL'});
  assert.equal(payload.ready,true,payload.reason);
  const outcomeSetId=payload.gameOutcomes.AB.outcomeSetId;
  assert.equal(payload.gameOutcomes.AB.home.length,10000);
  assert.equal(payload.gameOutcomes.AB.away.length,10000);
  assert.equal(payload.gameOutcomes.AB.homeTeam,'A');assert.equal(payload.gameOutcomes.AB.awayTeam,'B');
  const recRow=payload.candidates.find(c=>c.playerId==='A-wr'&&c.market==='recYards'&&c.side==='at_least');
  const ptdRow=payload.candidates.find(c=>c.playerId==='A-qb'&&c.market==='passTDs'&&c.side==='at_least');
  assert(recRow&&recRow.samples.length===10000&&recRow.outcomeSetId===outcomeSetId);
  assert(ptdRow&&ptdRow.samples.length===10000&&ptdRow.outcomeSetId===outcomeSetId);
  assert(payload.candidates.some(c=>c.market==='anytime_td'&&c.samples===null));
  const result=bestSlip.generate({sport:'NFL',count:2,stake:10,now,gameIds:['AB'],
   propCandidates:payload.candidates,gameOutcomes:payload.gameOutcomes,
   gameQuotes:{AB:gameQuote('totals')},getMainQuote:c=>{
    if(c.market==='recYards'&&c.side==='at_least')return propQuote(c,10.5);
    if(c.market==='passTDs'&&c.side==='at_least')return propQuote(c,0.5);
    return null;
   }});
  assert.equal(result.available,true,result.reason);
  assert(result.legs.every(leg=>leg.legType==='prop'));
  assert(result.legs.some(leg=>leg.legType==='prop'&&leg.name==='A-wr'));
  assert(!result.legs.some(leg=>leg.legType==='game'));
  assert(result.exclusions.some(row=>row.reason===PAUSED));
  assert(result.exclusions.some(row=>/Anytime TD is not settled from the shared NFL game draws/.test(row.reason)));
  assert(result.exclusions.some(row=>/Fresh Hard Rock main-line quote is required/.test(row.reason)));
 }

 // 5. Builder and Best slips today render NFL prop-only slips with the paused notice.
 {
  const payload={ready:true,signature:'nfl-ui',candidates:[wrCandidate,qbCandidate],
   gameOutcomes:{AB:{gameId:'AB',outcomeSetId:run.outcomeSetId,home:run.finalScores.home,away:run.finalScores.away,
    homeTeam:'A',awayTeam:'B',date:gameDate,status:'STATUS_SCHEDULED',inputTimes}}};
  const builderRoot=host(),todayRoot=host(),added=[];
  let builderGameMarketCalls=0,todayGameMarketCalls=0;
  const builder=builderUI.create({root:builderRoot,sport:'NFL',now:()=>now,signedIn:()=>true,
   quickSlip:{add:pick=>added.push(pick)},
   getCandidates:async opts=>{assert.equal(opts.sport,'NFL');return payload;},
   preparePropQuotes:async()=>{},getMainQuote:quoteFor,loadGameMarket:async()=>{builderGameMarketCalls++;return gameQuote('totals');}});
  assert.match(builderRoot.innerHTML,/option value="NFL" selected/);
  assert.match(builderRoot.innerHTML,/NFL full-game legs paused/);
  assert.match(builderRoot.innerHTML,/Full-game legs paused until the score model is closer\./);
  await builder.loadGames();
  assert.deepEqual(builder.getState().games.map(g=>g.id),['AB']);
  builder.setCount(2);builder.setStake('25');
  const built=await builder.generate();
  assert.equal(built.available,true,built.reason);
  assert.equal(built.sport,'NFL');assert.equal(built.stake,25);
  assert.equal(builderGameMarketCalls,0,'paused NFL full-game markets must not pull full-game quotes');
  assert(built.legs.every(leg=>leg.legType==='prop'));
  assert(!built.legs.some(leg=>leg.legType==='game'));
  assert(built.exclusions.some(row=>row.reason===PAUSED));
  assert.match(builderRoot.innerHTML,/Sport:<\/strong> NFL/);
  assert.match(builderRoot.innerHTML,/Same-game legs are counted jointly/);
  assert.match(builderRoot.innerHTML,/NFL full-game legs paused/);
  assert.equal(builder.add(),true);
  assert.equal(added.length,2);
  assert(added.every(pick=>pick.sport==='NFL'));
  assert.equal(added[0].researchMethod,'nfl-cross-market-best-slip');
  const today=todayUI.create({root:todayRoot,sport:'NFL',now:()=>now,signedIn:()=>true,
   getCandidates:async opts=>{assert.equal(opts.sport,'NFL');return payload;},
   preparePropQuotes:async()=>{},getMainQuote:quoteFor,loadGameMarket:async()=>{todayGameMarketCalls++;return gameQuote('totals');}});
  assert.match(todayRoot.innerHTML,/NFL full-game legs paused/);
  assert.match(todayRoot.innerHTML,/Full-game legs paused until the score model is closer\./);
  const todayResult=await today.load();
  assert.equal(todayResult.available,true,todayResult.reason);
  assert.equal(todayResult.sport,'NFL');
  assert.equal(todayGameMarketCalls,0,'paused NFL full-game markets must not pull full-game quotes');
  assert(todayResult.slips.length>=1);
  assert(todayResult.slips.every(slip=>slip.sport==='NFL'&&slip.legs.every(leg=>leg.sport==='NFL'&&leg.legType==='prop')));
  assert.match(todayRoot.innerHTML,/NFL full-game legs paused/);
  assert.match(todayRoot.innerHTML,/NFL slips only: NBA and NFL legs are never mixed in one slip/);
  assert.match(todayRoot.innerHTML,/Short slip/);
  let opened=null;
  today.destroy();builder.destroy();
  // One-tap open passes the NFL sport preset back to the builder.
  const todayRoot2=host(),builderRoot2=host();
  const builder2=builderUI.create({root:builderRoot2,now:()=>now,signedIn:()=>true,sport:'NBA',
   getCandidates:async opts=>opts.sport==='NFL'?payload:{ready:true,signature:'nba',candidates:[],gameOutcomes:{}},
   preparePropQuotes:async()=>{},getMainQuote:quoteFor,loadGameMarket:async()=>gameQuote('totals')});
  const today2=todayUI.create({root:todayRoot2,sport:'NFL',now:()=>now,signedIn:()=>true,
   getCandidates:async()=>payload,preparePropQuotes:async()=>{},getMainQuote:quoteFor,
   loadGameMarket:async()=>gameQuote('totals'),onOpenSlip:async preset=>{opened=preset;return builder2.openPreset(preset);}});
  await today2.load();
  await todayRoot2.listeners.click({target:{closest:()=>({dataset:{bestSlipOpen:'0'}})}});
  assert.equal(opened.sport,'NFL');
  assert.equal(builder2.getState().sport,'NFL');
  today2.destroy();builder2.destroy();
 }

 // 6. Pages carry the NFL combined section, wiring and bumped cache tags.
 {
  const html=fs.readFileSync(path.join(__dirname,'index.html'),'utf8');
  assert(html.includes('id="nfl-best-slips-today"')&&html.includes('id="nfl-best-slips-today-builder"'));
  assert(html.includes('id="nfl-best-slip"')&&html.includes('id="nfl-best-slip-builder"'));
  assert(html.includes('v=20261228-nfl-score-calibration-v1'));
  assert(!html.includes('v=20261228-nfl-combined-slips-v1'));
  assert(html.includes('cross_market_best_slip.js?v=20261228-nba-best-slip-honest-v1'));
  assert(html.includes('cross_market_best_slip_ui.js?v=20261228-nba-best-slip-honest-v1'));
  assert(html.includes('best_slips_today_ui.js?v=20261228-nba-best-slip-honest-v1'));
  assert(html.includes('nfl_score_calibration.js?v=20261228-nfl-score-calibration-v1'));
  assert(html.includes('nfl_combined_slip_provider.js?v=20261228-nfl-score-calibration-v1'));
  assert(html.includes('nfl_game_engine.js?v=20261228-nfl-score-calibration-v1'));
  assert(html.includes('nfl_game_worker.js?v=20261228-nfl-score-calibration-v1'));
  assert(html.includes("PropShopCrossMarketBestSlipUI.create({root:nflBestSlipRoot,sport:'NFL'"));
  assert(html.includes("PropShopBestSlipsTodayUI.create({root:nflBestSlipsTodayRoot,sport:'NFL'"));
  assert(html.indexOf('nfl_score_calibration.js')<html.indexOf('nfl_game_engine.js'));
  assert(html.indexOf('cross_market_best_slip.js')<html.indexOf('nfl_combined_slip_provider.js'));
  const nba=fs.readFileSync(path.join(__dirname,'nba.html'),'utf8');
  assert(nba.includes('cross_market_best_slip.js?v=20261228-nba-best-slip-honest-v1'));
  assert(nba.includes('cross_market_best_slip_ui.js?v=20261228-nba-best-slip-honest-v1'));
  assert(nba.includes('best_slips_today_ui.js?v=20261228-nba-best-slip-honest-v1'));
  assert(!nba.includes('v=20261228-nfl-combined-slips-v1'));
  const worker=fs.readFileSync(path.join(__dirname,'nfl_game_worker.js'),'utf8');
  assert(worker.includes('nfl_score_calibration.js?v=20261228-nfl-score-calibration-v1'));
  assert(worker.includes('nfl_game_engine.js?v=20261228-nfl-score-calibration-v1'));
  assert(worker.indexOf('nfl_score_calibration.js')<worker.indexOf('nfl_game_engine.js'));
  const analyst=fs.readFileSync(path.join(__dirname,'analyst.html'),'utf8');
  assert(analyst.includes('nfl_score_calibration.js?v=20261228-nfl-score-calibration-v1'));
  assert(analyst.includes('nfl_game_engine.js?v=20261228-nfl-score-calibration-v1'));
 }
 console.log('NFL combined slips: calibrated shared-draw final scores, paused full-game legs, prop-only NFL slips, quote blocking, provider alignment, builder/today UI notices and cache tags PASS');
})().catch(error=>{console.error(error);process.exit(1)});
