'use strict';
const assert=require('node:assert/strict'),api=require('./parlay_ticket_learning');
const now=1796644800000,startsAt="2026-12-07T23:00:00Z",legs=[{"gameId":"g","playerId":"p","team":"A","market":"points","side":"over","line":10.5,"probability":0.6,"startsAt":"2026-12-07T23:00:00Z"},{"gameId":"g","playerId":"q","team":"A","market":"rebounds","side":"over","line":5.5,"probability":0.5,"startsAt":"2026-12-07T23:00:00Z"}],groups=[{"gameId":"g","legs":2,"count":1000,"allWinCount":450}];
const args={sport:'NBA',mode:'same',scope:'g',version:'v',legs,groups,now};
const t=api.freeze(args);assert.equal(t.jointProbability,.45);assert.equal(t.independentProbability,.3);
assert.equal(api.freeze({...args,legs:[legs[0],legs[0]]}),null);assert.equal(api.freeze({...args,now:Date.parse(startsAt)}),null);
assert.equal(api.freeze({...args,groups:[{...groups[0],allWinCount:1001}]}),null);
const grade=l=>({status:l.playerId==='p'?'win':'push',actual:10}),state=api.update(null,[t],{},grade,now),settled=api.update(state,[],{},grade,Date.parse(startsAt)+3600000);
assert.equal(state.tickets[0].outcome.status,'pending');assert.equal(settled.tickets[0].outcome.status,'push');
assert.equal(api.update(settled,[],{},()=>({status:'pending'}),Date.parse(startsAt)+7200000).tickets[0].outcome.status,'push');
assert.equal(api.update(state,[{...t,jointProbability:.99}],{},grade,now+1000).tickets[0].jointProbability,.45);
const report=api.summarize(settled,[],now);assert.equal(report.groups[0].observedAllWin,0);assert.ok(Math.abs(report.groups[0].joint.brier-.2025)<1e-9);
const f={game_id:'g',kickoff_at:startsAt},a={p:{player_id:'p',team:'A'},fixture:f,market:'receptions',side:'at_least',line:3,scenarioRate:.6},b={...a,p:{player_id:'q',team:'A'},line:4,scenarioRate:.5};
const valuesA=Array.from({length:1000},(_,i)=>i<600?3:0),valuesB=Array.from({length:1000},(_,i)=>i<450||i>=950?4:0),sim={count:1000,outcomeSetId:'s',playerOutcomes:[{id:'p',market:'receptions',values:valuesA,outcomeSetId:'s'},{id:'q',market:'receptions',values:valuesB,outcomeSetId:'s'}]};
const options={scope:'g',mode:'same',version:'v',now};assert.equal(api.nflDraft({legs:[a,b],shortfall:0},new Map([['g',sim]]),options).jointProbability,.45);
assert.equal(api.nflDraft({legs:[{...a,scenarioRate:.7},b],shortfall:0},new Map([['g',sim]]),options),null);
console.log('Parlay ticket learning tests passed');

require('./test_nfl_parlay_shadow');

require('./test_research_settlement_archive');

const u={...b,side:'under',line:4,scenarioRate:.5};
const mixed=api.nflDraft({legs:[a,u],shortfall:0},new Map([['g',sim]]),options);
assert(mixed);assert.equal(mixed.jointProbability,.15);assert.equal(mixed.legs[1].side,'under');
assert.equal(api.nflDraft({legs:[a,{...u,scenarioRate:0}],shortfall:0},new Map([['g',sim]]),options),null);
