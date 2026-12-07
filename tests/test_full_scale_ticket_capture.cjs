'use strict';
const assert=require('node:assert/strict'),api=require('../full_scale_ticket_capture');
const n=1796644800000,end="2026-12-07T22:00:00Z",calls=[];
const r=api.capture((now,o)=>{calls.push(o);return {picks:[{bad:true}],ticketRows:[{sport:o.onlySport,startsAt:end,groups:[{count:100000}]},{sport:o.onlySport,startsAt:end,groups:[{count:1000}]},{sport:o.onlySport,startsAt:'2026-12-07T11:00:00Z',groups:[{count:100000}]}],ticketCoverage:[]}},()=>n);
assert.equal(r.tickets.length,2);assert.equal(r.coverage.length,4);assert.deepEqual(calls,[{onlySport:'NBA',fullScaleResearch:true},{onlySport:'NFL',fullScaleResearch:true}]);assert.throws(()=>api.options('UFC'));
assert.equal(api.capture(()=>{throw Error('test outage')},()=>n).coverage.length,2);
console.log('Full-scale research capture checks passed');

{
const assert=require('node:assert/strict'),m=require('../full_scale_candidate_learning'),now=1796662800000,raw={"id":"p","sport":"NBA","gameId":"g","playerId":"p","team":"A","market":"points","side":"over","line":20.5,"startsAt":"2026-12-07T23:00:00Z","capturedAt":"2026-12-07T16:00:00Z","modelVersion":"v","probability":0.6,"simulationDraws":100000,"projection":22,"issuedBoard":"Best Props","eligible":true,"reviewRequired":false},later=1796702400000;
const n=m.normalize(raw,'NBA',now);assert.equal(n.issuedBoard,null);assert.equal(n.researchSelection,'Best Props');assert.notEqual(n.id,raw.id);
assert.equal(m.normalize({...raw,simulationDraws:1000},'NBA',now),null);assert.equal(m.normalize(raw,'NBA',Date.parse(raw.startsAt)),null);
const archived={...n,outcome:{status:'win',actual:24,checkedAt:'2026-12-08T03:00:00Z'}};
assert.equal(m.restore({rows:[n]},{rows:[archived]},later).rows[0].outcome.status,'win');assert.equal(m.restore({rows:[n]},{rows:[{...archived,line:21.5}]},later).rows[0].outcome.status,'pending');assert.equal(m.summarize({rows:[archived]},later).groups[0].mae,2);
}
