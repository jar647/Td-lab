'use strict';
const assert=require('node:assert/strict');
const {knowledgeTime,auditRows}=require('./game_nba_checkpoint_learning');
const {grade}=require('./game_simulator_learning');
const base=Date.parse('2027-01-01T00:00:00Z'),iso=n=>new Date(n).toISOString(),digest='a'.repeat(64),hour=3600000;
const g={game_id:'1',starts_at:iso(base),status:'GRADED',scoreboard_status:'VERIFIED'};
const source={graded_as_of:iso(base+2*hour),results_generated_at:iso(base+2*hour-10),
 scoreboard:{status:'FETCHED',requests:1,response_sha256:digest,retrieved_at:iso(base+2*hour+10)}};
assert.equal(knowledgeTime(source,g),base+2*hour+10);
assert.throws(()=>knowledgeTime({...source,scoreboard:{...source.scoreboard,retrieved_at:iso(base+hour)}},g),/chronology/);
assert.throws(()=>knowledgeTime({...source,scoreboard:{...source.scoreboard,response_sha256:'missing'}},g),/chronology/);
assert.throws(()=>knowledgeTime(source,{...g,scoreboard_status:'NOT_CHECKED'}),/chronology/);
const recovery={...source,results_source:'ESPN_SUMMARY_STALE_FEED_RECOVERY',result_recovery:{
 started_at:iso(base+2*hour-100),completed_at:iso(base+2*hour-10),
 games:[{game_id:'1',status:'SUMMARY_FINAL_VALIDATED',response_sha256:digest,retrieved_at:iso(base+2*hour-20)}]}};
assert.equal(knowledgeTime(recovery,g),base+2*hour+10);
assert.throws(()=>knowledgeTime({...recovery,result_recovery:{...recovery.result_recovery,games:[]}},g),/summary/);
function row(id,cap,group='NBA|same',observed=null){
 const r={game_id:id,sport:'NBA',group,captured_at:iso(cap),starts_at:iso(cap+hour),
 forecast:{home:110,away:105,margin:5,total:215,probabilities:{home:.65,away:.35,tie:0}},grade:null};
 return observed===null?r:{...grade(r,{home:111,away:104},observed),verified_outcome:{observed_at:iso(observed),source_report_digest:digest}};
}
const past=Array.from({length:29},(_,i)=>row('past'+i,base-10*hour-i*hour,'NBA|same',base-2*hour));
const exact=row('exact',base-5*hour,'NBA|same',base),future=row('future',base-5*hour,'NBA|same',base+1);
const other=row('other',base-5*hour,'NBA|other',base-1);
const target=row('target',base);
const before=auditRows([...past,exact,future,other,target],base+3*hour)[0];
assert.equal(before.by_game.find(r=>r.game_id==='target').training_games_available,29);
assert.equal(before.by_game.find(r=>r.game_id==='target').candidate_eligible,false);
const after=auditRows([...past,exact,future,other,row('target',base+1)],base+3*hour)[0];
assert.equal(after.by_game.find(r=>r.game_id==='target').training_games_available,30);
assert.equal(after.by_game.find(r=>r.game_id==='target').candidate_eligible,true);
assert.equal(after.prospective_candidate_games,0);assert.equal(after.promotion,false);
assert.throws(()=>auditRows([...past,past[0]],base+3*hour),/Invalid/);
assert.throws(()=>auditRows([future],base),/Invalid/);
const missing={...past[0]};delete missing.verified_outcome;
assert.throws(()=>auditRows([missing],base),/Invalid/);
console.log('NBA VERIFIED LEARNING: scoreboard knowledge time, strict cutoff, same-group isolation, 30-game eligibility, duplicate/future/unverified holds, no prospective promotion PASS');
