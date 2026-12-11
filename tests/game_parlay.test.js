'use strict';
const assert=require('node:assert/strict');
const {evaluate,generate}=require('../game_parlay.js');
const engine=require('../game_odds_engine.js');
const result={sport:'NFL',runCount:100000,audit:{passed:true},jointScores:{'28,10':40000,'14,17':30000,'20,20':20000,'10,24':10000}};
const games=[{id:'a',result},{id:'b',result}];
const side={gameId:'a',market:'ATS',side:'home',line:3};
const total={gameId:'a',market:'TOTAL',side:'over',line:35};
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-10, a+' != '+b);
near(evaluate(games,[side]).allWin,.6);
near(evaluate(games,[side]).allPush,.3);
near(evaluate(games,[side]).winWithPush,0);
near(evaluate(games,[side,total]).allWin,.6);
near(evaluate(games,[side,{...total,gameId:'b'}]).allWin,.36);
assert.throws(()=>evaluate(games,[side,{gameId:'a',market:'ML',side:'home'}]),/One side/);
assert.throws(()=>evaluate([{id:'a',result:{...result,jointScores:{'10,10':99999}}}],[side]),/count mismatch/);
assert.throws(()=>evaluate([{id:'a',result:{...result,audit:{passed:false}}}],[side]),/Audited/);
assert.throws(()=>evaluate(games,[{...side,line:null}]),/Explicit/);
const generated=generate(games,[side,total,{...total,gameId:'b'}],{size:2,mode:'same'});
near(generated.best.allWin,.6);assert.equal(generated.examined,1);
assert.equal(generate(games,[side,total],{size:2,mode:'multi'}).best,null);
// Engine output must remain identical when paired-score capture is enabled.
const model={sport:'NFL',home:'A',away:'B',projectedHome:24,projectedAway:20,residuals:Array.from({length:100},(_,i)=>({homeError:i%9-4,awayError:i%7-3})),sample:{homeGames:8,awayGames:8,residualGames:100}};
const raw=engine.simulate(model,{homeSpread:-3,total:44},100000,123);
const captured=engine.simulate(model,{homeSpread:-3,total:44},100000,123,{captureJointScores:true});
const {jointScores,...rest}=captured;
assert.deepEqual(rest,raw);
assert.equal(Object.values(jointScores).reduce((a,b)=>a+b,0),100000);
const actual=evaluate([{id:'a',result:captured}],[{...side,line:-3}]);
near(actual.allWin,captured.markets.find(m=>m.key==='homeATS').win);
console.log('Game parlay joint settlement, cross-game independence, push handling, rejection and engine parity PASS');

const {groupKey,gradeLeg}=require('../game_parlay.js');
// A lower-hit, better-priced side wins the EV search, with pushes returning stake.
const lowHit={gameId:'a',market:'ML',side:'away',odds:300};
const shortSide={...side,odds:-400};
const pricedTotal={...total,gameId:'b',odds:100};
const value=generate(games,[shortSide,lowHit,pricedTotal],{size:2,mode:'multi'});
assert.equal(value.best.legs[0].side,'away');
near(value.best.allWin,.24);
near(value.best.estimatedEV,(.4*4+.2)*(.6*2)-1);
assert.equal(value.best.status,'PRICED_ESTIMATE_UNCALIBRATED');
const marketPass=generate(games,[{...side,odds:-500},{...pricedTotal,odds:-500}],{size:2});
assert.equal(marketPass.best,null);
assert.equal(marketPass.status,'PASS_NO_POSITIVE_ESTIMATED_VALUE');
// A same-game quote is used directly; multiplying leg prices would be incorrect.
const twoHalf=[{...side,line:3.5,odds:-120},{...total,line:35.5,odds:-120}];
const q=generate(games,twoHalf,{size:2,mode:'same',groupQuotes:{[groupKey(twoHalf)]:220}});
near(q.best.sportsbookDecimal,3.2);
near(q.best.estimatedEV,.6*3.2-1);
const withPush=[side,{...total,side:'under',line:40}];
const noReprice=generate(games,withPush,{size:2,mode:'same',groupQuotes:{[groupKey(withPush)]:220}});
assert.equal(noReprice.best.status,'UNPRICED_RESEARCH');
assert.equal(noReprice.best.estimatedEV,null);
assert.equal(gradeLeg(side,14,17),0);
assert.equal(gradeLeg(total,17,18),0);
assert.equal(gradeLeg({...total,side:'under'},17,19),-1);
assert.throws(()=>gradeLeg(side,NaN,20),/Invalid final/);
assert.throws(()=>generate(games,[{...side,odds:99},pricedTotal],{size:2}),/American odds/);
console.log('Game parlay priced EV, quote handling and final scores PASS');

const {gradeTicket}=require('../game_parlay.js');
const pushKey=groupKey(withPush);
const refundTerms={[pushKey]:{odds:220,pushRule:'refund'}};
const refund=generate(games,withPush,{size:2,mode:'same',groupQuotes:refundTerms}).best;
near(refund.estimatedEV,.4*3.2+.5-1);
const repricedTerms={[pushKey]:{odds:220,pushRule:'reprice',sideOdds:100,totalOdds:-200}};
const repriced=generate(games,withPush,{size:2,mode:'same',groupQuotes:repricedTerms}).best;
near(repriced.estimatedEV,.4*3.2+.2*2+.3*1.5-1);
const grade=(ticket,h,a)=>gradeTicket({...ticket,bookPrice:ticket.sportsbookDecimal},new Map([['a',[h,a]]]));
assert.deepEqual(grade(refund,20,20),{legs:[1,0],status:'Push',units:0});
assert.deepEqual(grade(repriced,20,20),{legs:[1,0],status:'Win with push',units:1});
assert.deepEqual(grade(repriced,14,17),{legs:[0,1],status:'Win with push',units:.5});
assert.deepEqual(grade(repriced,10,24),{legs:[-1,1],status:'Loss',units:-1});
near(grade(repriced,28,10).units,2.2);
assert.equal(gradeTicket(repriced,new Map()).status,'Pending');
console.log('Book-specific refunds, survivor payouts and final grading PASS');

const {audit}=require('../scripts/audit_game_parlay.cjs');
const kickoff='2026-12-11T20:00:00Z', createdAt=Date.parse(kickoff)-10000;
const frozen={sport:'NFL',createdAt,legs:repriced.legs.map(l=>({...l,kickoff})),allWin:repriced.allWin,
 bookPrice:repriced.sportsbookDecimal,settlementTerms:repriced.settlementTerms};
const exportData={version:1,sport:'NFL',exportedAt:Date.parse(kickoff)+86400000,resultSource:'game_score_results',
 tickets:[{...frozen,createdAt:createdAt+500,allWin:.99},frozen],finals:{a:[20,20]}};
const snapshot=JSON.stringify(exportData);
const auditReport=audit(exportData);
assert.equal(JSON.stringify(exportData),snapshot);
assert.equal(auditReport.duplicateSelections,1);
near(auditReport.tickets.meanPredicted,.4);
near(auditReport.tickets.brier,.16);
near(auditReport.tickets.netUnits,1);
assert.equal(auditReport.legs.TOTAL.allWin,0);
assert.equal(audit({...exportData,finals:{}}).pending,1);
assert.throws(()=>audit({...exportData,tickets:[{...frozen,createdAt:Date.parse(kickoff)}]}),/Post-start/);
assert.throws(()=>audit({...exportData,exportedAt:createdAt+700}),/before scheduled kickoff/);
console.log('Prefinal leakage checks, deduplicated calibration and immutable audit PASS');

const {comparison}=require('../scripts/compare_game_parlay.cjs');
const plan={sport:'NFL',incumbent:'a'.repeat(64),challenger:'b'.repeat(64),
 frozenAt:'2026-01-01T00:00:00Z',start:'2026-01-05T00:00:00Z',end:'2026-04-06T00:00:00Z'};
const finals={}, forecasts=[];
for(let week=0;week<12;week++){
 const kick=Date.parse(plan.start)+(7*week+1)*86400000;
 for(let j=0;j<10;j++){
  const id='w'+week+'g'+j,kickoff=new Date(kick).toISOString();
  finals[id]=j<5?[36,10]:[10,36];
  forecasts.push({sport:'NFL',capturedAt:new Date(kick-3600000).toISOString(),incumbentModel:plan.incumbent,
   challengerModel:plan.challenger,incumbent:.5,challenger:j<5?.8:.2,
   legs:[{...side,gameId:id,kickoff},{...total,gameId:id,kickoff}]});
 }
}
const finalEvidence={sport:'NFL',source:'game_score_results',observedAt:'2026-04-07T00:00:00Z',finals};
const challenger=comparison(plan,forecasts,finalEvidence);
assert.equal(challenger.status,'IMPROVEMENT_FOR_REVIEW');
assert.equal(challenger.weeks,12);
near(challenger.brier.delta,-.21);
assert.ok(challenger.logLoss.weekly95[1]<0);
assert.equal(comparison(plan,forecasts.map(r=>({...r,challenger:1-r.challenger})),finalEvidence).status,'NO_DEMONSTRATED_IMPROVEMENT');
assert.equal(comparison(plan,forecasts.slice(0,15),finalEvidence).status,'INSUFFICIENT_HOLDOUT');
const incomplete={...finalEvidence,finals:{...finals}};delete incomplete.finals.w0g0;
assert.equal(comparison(plan,forecasts,incomplete).status,'INSUFFICIENT_HOLDOUT');
assert.throws(()=>comparison(plan,[{...forecasts[0],capturedAt:forecasts[0].legs[0].kickoff}],finalEvidence),/after kickoff/);
assert.throws(()=>comparison({...plan,frozenAt:plan.start},forecasts,finalEvidence),/before opening/);
assert.throws(()=>comparison(plan,[forecasts[0],forecasts[0]],finalEvidence),/Duplicate/);
console.log('Paired prospective model gate, minimum coverage and leakage contracts PASS');

const {freeze}=require('../scripts/freeze_game_parlay_forecasts.cjs');
const {capturedAt:recordedAt,...uncaptured}=forecasts[0];
const batch=freeze(plan,[uncaptured],Date.parse(recordedAt));
assert.equal(JSON.parse(batch.json)[0].capturedAt,recordedAt);
assert.match(batch.sha256,/^[a-f0-9]{64}$/);
assert.throws(()=>freeze(plan,[forecasts[0]],Date.parse(recordedAt)),/cannot be timestamped again/);
assert.throws(()=>freeze(plan,[uncaptured],Date.parse(uncaptured.legs[0].kickoff)),/after kickoff/);
console.log('Write-once prospective batch timestamp and digest contracts PASS');

const {capture}=require('../scripts/capture_game_parlay_research.cjs');
const opened=Date.parse('2026-12-11T19:00:00Z');
const nextKickoff=new Date(opened+3600000).toISOString();
const slate={generated_at:new Date(opened-300000).toISOString(),
 games:[{game_id:'later',kickoff_at:new Date(opened+7200000).toISOString(),home:'H',away:'A'},
  {game_id:'next',kickoff_at:nextKickoff,home:'H',away:'B'}]};
const captureAPI={nflGame(g,_,meta){assert.equal(g.game_id,'next');assert.equal(meta.live,true);return g;},
 simulate(_,market,draws,seed,options){assert.deepEqual(market,{});assert.equal(draws,100000);
  assert.equal(seed,6472026);assert.equal(options.captureJointScores,true);
  return {...result,jointScores:{'27,24':40000,'34,20':30000,'20,10':20000,'10,24':10000}};
 }};
const acquired=capture('NFL',[slate,{}],{api:captureAPI,now:()=>opened});
assert.equal(acquired.status,'CAPTURED');
assert.equal(acquired.gameId,'next');
near(acquired.joint,.3);
near(acquired.independenceControl,.35);
assert.equal(capture('NFL',[slate,{}],{api:captureAPI,now:()=>opened+25*3600000}).status,'SKIP_STALE_SLATE');
let calls=0;
assert.equal(capture('NFL',[slate,{}],{api:captureAPI,now:()=>calls++>=2?Date.parse(nextKickoff):opened}).status,'SKIP_GAME_STARTED_BEFORE_CAPTURE');
assert.equal(capture('NBA',[{...slate,games:[{id:'N',date:nextKickoff,status:'STATUS_SCHEDULED',home:'H',away:'A'}]}],
 {api:{nbaGame(){return {rotationFallback:true};}},now:()=>opened}).status,'SKIP_NBA_ROTATION_OR_STRENGTH_UNAVAILABLE');
console.log('Prospective selection, exact score samples and stale/start exclusions PASS');

const {grade:gradeCapture}=require('../scripts/grade_game_parlay_research.cjs');
const snapshotBefore=JSON.stringify(acquired);
const post={generated_at:new Date(opened+5*3600000).toISOString(),games:{next:{home:34,away:20}}};
const settled=gradeCapture(acquired,post);
assert.equal(settled.status,'SETTLED_RESEARCH');
assert.equal(settled.allWin,1);
near(settled.brier.joint,.49);
near(settled.brier.independenceControl,.4225);
assert.equal(JSON.stringify(acquired),snapshotBefore);
assert.equal(gradeCapture(acquired,{...post,generated_at:acquired.kickoff}).status,'PENDING_RESULTS');
assert.equal(gradeCapture(acquired,{...post,games:{}}).status,'PENDING_RESULTS');
assert.throws(()=>gradeCapture({...acquired,capturedAt:acquired.kickoff},post),/late pregame capture/);
console.log('Independent prospective results and capture preservation PASS');

const supportedNBA={...slate,games:[
 {id:'unsupported',date:nextKickoff,status:'STATUS_SCHEDULED',home:'H',away:'A'},
 {id:'supported',date:new Date(opened+7200000).toISOString(),status:'STATUS_SCHEDULED',home:'H',away:'B'}
]};
const alternate=capture('NBA',[supportedNBA],{now:()=>opened,api:{
 nbaGame(g){return g.id==='unsupported'?{strengthError:'Missing evidence'}:{possessionModel:{strengthAnchor:{}}};},
 simulate(){return {sport:'NBA',runCount:100000,audit:{passed:true},jointScores:{'130,110':100000}};}
}});
assert.equal(alternate.gameId,'supported');
assert.deepEqual(alternate.skipped,[{gameId:'unsupported',reason:'Missing evidence'}]);

const {boardCandidates}=require('../game_parlay');
const priceClock=Date.parse('2026-12-11T19:00:00Z'), priceKickoff='2026-12-11T20:00:00Z';
const bookGames=[{id:'g1',home:'H',away:'A',date:priceKickoff}];
const freshOffer={gameId:'g1',home:'H',away:'A',kickoff:priceKickoff,bookmaker:'Hard Rock Bet',
 active:true,period:'full_game_including_overtime',market:'ATS',side:'home',line:-3.5,odds:-110,
 observedAt:'2026-12-11T18:50:00Z'};
const board={version:1,sport:'NFL',bookmaker:'Hard Rock Bet',generatedAt:'2026-12-11T18:55:00Z',quotes:[freshOffer]};
const offers=overrides=>boardCandidates({...board,quotes:overrides},bookGames,'NFL',priceClock);
assert.deepEqual(offers([freshOffer]).map(x=>[x.line,x.odds]),[[-3.5,-110]]);
assert.equal(offers([freshOffer,{...freshOffer,line:-5.5,odds:135}]).length,2);
assert.equal(offers([{...freshOffer,observedAt:'2026-12-11T17:50:00Z'}]).length,0);
assert.equal(offers([{...freshOffer,observedAt:'2026-12-11T18:56:00Z'}]).length,0);
assert.equal(offers([{...freshOffer,away:'B'}]).length,0);
assert.equal(offers([{...freshOffer,kickoff:'2026-12-11T20:05:00Z'}]).length,0);
assert.equal(offers([{...freshOffer,bookmaker:'Other Book'}]).length,0);
assert.equal(offers([{...freshOffer,period:'regulation'}]).length,0);
assert.equal(offers([{...freshOffer,active:false}]).length,0);
assert.equal(offers([{...freshOffer,odds:0}]).length,0);
assert.equal(offers([freshOffer,{...freshOffer,odds:120}]).length,0);
assert.equal(offers([freshOffer,{...freshOffer,observedAt:'2026-12-11T18:51:00Z',odds:120}])[0].odds,120);
assert.equal(boardCandidates(board,bookGames,'NBA',priceClock).length,0);
assert.equal(boardCandidates(board,bookGames,'NFL',Date.parse(priceKickoff)).length,0);
console.log('Published quote freshness, identity and alternate-line contracts PASS');

const {generateResearchSlate}=require('../game_parlay');
const slateGames=Array.from({length:30},(_,i)=>({id:'slate-'+i,result}));
const wide=generateResearchSlate(slateGames,{size:5});
assert.equal(wide.status,'UNPRICED_RESEARCH');
assert.equal(wide.best.legs.length,5);
near(wide.best.allWin,.4*.4*.6);
near(wide.best.allWin,evaluate(slateGames,wide.best.legs).allWin);
assert.equal(wide.best.sportsbookDecimal,null);
const sameResearch=generateResearchSlate(slateGames,{size:2,mode:'same'});
near(sameResearch.best.allWin,.4);
assert.equal(sameResearch.best.gameCount,1);
assert.equal(generateResearchSlate(slateGames,{size:2,mode:'same',markets:['ML']}).best,null);
const moneylines=generateResearchSlate(slateGames,{size:5,markets:['ML'],mode:'multi'});
assert.ok(moneylines.best.legs.every(l=>l.market==='ML'));
near(moneylines.best.allWin,.4**5);
const short=slateGames.slice(0,4);
const explicit=short.flatMap(({id:gameId})=>[
 {gameId,market:'ML',side:'home'},{gameId,market:'ML',side:'away'},
 {gameId,market:'ATS',side:'home',line:-4.5},{gameId,market:'ATS',side:'away',line:4.5},
 {gameId,market:'TOTAL',side:'over',line:35.5},{gameId,market:'TOTAL',side:'under',line:35.5}
]);
for(const mode of ['mixed','same','multi'])for(const size of [2,3,4,5]){
 const fast=generateResearchSlate(short,{size,mode}).best;
 const exhaustive=generate(short,explicit,{size,mode}).best;
 near(fast?.allWin??0,exhaustive?.allWin??0);
}
console.log('Odds-free full slate optimizer matches exhaustive search across modes and leg counts');

const recorded=capture('NFL',[slate,{}],{now:()=>opened,
 api:{nflGame(g){return g;},simulate(){return result;}},
 settings:{size:3,mode:'mixed',markets:['ML','ATS','TOTAL']}});
assert.equal(recorded.schema,2);
assert.equal(recorded.status,'CAPTURED');
assert.equal(recorded.legs.length,3);
assert.equal(new Set(recorded.legs.map(l=>l.gameId)).size,2);
assert.equal(recorded.simulations.length,2);
const selectedSlate=slate.games.map(g=>({id:g.game_id,result}));
near(recorded.joint,generateResearchSlate(selectedSlate,{size:3}).best.allWin);
const appFinals={generated_at:post.generated_at,games:{next:{home:28,away:10},later:{home:28,away:10}}};
const appGrade=gradeCapture(recorded,appFinals);
assert.equal(appGrade.status,'SETTLED_RESEARCH');
assert.equal(appGrade.legs.length,3);
assert.equal(gradeCapture(recorded,{...appFinals,games:{next:{home:28,away:10}}}).status,'PENDING_RESULTS');
assert.throws(()=>gradeCapture({...recorded,simulations:[]},appFinals),/Malformed or late app leg/);
assert.equal(capture('NFL',[slate,{}],{now:()=>opened,api:{nflGame(g){return g;},simulate(){return result;}},
 settings:{size:5,mode:'multi',markets:['ML']}}).status,'SKIP_NO_COMPATIBLE_APP_TICKET');
console.log('App capture uses the real selector, archives full tickets, and grades only after all finals');
