'use strict';
const assert=require('node:assert/strict'),{normalize,recover,recoveryProvenance,staleNonfinal}=require('./game_nba_final_recovery');
const now=Date.parse('2027-01-01T03:00:00Z'),iso=t=>new Date(t).toISOString();
const record=(id,age)=>({game_id:id,home_team:'Home Team',away_team:'Away Team',starts_at:iso(now-age*60000)});
const r=record('1',180),status={type:{name:'STATUS_FINAL',completed:true}};
function detail(r){
 const teams=[{homeAway:'home',team:{id:'h',displayName:r.home_team},score:'112'},{homeAway:'away',team:{id:'a',displayName:r.away_team},score:'105'}];
 return {header:{id:r.game_id,season:{type:2},competitions:[{id:r.game_id,date:r.starts_at,status:structuredClone(status),competitors:teams}]},
  boxscore:{players:teams.map((t,i)=>({team:t.team,statistics:[{labels:['PTS','FG','3PT','FT'],athletes:Array.from({length:7},(_,j)=>({athlete:{id:t.team.id+j},didNotPlay:false,stats:i===0?['16','6-12','2-5','2-3']:['15','6-12','1-4','2-3']}))}]}))}};
}
function altered(fn){const d=detail(r);fn(d);return d;}
assert.equal(normalize(r,detail(r)).status,'SUMMARY_FINAL_VALIDATED');
assert.equal(normalize(r,altered(d=>d.header.competitions[0].status.type.completed=false)).status,'SUMMARY_NOT_FINAL');
assert.equal(normalize(r,altered(d=>d.header.competitions[0].date=iso(now))).status,'SUMMARY_FIXTURE_MISMATCH');
assert.equal(normalize(r,altered(d=>d.header.competitions[0].competitors[0].team.displayName='other')).status,'SUMMARY_FIXTURE_MISMATCH');
assert.equal(normalize(r,altered(d=>d.header.season.type=3)).status,'SUMMARY_FIXTURE_MISMATCH');
assert.equal(normalize(r,altered(d=>d.boxscore.players[0].statistics[0].athletes[0].stats[0]='17')).status,'SUMMARY_BOX_SCORE_INVALID');
assert.equal(normalize(r,altered(d=>d.boxscore.players[0].statistics[0].athletes[0].athlete.id='h1')).status,'SUMMARY_BOX_SCORE_INVALID');
assert.equal(normalize(r,altered(d=>d.boxscore.players[0].statistics[0].athletes.pop())).status,'SUMMARY_BOX_SCORE_DISAGREEMENT');
assert.equal(normalize(r,altered(d=>d.header.competitions[0].competitors[0].score='113')).status,'SUMMARY_BOX_SCORE_DISAGREEMENT');
assert.equal(normalize(r,altered(d=>d.boxscore.players[0].statistics[0].labels.pop())).status,'SUMMARY_BOX_SCORE_INVALID');
assert.equal(normalize(r,altered(d=>d.boxscore.players[0].statistics[0].athletes.push({didNotPlay:true,stats:[]}))).status,'SUMMARY_FINAL_VALIDATED');
// Stale after-capture feed: only exact unresolved nonfinal fixtures qualify.
const row={id:r.game_id,date:r.starts_at,home:r.home_team,away:r.away_team,season_type:2,status:'STATUS_IN_PROGRESS'};
const stuck={generated_at:iso(now-120*60000),games:[row]};
assert.equal(staleNonfinal([r],stuck,now),true);
assert.equal(staleNonfinal([r],{...stuck,generated_at:iso(now-120*60000+1)},now),false);
for(const patch of [{status:'STATUS_FINAL'},{status:'STATUS_POSTPONED'},{home:'Other Team'},{date:iso(now)},{season_type:3}])
 assert.equal(staleNonfinal([r],{...stuck,games:[{...row,...patch}]},now),false);
assert.equal(staleNonfinal([r],{...stuck,games:[]},now),false);
assert.equal(staleNonfinal([r],{...stuck,games:[row,row]},now),false);
assert.equal(staleNonfinal([r],stuck,now,new Map([[r.game_id,{}]])),false);
const prior=record('2',180),retained=new Map([[prior.game_id,{}]]);
assert.equal(staleNonfinal([prior,r],stuck,now,retained),true);
assert.equal(staleNonfinal([prior,r],stuck,now),false);
(async()=>{
 const old={schema:'nba-cohort-grading-v1',games:[{status:'GRADED',actual:{home:112,away:105,source:'old feed'}},{status:'AWAITING_VERIFIED_FINAL',actual:null}],digest:'unused'};
 const enriched=recoveryProvenance(old,{generated_at:iso(now-1000)},{requests:1});
 assert.equal(enriched.games[0].actual.source,'ESPN summary player box score');assert.equal(enriched.games[1].actual,null);assert.equal(old.games[0].actual.source,'old feed');
 assert.equal(enriched.results_commit_role,'stale_feed_reference_only');
 const all=[r,record('2',119),record('3',-5),record('4',5000)];
 let calls=[];
 const out=await recover(all,{clock:()=>now,load:async id=>{calls.push(id);return {body:JSON.stringify(detail(r)),retrieved_at:iso(now)};}});
 assert.deepEqual(calls,['1']);assert.equal(out.evidence.requests,1);assert.equal(out.evidence.finals,1);
 assert.equal(out.feed.games.filter(g=>g.status==='STATUS_FINAL').length,1);
 assert.equal(out.evidence.games.filter(g=>g.status==='OUTSIDE_RECOVERY_WINDOW').length,3);
 calls=[];
 const unavailable=await recover(all,{clock:()=>now,load:async id=>{calls.push(id);throw Error('offline');}});
 assert.deepEqual(calls,['1']);assert.equal(unavailable.evidence.finals,0);assert.equal(unavailable.evidence.games[0].status,'SUMMARY_UNAVAILABLE');
 const stale=await recover(all,{clock:()=>now,load:async()=>({body:JSON.stringify(detail(r)),retrieved_at:iso(now-1)})});
 assert.equal(stale.evidence.finals,0);
 calls=[];
 const retained=await recover(all,{clock:()=>now,skip:new Set(['1']),load:async id=>{calls.push(id);throw Error('unexpected');}});
 assert.deepEqual(calls,[]);assert.equal(retained.evidence.requests,0);assert.equal(retained.evidence.games[0].status,'RETAINED_VERIFIED_FINAL');
 await assert.rejects(recover(all,{skip:new Set(['not-in-cohort'])}),/scope/);
 await assert.rejects(recover(all.slice(0,3)),/scope/);
 console.log('NBA FINAL RECOVERY: exact fixture, player-point reconciliation, bounded mature-only requests, no retry, held missing results PASS');
})().catch(e=>{console.error(e);process.exitCode=1;});
