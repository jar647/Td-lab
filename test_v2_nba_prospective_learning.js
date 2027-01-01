'use strict';
const assert=require('node:assert/strict');
const {frozenDecision,verifiedDecision,freezeReceipt}=require('./game_nba_prospective_learning');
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
}
