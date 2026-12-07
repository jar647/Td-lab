'use strict';
const assert=require('node:assert/strict'),api=require('../full_scale_ticket_capture');
const n=1796644800000,end="2026-12-07T22:00:00Z",calls=[];
const r=api.capture((now,o)=>{calls.push(o);return {picks:[{bad:true}],ticketRows:[{sport:o.onlySport,startsAt:end,groups:[{count:100000}]},{sport:o.onlySport,startsAt:end,groups:[{count:1000}]},{sport:o.onlySport,startsAt:'2026-12-07T11:00:00Z',groups:[{count:100000}]}],ticketCoverage:[]}},()=>n);
assert.equal(r.tickets.length,2);assert.equal(r.coverage.length,4);assert.deepEqual(calls,[{onlySport:'NBA',fullScaleResearch:true},{onlySport:'NFL',fullScaleResearch:true}]);assert.throws(()=>api.options('UFC'));
assert.equal(api.capture(()=>{throw Error('test outage')},()=>n).coverage.length,2);
console.log('Full-scale research capture checks passed');
