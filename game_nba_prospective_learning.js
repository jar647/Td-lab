'use strict';
// Independent research candidate sidecar. Base score receipts stay immutable.
// Verification requires separately obtained artifact publication timestamps;
// a self-hash alone is never evidence that a candidate existed before tipoff.
const crypto=require('node:crypto'),fs=require('node:fs');
const {shadow}=require('./game_simulator_learning');
const {verify}=require('./game_nba_slate_receipt');
const {bridge}=require('./game_nba_checkpoint_learning');
const {verifyArchive,NAME:ARCHIVE}=require('./game_nba_archive_training');
const stamp=x=>Date.parse(x),iso=x=>new Date(x).toISOString();
const hash=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const sha=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const finite=Number.isFinite,artifactDigest=x=>typeof x==='string'&&/^sha256:[a-f0-9]{64}$/.test(x);
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function frozenDecision(history,target,context,now){
 const captured=stamp(target.captured_at),tip=stamp(target.starts_at),published=stamp(context.history_published_at);
 if(target.sport!=='NBA'||!finite(captured)||!finite(tip)||!finite(now)||now<captured||now>=tip||captured>=tip)throw Error('Candidate freeze is not pregame');
 if(!sha(context.history_checkpoint_digest)||!sha(context.target_receipt_digest)||!Number.isSafeInteger(context.history_artifact_id)||context.history_artifact_id<1||
 !artifactDigest(context.history_artifact_digest)||!finite(published)||published>now)throw Error('Invalid candidate history artifact provenance');
 if(!Array.isArray(history)||new Set(history.map(r=>r.game_id)).size!==history.length)throw Error('Duplicate history games');
 // The whole source artifact must predate the forecast. The latest report
 // cannot retroactively make a previously unavailable result knowable.
 const available=published+999<captured; // conservative GitHub second-resolution publication time
 const past=available?history.filter(r=>r.sport==='NBA'&&r.group===target.group&&r.game_id!==target.game_id&&r.grade&&
  r.verified_outcome&&sha(r.verified_outcome.source_report_digest)&&
  finite(stamp(r.grade.graded_at))&&stamp(r.grade.graded_at)===stamp(r.verified_outcome.observed_at)&&
  stamp(r.starts_at)<stamp(r.grade.graded_at)&&stamp(r.grade.graded_at)<captured&&stamp(r.grade.graded_at)<=published+999):[];
 past.sort((a,b)=>stamp(b.starts_at)-stamp(a.starts_at)||a.game_id.localeCompare(b.game_id));
 const training=past.slice(0,100),candidate=shadow(training,target,captured);
 const payload={schema:'nba-prospective-learning-decision-v1',status:candidate?'CANDIDATE_FROZEN':available?'INSUFFICIENT_PRIOR_VERIFIED_GAMES':'HISTORY_NOT_AVAILABLE_AT_CAPTURE',
  target_receipt_digest:context.target_receipt_digest,history_checkpoint_digest:context.history_checkpoint_digest,
  history_artifact_id:context.history_artifact_id,history_artifact_digest:context.history_artifact_digest,history_published_at:context.history_published_at,
  game_id:target.game_id,group:target.group,engine_version:target.engine_version,model_version:target.model_version,
  captured_at:target.captured_at,starts_at:target.starts_at,forecast_sha256:hash(target.forecast),
  frozen_at:iso(now),training_available:past.length,training:training.map(r=>({game_id:r.game_id,observed_at:r.verified_outcome.observed_at,
   source_report_digest:r.verified_outcome.source_report_digest,errors_sha256:hash(r.grade.errors)})),candidate,
  candidate_kind:'SCORE_MEAN_RESEARCH_ONLY',provider_requests:0,db_requests:0,promotion:false};
 return {...payload,digest:hash(payload)};
}
function verifiedDecision(decision,history,target,context,certificateArtifactPublishedAt){
 const created=stamp(certificateArtifactPublishedAt),frozen=stamp(decision?.frozen_at),tip=stamp(target.starts_at);
 if(![created,frozen,tip].every(finite)||created<frozen||created+999>=tip)throw Error('Missing trusted pregame candidate publication');
 const expected=frozenDecision(history,target,context,frozen);
 if(!equal(expected,decision))throw Error('Candidate decision mismatch');
 return expected;
}
function resolveHistory(original,recovery,anchor,chain,historyArtifact){
 if(historyArtifact.name===ARCHIVE)return verifyArchive(original,historyArtifact);
 if(historyArtifact.name!=='nba-v2-cohort-incremental-evidence'||historyArtifact.expired!==false||
 !Number.isSafeInteger(historyArtifact.workflow_run?.id)||historyArtifact.workflow_run.head_branch!=='prop-shop-v2'||
 !artifactDigest(historyArtifact.digest))throw Error('Invalid history artifact metadata');
 const published=stamp(historyArtifact.created_at);
 return bridge(original,recovery,anchor,chain,published+999);
}
function freezeReceipt(original,recovery,anchor,chain,targetReceipt,historyArtifact,now){
 if(!verify(targetReceipt)||!targetReceipt.records.length)throw Error('Target receipt not verified');
 if(!finite(now)||stamp(targetReceipt.completed_at)>now)throw Error('Target receipt not completed');
 const {rows,head}=resolveHistory(original,recovery,anchor,chain,historyArtifact);
 const context={history_artifact_id:historyArtifact.id,history_artifact_digest:historyArtifact.digest,history_published_at:historyArtifact.created_at,
  history_checkpoint_digest:head.digest,target_receipt_digest:targetReceipt.digest};
 // Atomic decision set: no partial artifact if one of the target fixtures
 // started before the sidecar could be frozen.
 const decisions=targetReceipt.records.map(r=>frozenDecision(rows,r,context,now));
 const payload={schema:'nba-prospective-learning-sidecar-v1',target_receipt_digest:targetReceipt.digest,history_checkpoint_digest:head.digest,
  frozen_at:iso(now),decisions,provider_requests:0,db_requests:0,promotion:false};
 return {...payload,digest:hash(payload)};
}
function verifySidecar(original,recovery,anchor,chain,targetReceipt,historyArtifact,sidecar,publishedArtifact){
 if(publishedArtifact.name!=='nba-v2-independent-prospective-receipt'||publishedArtifact.expired!==false||
 !Number.isSafeInteger(publishedArtifact.id)||!Number.isSafeInteger(publishedArtifact.workflow_run?.id)||
 publishedArtifact.workflow_run.head_branch!=='prop-shop-v2'||!artifactDigest(publishedArtifact.digest))throw Error('Invalid candidate publication metadata');
 const expected=freezeReceipt(original,recovery,anchor,chain,targetReceipt,historyArtifact,stamp(sidecar.frozen_at));
 if(!equal(expected,sidecar))throw Error('Prospective sidecar mismatch');
 const {rows,head}=resolveHistory(original,recovery,anchor,chain,historyArtifact);
 const context={history_artifact_id:historyArtifact.id,history_artifact_digest:historyArtifact.digest,history_published_at:historyArtifact.created_at,
  history_checkpoint_digest:head.digest,target_receipt_digest:targetReceipt.digest};
 for(const r of targetReceipt.records){
  const d=sidecar.decisions.find(d=>d.game_id===r.game_id);
  verifiedDecision(d,rows,r,context,publishedArtifact.created_at);
 }
 return {status:'PREGAME_PUBLICATION_VERIFIED',artifact_id:publishedArtifact.id,artifact_digest:publishedArtifact.digest,
  published_at:publishedArtifact.created_at,receipt_digest:targetReceipt.digest,sidecar_digest:sidecar.digest,
  decisions:sidecar.decisions.length,candidates:sidecar.decisions.filter(d=>d.candidate!==null).length,promotion:false};
}
if(require.main===module){try{
 const args=process.argv.slice(2),read=p=>p===null?null:JSON.parse(fs.readFileSync(p,'utf8'));
 const [o,r,a,c,target,meta,out]=args[0]==='archive'?[args[1],null,null,null,...args.slice(2)]:args;
 const result=freezeReceipt(read(o),read(r),read(a),read(c),read(target),read(meta),Date.now());
 fs.writeFileSync(out,JSON.stringify(result,null,2)+'\n',{flag:'wx'});
 console.log('NBA_PROSPECTIVE_LEARNING_FREEZE',JSON.stringify({statuses:result.decisions.map(d=>d.status),training_available:result.decisions.map(d=>d.training_available),history_digest:result.history_checkpoint_digest,digest:result.digest,provider_requests:0,db_requests:0,promotion:false}));
}catch(e){console.log('NBA_PROSPECTIVE_LEARNING_HELD',JSON.stringify({reason:e.message,promotion:false}));process.exitCode=1;}}
module.exports={frozenDecision,verifiedDecision,freezeReceipt,verifySidecar};
