'use strict';
const assert=require('node:assert/strict'),api=require('../parlay_weight_experiments');
const now=1796644800000,sample={"sport":"NBA","mode":"same","scope":"g","legCount":2,"capturedAt":"2026-12-07T11:00:00Z","day":"2026-12-07","groups":[{"count":1000}],"legs":[{"gameId":"g","playerId":"p","market":"points","side":"over","line":20.5}],"jointProbability":0.4,"outcome":{"status":"loss"}};
const control={...sample,version:'nba-ticket-abc-weights-control-v1'},a={...sample,version:'nba-ticket-abc-weights-a-v1',jointProbability:.6,outcome:{status:'win'}},b={...sample,version:'nba-ticket-abc-weights-b-v1',capturedAt:'2026-12-07T11:05:00Z'};
const report=api.summarize([control,a,b],now);
assert.equal(report.groups.length,2);assert.equal(report.groups[0].settledPairs,1);assert.equal(report.groups[0].winDelta,1);assert.equal(report.groups[1].unmatched,1);assert.equal(report.automaticPromotion,false);
assert.equal(api.summarize([control,{...a,outcome:{status:'void'}}],now).groups[0].settledPairs,0);
assert.equal(api.summarize([control,{...a,groups:[{count:100000}]}],now).groups[0].unmatched,1);
assert.throws(()=>api.summarize([control,a,a],now),/Duplicate/);
const nfl={...sample,sport:'NFL',version:'nfl-ticket-abc'},beam={...nfl,version:'nfl-ticket-abc-beam-def',outcome:{status:'win'}};
assert.equal(api.summarize([nfl,beam],now).groups[0].settledPairs,1);
for(const w of Object.values(api.CONFIGS))assert.ok(Math.abs(Object.values(w).reduce((s,x)=>s+x,0)-1)<1e-9);
const f=api.run({generate:(_,o)=>({weights:o.weights,available:true})},{nbaDraft:(d,o)=>({...o,weights:d.weights})},[],{scope:'g',mode:'same',count:2,version:'v',now});assert.equal(f.tickets.length,3);assert.equal(f.tickets[2].weights.simulation,.55);
console.log('Parlay weight experiment and matching tests passed');

{
const h=require('../parlay_prospective_holdout'),now=1796662800000,key="[\"NBA\",\"v\",\"a\",\"same\",2,[100000]]",g={"key":"[\"NBA\",\"v\",\"a\",\"same\",2,[100000]]","settledPairs":200,"releaseGate":{"status":"ELIGIBLE_FOR_INDEPENDENT_HOLDOUT"}},t={"capturedAt":"2026-12-07T17:01:00Z","startsAt":"2026-12-07T23:00:00Z","legs":[{"startsAt":"2026-12-07T23:00:00Z"}]},old={"capturedAt":"2026-12-07T16:59:00Z","startsAt":"2026-12-07T23:00:00Z","legs":[{"startsAt":"2026-12-07T23:00:00Z"}]},report={groups:[g]};
const first=h.update(null,report,[old,t],rows=>({groups:rows.length?[g]:[]}),now);assert.equal(first.state.cohorts.length,1);assert.equal(first.report.cohorts[0].status,'COLLECTING_HOLDOUT');
let count=0;const done=h.update(first.state,report,[old,t],rows=>{count=rows.length;return {groups:rows.length?[g]:[]}},now+187*86400000);assert.equal(count,1);assert.equal(done.report.cohorts[0].status,'INDEPENDENT_REVIEW_REQUIRED');assert.equal(done.report.cohorts[0].promotionAllowed,false);assert.equal(done.state.cohorts[0].lockedAt,first.state.cohorts[0].lockedAt);
assert.equal(h.update(first.state,report,[old],()=>({groups:[]}),now+187*86400000).report.cohorts[0].status,'HOLDOUT_NOT_QUALIFIED');
assert.equal(h.update(null,{groups:[{...g,key:JSON.stringify(['NBA','v','a','same',2,[1000]])}]},[],()=>({groups:[]}),now).state.cohorts.length,0);
}
