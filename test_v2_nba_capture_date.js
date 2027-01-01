'use strict';
const assert=require('node:assert/strict');
const {slate}=require('./game_nba_slate_receipt');
const feed={games:[
 {id:'x',status:'STATUS_SCHEDULED',season_type:2,date:'2027-01-01T22:00:00Z'},
 {id:'y',status:'STATUS_SCHEDULED',season_type:2,date:'2027-01-02T01:00:00Z'},
 {id:'z',status:'STATUS_SCHEDULED',season_type:2,date:'2027-01-02T22:00:00Z'},
 {id:'w',status:'STATUS_IN_PROGRESS',season_type:2,date:'2027-01-02T01:00:00Z'}
]};
const t=Date.parse('2027-01-01T04:59:00Z');
assert.throws(()=>slate(feed,t,'2027-01-01'),/basketball date/);
assert.equal(slate(feed,t,'2026-12-31').length,0);
const next=t+60000;
assert.deepEqual(slate(feed,next,'2027-01-01').map(g=>g.id),['x','y']);
assert.throws(()=>slate(feed,next,'2026-12-31'),/basketball date/);
assert.deepEqual(slate(feed,next).map(g=>g.id),['x','y']);
assert.throws(()=>slate(feed,Date.parse('2027-01-02T05:00:00Z'),'2027-01-01'),/basketball date/);
console.log('NBA CAPTURE DATE: current New York date, no future-day substitution, midnight fail-closed PASS');
