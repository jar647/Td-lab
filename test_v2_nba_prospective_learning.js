'use strict';
const assert=require('node:assert/strict');
const {frozenDecision,verifiedDecision,freezeReceipt,verifySidecar}=require('./game_nba_prospective_learning');
const {grade}=require('./game_simulator_learning');
const base=Date.parse('2027-01-01T12:00:00Z'),hour=3600000,iso=n=>new Date(n).toISOString(),digest='a'.repeat(64);
const target={game_id:'future',sport:'NBA',group:'NBA|same',engine_version:'e',model_version:'m',captured_at:iso(base),starts_at:iso(base+hour),
 forecast:{home:110,away:105,margin:5,total:215,probabilities:{home:.65,away:.35,tie:0}}};
const ctx={history_checkpoint_digest:digest,target_receipt_digest:digest,history_artifact_id:1,history_artifact_digest:'sha256:'+digest,history_published_at:iso(base-hour)};
function row(i,override={}){
 const cap=base-10*hour-i*hour,t=base-2*hour;
 const r={...target,game_id:String(i),captured_at:iso(cap),starts_at:iso(cap+hour)};
 return {...grade(r,{home:112,away:102},t),verified_outcome:{observed_at:iso(t),source_report_digest:digest},...override};
}
const history=Array.from({length:30},(_,i)=>row(i));
const freeze=base+10000,publication=iso(freeze+1000);
const d=frozenDecision(history,target,ctx,freeze);
assert.equal(d.status,'CANDIDATE_FROZEN');assert.equal(d.training.length,30);
assert.deepEqual(verifiedDecision(d,history,target,ctx,publication),d);
assert.equal(d.promotion,false);
assert.equal(frozenDecision(history.slice(1),target,ctx,freeze).status,'INSUFFICIENT_PRIOR_VERIFIED_GAMES');
assert.equal(frozenDecision(history,target,{...ctx,history_published_at:iso(base-500)},freeze).status,'HISTORY_NOT_AVAILABLE_AT_CAPTURE');
assert.equal(frozenDecision([...history.slice(1),row(99,{group:'NBA|other'})],target,ctx,freeze).training.length,29);
const late=row(99);late.grade.graded_at=late.verified_outcome.observed_at=iso(base-1);
assert.equal(frozenDecision([...history.slice(1),late],target,ctx,freeze).training.length,29); // not present at history publication
assert.throws(()=>frozenDecision(history,target,ctx,base+hour),/not pregame/);
assert.throws(()=>frozenDecision(history,target,ctx,base-1),/not pregame/);
assert.throws(()=>frozenDecision([...history,history[0]],target,ctx,freeze),/Duplicate/);
assert.throws(()=>verifiedDecision(d,history,target,ctx,iso(base+hour)),/publication/);
assert.throws(()=>verifiedDecision(d,history,target,ctx,iso(freeze-1)),/publication/);
assert.throws(()=>verifiedDecision({...d,candidate:{...d.candidate,home:999}},history,target,ctx,publication),/mismatch/);
assert.throws(()=>verifiedDecision(d,history,{...target,forecast:{...target.forecast,home:111}},ctx,publication),/mismatch/);
assert.throws(()=>verifiedDecision(d,history,target,{...ctx,history_artifact_digest:'sha256:'+'b'.repeat(64)},publication),/mismatch/);
console.log('NBA PROSPECTIVE LEARNING: 30 prior games, immutable forecast/source, strict artifact publication, no post-tip or retrospective candidate, no promotion PASS');
if(process.argv.length>2){
 const fs=require('node:fs'),read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
 const [o,r,a,c,m]=process.argv.slice(2),original=read(o),recovery=read(r),anchor=read(a),chain=read(c),meta=read(m);
 // Real pilot receipt already tipped; do not manufacture a prospective sidecar.
 for(const receipt of [original,recovery.receipt])assert.throws(()=>freezeReceipt(original,recovery,anchor,chain,receipt,meta,Date.now()),/not pregame/);
 console.log('NBA PROSPECTIVE REAL PILOT: both original and recovered receipts rejected for post-tip candidate freeze; no new data requests');
 // Synthetic future receipt with the same validated distribution shape; this
 // exercises the real history-to-sidecar route but is not a real forecast.
 const {seal}=require('./game_nba_slate_receipt'),crypto=require('node:crypto');
 const t=Date.now()+60000,rec=structuredClone(original.records[0]);
 rec.game_id='synthetic-next-fixture';rec.captured_at=iso(t);rec.starts_at=iso(t+hour);
 rec.key=JSON.stringify([rec.group,rec.game_id,rec.starts_at]);
 const {digest:old,...cert}=rec.nba_score_distribution;
 Object.assign(cert,{game_id:rec.game_id,captured_at:rec.captured_at,starts_at:rec.starts_at});
 rec.nba_score_distribution={...cert,digest:crypto.createHash('sha256').update(JSON.stringify(cert)).digest('hex')};
 const futureReceipt=seal({input_commit:original.input_commit,engine_commit:original.engine_commit,started_at:iso(t-1000)},
  [{game_id:rec.game_id,home_team:rec.home_team,away_team:rec.away_team,starts_at:rec.starts_at,status:'CAPTURED'}],[rec],iso(t+1000));
 const sidecar=freezeReceipt(original,recovery,anchor,chain,futureReceipt,meta,t+2000);
 assert.equal(sidecar.decisions[0].status,'INSUFFICIENT_PRIOR_VERIFIED_GAMES');
 assert(sidecar.decisions[0].training_available<30);
 const mockPublication={id:123456789,name:'nba-v2-independent-prospective-receipt',digest:'sha256:'+digest,expired:false,created_at:iso(t+3000),workflow_run:{id:1,head_branch:'prop-shop-v2'}};
 const checked=verifySidecar(original,recovery,anchor,chain,futureReceipt,meta,sidecar,mockPublication);
 assert.equal(checked.status,'PREGAME_PUBLICATION_VERIFIED');assert.equal(checked.candidates,0);
 assert.throws(()=>verifySidecar(original,recovery,anchor,chain,futureReceipt,meta,sidecar,{...mockPublication,created_at:rec.starts_at}),/publication/);
 console.log('NBA LEARNING CAPTURE INTEGRATION: real verified history plus synthetic future receipt; insufficient-sample hold and publication verification PASS');
 const {evaluate}=require('./game_nba_prospective_candidate_grade');
 (async()=>{
  const end=t+3*hour,final={id:rec.game_id,home:rec.home_team,away:rec.away_team,date:rec.starts_at,season_type:2,status:'STATUS_FINAL',
   players:[...Array.from({length:8},(_,i)=>({team:rec.home_team,stats:{PTS:i===0?17:14}})),
            ...Array.from({length:8},(_,i)=>({team:rec.away_team,stats:{PTS:i===0?14:13}}))]};
  const feed={generated_at:iso(end-1),games:[final]},status={type:{name:'STATUS_FINAL',completed:true}};
  const event={id:rec.game_id,date:rec.starts_at,season:{type:2},status,competitions:[{id:rec.game_id,date:rec.starts_at,status,competitors:[
   {homeAway:'home',team:{displayName:rec.home_team},score:'115'},{homeAway:'away',team:{displayName:rec.away_team},score:'105'}]}]};
  let calls=0;
  const args=[original,recovery,anchor,chain,futureReceipt,meta,sidecar,mockPublication,feed,original.input_commit];
  const out=await evaluate(...args,{clock:()=>end,scoreboardLoad:async()=>{calls++;return {body:JSON.stringify({events:[event]}),retrieved_at:iso(end)};}});
  assert.deepEqual(out.report.coverage,{frozen:1,verified_finals:1,paired:0,no_frozen_candidate:1,awaiting:0});
  assert.equal(calls,1);assert.equal(out.report.promotion,false);
  assert.equal(out.observations.rows.length,1);
  assert.equal(out.observations.rows[0].game_id,rec.game_id);
  assert.equal(out.observations.rows[0].verified_outcome.source_report_digest,out.outcome.digest);
  assert.deepEqual(out.observations.rows[0].grade.errors,out.outcome.games[0].errors);
  const {bridge}=require('./game_nba_checkpoint_learning'),{merge}=require('./game_nba_learning_observations');
  const pilot=bridge(original,recovery,anchor,chain,Date.parse(meta.created_at)+999).rows;
  const prior=pilot.filter(r=>r.grade).length,known=end+2000;
  const artifact={id:51,name:'nba-v2-prospective-candidate-grade-evidence',expired:false,digest:'sha256:'+digest,created_at:iso(end+1000),workflow_run:{id:50,head_branch:'prop-shop-v2',repository_id:1430189698,head_repository_id:1430189698}};
  const bundle={artifact,target:futureReceipt,sidecar,publication:checked,...out};
  const archived=merge(pilot,meta.created_at,[bundle],known);
  assert.equal(archived.rows.length,prior+1);assert.equal(archived.sources[0].added,1);assert.equal(archived.promotion,false);
  const repeat={...bundle,artifact:{...artifact,id:52,workflow_run:{...artifact.workflow_run,id:51}}};
  const dedup=merge(pilot,meta.created_at,[bundle,repeat],known);
  assert.equal(dedup.rows.length,prior+1);assert.equal(dedup.duplicates.length,1);assert.equal(dedup.sources[1].ignored,1);
  assert.throws(()=>merge(pilot,meta.created_at,[bundle,bundle],known),/Duplicate grading artifact/);
  assert.throws(()=>merge(pilot,meta.created_at,[repeat,bundle],known),/publication order/);
  assert.throws(()=>merge(pilot,meta.created_at,[bundle],end),/provenance/);
  assert.throws(()=>merge(pilot,meta.created_at,[{...bundle,artifact:{...artifact,expired:true}}],known),/provenance/);
  assert.throws(()=>merge(pilot,meta.created_at,[{...bundle,observations:{...out.observations,rows:[]}}],known),/Digest mismatch/);
  const conflicting=structuredClone(archived.rows.at(-1));conflicting.grade.actual.home++;conflicting.grade.errors.home--;conflicting.grade.errors.margin--;conflicting.grade.errors.total--;
  assert.throws(()=>merge([...pilot,conflicting],iso(end),[bundle],known),/Conflicting verified physical game/);
  console.log('NBA OBSERVATION ACCUMULATION: real pilot plus synthetic verified game, repeat suppressed, conflict and future publication held PASS');
  const mismatch=structuredClone(event);mismatch.competitions[0].competitors[0].score='116';
  const held=await evaluate(...args,{clock:()=>end,scoreboardLoad:async()=>({body:JSON.stringify({events:[mismatch]}),retrieved_at:iso(end)})});
  assert.equal(held.report.coverage.verified_finals,0);assert.equal(held.report.coverage.awaiting,1);
  assert.equal(held.observations.rows.length,0);assert.deepEqual(held.observations.held,[rec.game_id]);
  const bad=args.slice();bad[7]={...mockPublication,created_at:rec.starts_at};
  await assert.rejects(evaluate(...bad,{clock:()=>end,scoreboardLoad:async()=>{throw Error('unexpected request');}}),/publication/);
  const stale=args.slice();stale[8]={...feed,generated_at:iso(t-1)};
  const no=await evaluate(...stale,{clock:()=>end,scoreboardLoad:async()=>{throw Error('unexpected request');}});
  assert.equal(no.outcome.scoreboard.requests,0);assert.equal(no.report.coverage.awaiting,1);
  assert.equal(no.observations.rows.length,0);
  console.log('NBA LEARNING OUTCOME INTEGRATION: synthetic matching finals graded, mismatch and stale held, no unfrozen candidate counted PASS');
 })().catch(e=>{console.error(e);process.exitCode=1;});
}
