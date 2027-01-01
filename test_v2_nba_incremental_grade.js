'use strict';
const assert=require('node:assert/strict'),crypto=require('node:crypto');
const {combine}=require('./game_nba_incremental_grade');
const hash=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const all=['1','2','3','4'].map(game_id=>({game_id,home_team:'H',away_team:'A',starts_at:'2026-12-31T23:00:00Z',captured_at:'2026-12-31T22:00:00Z',forecast:{probabilities:{home:.75,away:.25}},nba_score_distribution:{digest:game_id},draws:100000}));
function seal(p){const {digest,...payload}=p;return {...payload,digest:hash(payload)};}
function make(ids,time){
 const games=all.map(({draws,nba_score_distribution,...r})=>({...r,distribution_digest:nba_score_distribution.digest,
  ...(ids.includes(r.game_id)?{status:'GRADED',scoreboard_status:'VERIFIED',actual:{home:110,away:100},errors:{margin:2,total:-4},home_win_brier:.0625}:{status:'AWAITING_VERIFIED_FINAL',scoreboard_status:'NOT_CHECKED',actual:null,errors:null,home_win_brier:null})}));
 return seal({schema:'nba-cohort-grading-v2',status:'RESEARCH_ONLY',original_receipt_digest:'orig',recovery_digest:'rec',graded_as_of:time,
 frozen:4,draws:400000,games,coverage:{graded:ids.length},scoreboard:{verified:ids.length},provider_requests:0,db_requests:0,
 promotion:false,calibration_verified:false,market_settlement:'NOT_EVALUATED'});
}
const prior=make(['1'],'2027-01-01T02:00:00Z'),current=make(['2'],'2027-01-01T03:00:00Z');
const merge=(p,c,pin=prior.digest)=>combine(p,c,all,'orig','rec',pin);
const report=merge(prior,current);
assert.deepEqual(report.coverage,{retained:1,newly_graded:1,graded:2,awaiting_verified_final:2});
assert.deepEqual(report.games[0],prior.games[0]);assert.deepEqual(report.games[1],current.games[1]);
assert.equal(report.summary.home_win_brier,.0625);assert.equal(report.summary.margin_mae,2);
assert.equal(merge(prior,make([],'2027-01-01T03:00:00Z')).coverage.graded,1);
assert.throws(()=>merge(prior,make(['1'],'2027-01-01T03:00:00Z')),/Duplicate/);
assert.throws(()=>merge(prior,make([],'2027-01-01T01:00:00Z')),/chronology/);
const tampered=structuredClone(prior);tampered.games[0].actual.home=109;
assert.throws(()=>merge(tampered,current),/checkpoint/);
assert.throws(()=>merge(seal(tampered),current),/pin/);
const mis=structuredClone(current);mis.games[1].forecast.probabilities.home=.99;
assert.throws(()=>merge(prior,seal(mis)),/forecast/);
const unverified=structuredClone(current);unverified.games[1].scoreboard_status='NOT_CHECKED';
assert.throws(()=>merge(prior,seal(unverified)),/Unverified/);
assert.throws(()=>merge(prior,seal({...current,coverage:{graded:4}})),/count/);
console.log('NBA INCREMENTAL: immutable retained row, unique aggregation, unchanged pending checkpoint, tamper, duplicate, chronology, forecast and verification gates PASS');
