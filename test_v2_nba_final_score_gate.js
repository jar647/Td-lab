'use strict';
const assert=require('node:assert/strict'),crypto=require('node:crypto');
const {crosscheck}=require('./game_nba_final_score_gate');
const now=Date.parse('2027-01-01T04:30:00Z'),tip='2027-01-01T01:00:00Z',iso=t=>new Date(t).toISOString(),hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const g={game_id:'1',home_team:'Home Team',away_team:'Away Team',starts_at:tip,status:'GRADED',actual:{home:111,away:104},forecast:{probabilities:{home:.7,away:.3}},errors:{margin:2,total:-1},home_win_brier:.09};
const final={name:'STATUS_FINAL',completed:true},event={id:'1',date:tip,season:{type:2},status:{type:final},competitions:[{id:'1',date:tip,status:{type:final},competitors:[{homeAway:'home',team:{displayName:'Home Team'},score:'111'},{homeAway:'away',team:{displayName:'Away Team'},score:'104'}]}]};
function report(games=[g]){
 const v={schema:'nba-cohort-grading-v1',promotion:false,coverage:{graded:games.filter(x=>x.status==='GRADED').length,awaiting_final:0},games,summary:{}};
 return {...v,digest:hash(JSON.stringify(v))};
}
async function run(events,expected,mutate=null){
 let calls=0; const r=report(),before=JSON.stringify(r);
 const out=await crosscheck(r,{clock:()=>now,load:async date=>{calls++;assert.equal(date,'20261231');return mutate?mutate():{body:JSON.stringify({events}),retrieved_at:iso(now)};}});
 assert.equal(calls,1);assert.equal(out.scoreboard.requests,1);assert.equal(out.games[0].scoreboard_status,expected);
 assert.equal(out.coverage.graded,Number(expected==='VERIFIED'));assert.equal(out.coverage.scoreboard_held,Number(expected!=='VERIFIED'));
 assert.equal(out.summary.margin_mae,expected==='VERIFIED'?2:null);assert.equal(out.promotion,false);
 assert.deepEqual(out.games[0].actual,expected==='VERIFIED'?g.actual:null);assert.equal(JSON.stringify(r),before);
 const {digest,...p}=out;assert.equal(digest,hash(JSON.stringify(p)));
 return out;
}
(async()=>{
 const prior=await run([event],'VERIFIED'); // exact fixture, both final, matching results
 assert.equal(prior.scoreboard.full_game_sequence_held,1);assert.equal(prior.coverage.graded,1);
 const complete=structuredClone(event);
 for(const status of [complete.status,complete.competitions[0].status])Object.assign(status,{clock:0,period:4});
 const [h,a]=complete.competitions[0].competitors;
 h.linescores=[27,28,28,28].map(value=>({value}));
 a.linescores=[26,26,26,26].map(value=>({value}));
 const checked=await run([complete],'VERIFIED');
 assert.equal(checked.scoreboard.full_game_sequence_verified,1);
 assert.equal(checked.games[0].full_game_score_evidence.status,'FULL_GAME_SCORE_SEQUENCE_VERIFIED');
 const incomplete=structuredClone(complete);
 incomplete.competitions[0].competitors[0].linescores.pop();
 const held=await run([incomplete],'VERIFIED');
 assert.equal(held.scoreboard.full_game_sequence_held,1);
 assert.equal(held.coverage.graded,1);assert.equal(held.promotion,false);
 const altered=fn=>{const c=structuredClone(event);fn(c);return c;};
 await run([altered(e=>e.competitions[0].competitors[0].score='110')],'BOX_SCORE_DISAGREEMENT');
 await run([altered(e=>e.competitions[0].competitors[0].score='111.5')],'SCOREBOARD_INVALID_SCORE');
 await run([altered(e=>e.competitions[0].status.type.completed=false)],'SCOREBOARD_NOT_FINAL');
 await run([altered(e=>e.status.type.name='STATUS_IN_PROGRESS')],'SCOREBOARD_NOT_FINAL');
 await run([altered(e=>e.competitions[0].competitors[0].team.displayName='Other')],'SCOREBOARD_FIXTURE_MISMATCH');
 await run([altered(e=>e.date=iso(Date.parse(tip)+60000))],'SCOREBOARD_FIXTURE_MISMATCH');
 await run([event,event],'MISSING_OR_AMBIGUOUS_SCOREBOARD_GAME');
 await run([],'MISSING_OR_AMBIGUOUS_SCOREBOARD_GAME');
 await run([],'SCOREBOARD_UNAVAILABLE',()=>{throw Error('offline');});
 await run([],'SCOREBOARD_UNAVAILABLE',()=>({body:'{"events":[]}',retrieved_at:iso(now-1)}));
 await run([],'SCOREBOARD_UNAVAILABLE',()=>({body:'{}',retrieved_at:iso(now)}));
 let calls=0;
 const no=await crosscheck(report([{...g,status:'AWAITING_VERIFIED_FINAL',actual:null}]),{clock:()=>now,load:()=>{calls++;throw Error('unexpected');}});
 assert.equal(calls,0);assert.equal(no.scoreboard.status,'NOT_NEEDED');assert.equal(no.scoreboard.requests,0);
 await assert.rejects(crosscheck({...report(),digest:'0'.repeat(64)}),/Invalid preliminary/);
 await assert.rejects(crosscheck(report([g,{...g,game_id:'2',starts_at:'2027-01-02T01:00:00Z'}])),/single-date/);
 console.log('NBA FINAL SCORE GATE: 17 cases PASS; missing, disagreeing, stale, duplicate and nonfinal scoreboard evidence fails closed');
})().catch(e=>{console.error(e);process.exitCode=1;});
