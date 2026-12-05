const test=require('node:test');
const assert=require('node:assert/strict');
const {matchupFirstScore:score}=require('../nba_matchup_discovery');
const base={production:1.3,opportunity:1.3,allowance:1.15,advantage:1.8,minutes:34,scenarioSpread:4,paceEstimate:100,restDays:1};
test('hot shooter cannot override strong defense; capable exploiter qualifies',()=>{
 assert.equal(score({...base,allowance:.85,last5:1,last10:1}),null);
 assert.ok(score({...base,last5:.5,last10:.5}).score>=80);
});
test('neutral, weak exploiter and missing evidence are rejected',()=>{
 assert.equal(score({...base,allowance:1}),null);
 assert.equal(score({...base,production:.5}),null);
 assert.equal(score({...base,opportunity:.5}),null);
 assert.equal(score({...base,paceEstimate:null}),null);
});
test('rank independent of alternate line and historical clear rate',()=>{
 assert.deepEqual(score({...base,line:8.5,last5:1}),score({...base,line:12.5,last5:.2}));
});
