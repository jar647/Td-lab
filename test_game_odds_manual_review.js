/* Manual book odds must only REPRICE the finished score distribution. */
'use strict';
const assert=require('node:assert/strict');
const engine=require('./game_odds_engine.js');
const review=require('./game_odds_manual_review.js');
const history={records:Array.from({length:140},(_,i)=>({
 season:2025,week:2+i%13,projected_home:23,projected_away:21,
 actual_home:23+Math.round(4*Math.sin(i*.6)),actual_away:21+Math.round(4*Math.cos(i*.8))
}))};
const game={game_id:'example',home:'HOME',away:'AWAY',gameday:'2099-11-01',
 projected_home_points:31,projected_away_points:14,
 model_inputs:{home:{games:8,offense:29,defense_allowed:18},
 away:{games:8,offense:17,defense_allowed:28}}};
const prepared=engine.nflGame(game,history);
prepared.trust={source_status:'RECONCILED',qb_context:{},calibration_status:'NOT_CALIBRATED'};
prepared.feedGeneratedAt=new Date().toISOString();
const result=engine.simulate(prepared,{},100000,647);
assert.equal(result.runCount,100000);
assert.equal(Object.values(result.scoreBins.margin).reduce((a,b)=>a+b,0),100000);
assert.equal(Object.values(result.scoreBins.total).reduce((a,b)=>a+b,0),100000);
const frozen=JSON.stringify({scores:result.simulated,bins:result.scoreBins,projection:result.projection});
const empty=review.analyze(prepared,result);
assert.equal(empty.summary,'NO ODDS ENTERED');
assert.equal(empty.status,'PASS');
const prices={homeML:'-130',awayML:'+110',homeSpread:-3.5,homeATS:'-110',awayATS:'-110',total:55.5,over:'-110',under:'-110'};
const compared=review.analyze(prepared,result,prices);
assert.notEqual(compared.top.key,'homeATS','An unvalidated spread must never rank first');
assert.ok(compared.rows.filter(x=>x.decision==='PLAY').every(x=>x.decisionEV<=compared.top.decisionEV),'Highest decision EV ranks first among PLAY signals');
assert.equal(compared.top.decision,'PLAY','Model-based PLAY must be available even without a calibration badge');
const home=compared.rows.find(x=>x.key==='homeML');
const away=compared.rows.find(x=>x.key==='awayML');
const ats=compared.rows.find(x=>x.key==='homeATS');
assert.equal(ats.decision,'HOLD','Unvalidated NFL ATS cannot become PLAY');
assert.equal(ats.eligible,false);
assert.match(ats.reason,/ATS calibration not validated/);
assert.ok(!compared.result.candidates.some(k=>k.endsWith('ATS')));
const onlyATS=review.analyze(prepared,result,{homeSpread:-3.5,homeATS:-110,awayATS:-110});
assert.equal(onlyATS.status,'HOLD');assert.equal(onlyATS.top,null);assert.match(onlyATS.summary,/ATS calibration/);
assert.equal(onlyATS.rows.find(x=>x.key==='homeATS').win,ats.win);
assert.equal(home.win,away.loss,'Moneyline settlements share one distribution');
assert.ok(home.ev>.08&&home.modelEdge>.05);
assert.equal(compared.result.markets.length,6);
assert.equal(JSON.stringify({scores:result.simulated,bins:result.scoreBins,projection:result.projection}),frozen,
 'Manual odds comparison must never mutate the saved simulation');
assert.deepEqual(compared.result.simulated,result.simulated);
assert.deepEqual(compared.result.scoreBins,result.scoreBins);
const badBook=review.analyze(prepared,result,{homeML:'-10000'});
assert.equal(badBook.status,'PASS','A high-confidence winner is not automatically worth an extremely expensive price');
assert.throws(()=>review.analyze(prepared,result,{homeML:'-99'}),/Invalid American odds/);
assert.throws(()=>review.analyze(prepared,result,{homeATS:'-110'}),/spread/);
assert.throws(()=>review.analyze(prepared,result,{over:'-110'}),/total/);
const stale=review.analyze({...prepared,feedGeneratedAt:'2026-01-01T00:00:00Z'},result,prices);
assert.equal(stale.status,'HOLD','Stale feed cannot create a PLAY or LEAN');
const uncertain=review.analyze({...prepared,trust:{...prepared.trust,qb_context:{HOME:{status:'RETURNING_STARTER_SAMPLE_MISMATCH'}}}},result,prices);
assert.equal(uncertain.status,'HOLD','Unsupported QB changes cannot create a PLAY or LEAN');
const held=review.analyze({...prepared,sport:'NBA',possessionModel:{uncertain:['Player A'],teams:{HOME:{players:[{name:'Player A',status:'QUESTIONABLE',team:'HOME'}]}}}},result,prices);assert.equal(held.status,'HOLD');assert.match(held.summary,/Data or availability hold/);assert.match(held.reason,/Player A \(QUESTIONABLE, HOME\)/);assert.ok(held.rows.filter(x=>x.price!==null).every(x=>Number.isFinite(x.win)&&Number.isFinite(x.breakEven)&&Number.isFinite(x.modelEdge)));const strength=require('./nba_spread_strength.js');
const nbaNow=Date.now(),nbaModel={...prepared,atsBacktestVerified:true,sport:'NBA',home:'Washington',away:'Boston',sample:{homeGames:10,awayGames:10,residualGames:100},possessionModel:{uncertain:[],inputTimes:{games:new Date(nbaNow).toISOString(),injuries:new Date(nbaNow).toISOString(),rosters:new Date(nbaNow).toISOString()}},spreadStrength:{margin:-14,historyGames:100}};
const nbaResult={...result,runCount:100000,possession:{},scoreBins:{margin:{'-15':20000,'-5':50000,'5':30000},total:{218:100000}}};
const d=strength.distribution(nbaModel.spreadStrength,nbaResult);assert.equal(d.baseline,-4);assert.equal(d.shift,-10);
const same=JSON.stringify(nbaResult.scoreBins);
const unvalidatedNBA=review.analyze({...nbaModel,atsBacktestVerified:false},nbaResult,{homeSpread:10.5,homeATS:-110,awayATS:-110},nbaNow);
assert.equal(unvalidatedNBA.top,null);assert.equal(unvalidatedNBA.status,'HOLD');assert.equal(unvalidatedNBA.rows.find(x=>x.key==='homeATS').win,.8);
assert.ok(unvalidatedNBA.rows.filter(x=>x.key.endsWith('ATS')).every(x=>x.decision==='HOLD'&&!x.eligible));
const disagreement=review.analyze(nbaModel,nbaResult,{homeSpread:10.5,homeATS:-110,awayATS:-110},nbaNow);
const homeSide=disagreement.rows.find(x=>x.key==='homeATS');assert.equal(homeSide.win,.8);assert.equal(homeSide.strengthCover.win,.3);assert.equal(homeSide.decision,'PASS');
assert.equal(disagreement.rows.find(x=>x.key==='awayATS').decision,'PASS');assert.equal(JSON.stringify(nbaResult.scoreBins),same);
const agreement=review.analyze({...nbaModel,spreadStrength:{margin:-4}},nbaResult,{homeSpread:10.5,homeATS:-110},nbaNow);assert.equal(agreement.rows.find(x=>x.key==='homeATS').decision,'PLAY');
const integer=review.analyze(nbaModel,nbaResult,{homeSpread:10,homeATS:-110},nbaNow);assert.equal(integer.rows.find(x=>x.key==='homeATS').decision,'PASS');
const missing=review.analyze({...nbaModel,spreadStrength:null},nbaResult,{homeSpread:10.5,homeATS:-110},nbaNow);assert.equal(missing.rows.find(x=>x.key==='homeATS').decision,'PASS');
const money=review.analyze(nbaModel,nbaResult,{homeML:500},nbaNow);assert.equal(money.rows.find(x=>x.key==='homeML').decision,'PLAY');

// Same sealed 100k outcomes; prices alone move the decision across all three tiers.
const priceModel={...nbaModel,spreadStrength:{margin:-4}};
const priceResult={...nbaResult,scoreBins:{margin:{'-15':43900,'-5':56100},total:{218:100000}}};
// Center equals the frozen score histogram; the two estimates agree on 56.1%.
priceModel.spreadStrength.margin=-9.39;
const snap=JSON.stringify(priceResult);
for(const [price,expected] of [[100,'PLAY'],[-105,'LEAN'],[-110,'LEAN'],[-130,'PASS']]){
 const row=review.analyze(priceModel,priceResult,{homeSpread:10.5,homeATS:price},nbaNow).rows.find(x=>x.key==='homeATS');
 assert.equal(row.decision,expected);assert.equal(row.win,.561);assert.equal(row.strengthCover.win,.561);
 assert.equal(JSON.stringify(priceResult),snap);
}
// A high original estimate cannot upgrade a weaker opponent-adjusted estimate.
const conservativeResult={...nbaResult,scoreBins:{margin:{'-20':20000,'-10':23900,'0':56100},total:{218:100000}}};
const conservativeModel={...nbaModel,spreadStrength:{margin:-9.39}};
const conservative=review.analyze(conservativeModel,conservativeResult,{homeSpread:10.5,homeATS:-110},nbaNow).rows.find(x=>x.key==='homeATS');
assert.equal(conservative.win,.8);assert.equal(conservative.strengthCover.win,.561);assert.equal(conservative.decision,'LEAN');assert.equal(conservative.decisionEdge,conservative.strengthCover.modelEdge);

const integratedModel={...nbaModel,strengthRequired:true,spreadStrength:null};
const integratedResult={...nbaResult,possession:{strengthAnchor:{version:'nba-possession-strength-events-v1'}}};
const integrated=review.analyze(integratedModel,integratedResult,{homeSpread:10,homeATS:-110,homeML:500,awayML:-110,total:218,over:-110},nbaNow);
assert.equal(integrated.rows.find(x=>x.key==='homeATS').win,.8);
assert.equal(integrated.rows.find(x=>x.key==='homeATS').strengthCover,null);
assert.equal(integrated.rows.find(x=>x.key==='homeATS').decision,'PLAY');
assert.equal(integrated.rows.find(x=>x.key==='homeML').win,.3);
assert.equal(integrated.rows.find(x=>x.key==='awayML').win,.7);
assert.equal(integrated.rows.find(x=>x.key==='over').push,1);
const unavailable=review.analyze(integratedModel,nbaResult,{homeML:500},nbaNow);
assert.equal(unavailable.status,'HOLD');assert.equal(unavailable.top,null);assert.equal(unavailable.rows.find(x=>x.key==='homeML').eligible,false);

// Injury uncertainty is priced per market using the SAME sealed 100k outcomes.
const pending={id:'pj',name:'P.J. Washington',team:'Washington',status:'DAY-TO-DAY',pending:true};
const scenarioModel={...integratedModel,possessionModel:{...integratedModel.possessionModel,uncertain:[pending.name],teams:{Washington:{players:[pending]}}}};
function injuryResult(pOut,pIn){
 const rows=[pOut,pIn].map((p,mask)=>({mask,active:mask?['pj']:[],inactive:mask?[]:['pj'],count:50000,scoreBins:{margin:{'5':p*500,'-5':50000-p*500},total:{'218':50000}}}));
 return {...integratedResult,scoreBins:{margin:{'5':(pOut+pIn)*500,'-5':100000-(pOut+pIn)*500},total:{'218':100000}},possession:{...integratedResult.possession,availabilityScenarios:{version:'balanced-availability-v1',players:[{id:'pj',name:pending.name,team:pending.team,status:pending.status}],rows}}};
}
for(const [out,inn,expected] of [[60,58,'PLAY'],[60,55,'LEAN'],[60,50,'HOLD'],[50,49,'PASS']]){
 const r=injuryResult(out,inn),sealed=JSON.stringify(r);
 const compared=review.analyze(scenarioModel,r,{homeML:-110,awayML:-110,total:234.5,over:-110,under:-110},nbaNow);
 const row=compared.rows.find(x=>x.key==='homeML');
 assert.equal(row.decision,expected);assert.equal(row.availability.length,2);
 assert.equal(row.win,(out+inn)/200);assert.equal(row.availability[0].win,out/100);
 assert.equal(row.eligible,['PLAY','LEAN'].includes(expected));
 assert.equal(compared.rows.find(x=>x.key==='over').decision,'PASS','Unfavorable total is not held');
 assert.equal(compared.rows.find(x=>x.key==='under').decision,'PLAY','Stable value survives injury uncertainty');
 assert.equal(JSON.stringify(r),sealed,'Repricing must never change scenario outcomes');
}
const atsScenario=review.analyze({...scenarioModel,atsBacktestVerified:false},injuryResult(60,58),{homeSpread:-0.5,homeATS:-110,awayATS:-110},nbaNow);
assert.equal(atsScenario.top,null);assert.equal(atsScenario.status,'HOLD');
assert.ok(atsScenario.rows.filter(x=>x.key.endsWith('ATS')).every(x=>x.decision==='HOLD'&&x.availability.every(a=>a.decision==='HOLD')));
const damaged=injuryResult(60,58);damaged.possession.availabilityScenarios.rows[0].scoreBins.margin['5']--;
assert.equal(review.analyze(scenarioModel,damaged,{homeML:-110},nbaNow).status,'HOLD');
const staleScenario={...scenarioModel,possessionModel:{...scenarioModel.possessionModel,inputTimes:{...scenarioModel.possessionModel.inputTimes,injuries:'2020-01-01'}}};
assert.equal(review.analyze(staleScenario,injuryResult(60,58),{homeML:-110},nbaNow).status,'HOLD');

const corrupted=structuredClone(result);corrupted.scoreBins.margin[12]+=1;
assert.throws(()=>review.analyze(prepared,corrupted,prices),/reconcile/);
console.log('Manual Game Odds Review: frozen 100k simulation -> odds -> PLAY / LEAN / PASS; source gates and no-resimulation invariant PASS');
