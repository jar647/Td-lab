'use strict';
// Research-only observations derived from authenticated pregame and postgame
// artifacts. A digest is integrity, not proof of publication: the caller
// must authenticate the artifact against the exact successful GitHub run.
const crypto=require('node:crypto'),fs=require('node:fs');
const {verify}=require('./game_nba_slate_receipt');
const {knowledgeTime}=require('./game_nba_checkpoint_learning');
const {grade}=require('./game_simulator_learning');
const {pairedErrors,grouped,cumulative}=require('./game_nba_paired_score_metrics');
const hash=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const stamp=Date.parse,finite=Number.isFinite,eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const sha=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const artifactDigest=x=>typeof x==='string'&&/^sha256:[a-f0-9]{64}$/.test(x);
const validScore=x=>Number.isInteger(x)&&x>0;
function sealed(x,schema){
 if(!x||x.schema!==schema||x.promotion!==false||x.provider_requests!==0||x.db_requests!==0)throw Error('Invalid '+schema);
 const {digest,...p}=x;if(!sha(digest)||hash(p)!==digest)throw Error('Digest mismatch '+schema);
 return x;
}
function byId(xs){
 if(!Array.isArray(xs)||new Set(xs.map(r=>r.game_id)).size!==xs.length)throw Error('Duplicate or invalid game rows');
 return new Map(xs.map(r=>[r.game_id,r]));
}
function fixtureMatch(a,b){
 return a.game_id===b.game_id&&a.home_team===b.home_team&&a.away_team===b.away_team&&stamp(a.starts_at)===stamp(b.starts_at);
}
function observedRow(r,g,outcome){
 if(!fixtureMatch(r,g)||r.captured_at!==g.captured_at||!eq(r.forecast,g.forecast)||r.nba_score_distribution.digest!==g.distribution_digest||
 !validScore(g.actual?.home)||!validScore(g.actual?.away)||g.actual.home===g.actual.away)throw Error('Verified result does not match frozen forecast');
 const observed=knowledgeTime(outcome,g),row=grade(r,g.actual,observed);
 if(!row.grade||!eq(row.grade.errors,g.errors))throw Error('Baseline score errors do not match');
 return {...row,verified_outcome:{observed_at:new Date(observed).toISOString(),source_report_digest:outcome.digest}};
}
function batch(target,sidecar,publication,outcome,report){
 if(!verify(target)||!target.records.length)throw Error('Invalid frozen receipt');
 sealed(sidecar,'nba-prospective-learning-sidecar-v1');
 sealed(outcome,'nba-cohort-grading-v2');
 sealed(report,'nba-prospective-candidate-evaluation-v1');
 if(sidecar.target_receipt_digest!==target.digest||outcome.target_receipt_digest!==target.digest||
 report.target_receipt_digest!==target.digest||report.sidecar_digest!==sidecar.digest||report.outcome_report_digest!==outcome.digest||
 !eq(report.publication,publication)||publication.status!=='PREGAME_PUBLICATION_VERIFIED'||publication.receipt_digest!==target.digest||
 publication.sidecar_digest!==sidecar.digest||!artifactDigest(publication.artifact_digest)||
 !finite(stamp(publication.published_at))||publication.decisions!==target.records.length||
 stamp(publication.published_at)<stamp(sidecar.frozen_at)||stamp(sidecar.frozen_at)<stamp(target.completed_at))throw Error('Evidence linkage mismatch');
 const outcomes=byId(outcome.games),decisions=byId(sidecar.decisions),evaluations=byId(report.games);
 if([outcomes,decisions,evaluations].some(x=>x.size!==target.records.length))throw Error('Coverage mismatch');
 const rows=[],held=[],pairs=[];
 for(const r of target.records){
  const g=outcomes.get(r.game_id),d=decisions.get(r.game_id),e=evaluations.get(r.game_id);
  if(!g||!d||!e||!fixtureMatch(r,g)||r.captured_at!==g.captured_at||!eq(r.forecast,g.forecast)||
     r.nba_score_distribution.digest!==g.distribution_digest||stamp(publication.published_at)+999>=stamp(r.starts_at)||
     d.forecast_sha256!==hash(r.forecast)||d.target_receipt_digest!==target.digest)throw Error('Frozen fixture linkage mismatch');
  if(g.status!=='GRADED'){
   if(e.status!=='AWAITING_VERIFIED_FINAL'||g.actual!==null||g.errors!==null)throw Error('Unverified result present');
   held.push(r.game_id);continue;
  }
  if(d.candidate?e.status!=='PAIRED'||e.decision_digest!==d.digest||e.outcome_report_digest!==outcome.digest:e.status!=='NO_FROZEN_CANDIDATE')throw Error('Candidate coverage mismatch');
  if(d.candidate){
   const errors=pairedErrors(r.forecast,d.candidate,g.actual);
   if(e.group!==r.group||!eq(e.baseline,errors.baseline)||!eq(e.candidate,errors.candidate))throw Error('Paired candidate score mismatch');
   pairs.push({game_id:r.game_id,group:r.group,...errors});
  }
  rows.push(observedRow(r,g,outcome));
 }
 if(rows.length!==outcome.coverage.graded||rows.length!==report.coverage.verified_finals||held.length!==report.coverage.awaiting||
 rows.length+held.length!==report.coverage.frozen||report.coverage.paired!==pairs.length||report.coverage.no_frozen_candidate!==rows.length-pairs.length||
 !eq(report.groups,grouped([...new Set(target.records.map(r=>r.group))],pairs)))throw Error('Verified coverage or paired group mismatch');
 const p={schema:'nba-v2-verified-observation-batch-v1',status:'RESEARCH_ONLY',target_receipt_digest:target.digest,sidecar_digest:sidecar.digest,
  capture_publication:publication,outcome_report_digest:outcome.digest,candidate_report_digest:report.digest,
  rows,held,provider_requests:0,db_requests:0,promotion:false};
 return {...p,digest:hash(p)};
}
function validRow(r,cutoff){
 const observed=stamp(r?.verified_outcome?.observed_at),captured=stamp(r?.captured_at),tip=stamp(r?.starts_at);
 if(r?.sport!=='NBA'||typeof r.game_id!=='string'||!r.game_id||typeof r.group!=='string'||!r.group||
 ![observed,captured,tip,cutoff].every(finite)||!(captured<tip&&tip<observed&&observed<=cutoff)||
 !r.grade||stamp(r.grade.graded_at)!==observed||!sha(r.verified_outcome.source_report_digest)||
 !validScore(r.grade.actual?.home)||!validScore(r.grade.actual?.away)||r.grade.actual.home===r.grade.actual.away||
 ![r.forecast?.home,r.forecast?.away,r.forecast?.margin,r.forecast?.total].every(finite))throw Error('Invalid observation chronology or score');
 const rebuilt=grade({...r,grade:null},r.grade.actual,observed);
 if(!rebuilt.grade||!eq(rebuilt.grade.errors,r.grade.errors))throw Error('Invalid observation errors');
}
function validArtifact(a,asOf){
 const t=stamp(a?.created_at),w=a?.workflow_run;
 if(a?.name!=='nba-v2-prospective-candidate-grade-evidence'||a.expired!==false||!Number.isSafeInteger(a.id)||a.id<1||
 !artifactDigest(a.digest)||!finite(t)||t+999>asOf||w?.head_branch!=='prop-shop-v2'||
 w.repository_id!==1430189698||w.head_repository_id!==1430189698||!Number.isSafeInteger(w.id)||w.id<1)throw Error('Invalid grading artifact provenance');
 return t+999;
}
// Recompute every batch from the captured bundle. Repeated grade runs may
// add newly final games but cannot revise an accepted physical game.
function historicalRows(bundle,asOf){
 if(!bundle)return null;
 const {artifact:a,report:h,publication}=bundle,w=a?.workflow_run,known=stamp(a?.created_at)+999;
 if(a?.name!=='nba-v2-historical-score-observations'||a.expired!==false||!artifactDigest(a.digest)||!Number.isSafeInteger(a.id)||a.id<1||
 !finite(known)||known>asOf||w?.head_branch!=='prop-shop-v2'||w.repository_id!==1430189698||w.head_repository_id!==1430189698||
 !Number.isSafeInteger(w.id)||w.id<1)throw Error('Invalid historical artifact provenance');
 sealed(h,'nba-v2-historical-score-observations-v1');
 const {GROUP,PRE,POST}=require('./game_nba_historical_score_import');
 if(h.group!==GROUP||h.pregame_commit!==PRE||h.graded_commit!==POST||!eq(h.publication,publication)||
 publication.commit!==PRE||publication.run_id!==52637850113||publication.job_id!==162892319436||
 !finite(stamp(h.audited_at))||stamp(h.audited_at)>known||
 h.coverage.verified!==h.rows.length||h.coverage.held!==h.held.length||h.coverage.existing_graded!==h.rows.length+h.held.length)throw Error('Historical import evidence mismatch');
 const reports=new Map(),seen=new Set();
 for(const report of h.reports){sealed(report,'nba-cohort-grading-v2');if(reports.has(report.digest))throw Error('Duplicate historical score report');reports.set(report.digest,report);}
 for(const r of h.rows){
  validRow(r,known);
  const tagged=r.historical_score_only,source=reports.get(r.verified_outcome.source_report_digest),g=source?.games.find(g=>g.game_id===r.game_id);
  if(seen.has(r.game_id)||r.group!==GROUP||!tagged||r.nba_score_distribution||tagged.distribution_evidence!==false||tagged.market_settlement!==false||
   tagged.pregame_commit!==PRE||tagged.published_at!==publication.workflow_completed_at||!sha(tagged.original_forecast_sha256)||
   !finite(stamp(tagged.original_graded_at))||stamp(tagged.original_graded_at)<=stamp(r.starts_at)||
   stamp(tagged.published_at)+999>=stamp(r.starts_at)||tagged.score_report_digest!==source?.digest||
   !g||!fixtureMatch(r,g)||!eq(r.forecast,g.forecast)||r.captured_at!==g.captured_at||
   !eq(r.grade.actual,g.actual)||!eq(r.grade.errors,g.errors)||knowledgeTime(source,g)!==stamp(r.grade.graded_at))throw Error('Invalid imported historical observation');
  seen.add(r.game_id);
 }
 return {artifact_id:a.id,artifact_digest:a.digest,run_id:w.id,published_at:a.created_at,import_digest:h.digest,verified:h.rows.length,held:h.held.length,rows:h.rows};
}
function merge(pilotRows,pilotPublishedAt,bundles,asOf,historicalBundle=null){
 const cutoff=stamp(pilotPublishedAt)+999;
 if(!finite(asOf)||!finite(cutoff)||cutoff>asOf)throw Error('Invalid pilot cutoff');
 const accepted=new Map(),sources=[],duplicates=[],paired=[];
 byId(pilotRows);
 for(const r of pilotRows.filter(r=>r.grade)){validRow(r,cutoff);accepted.set(r.game_id,r);}
 const historical=historicalRows(historicalBundle,asOf);
 let historicalSummary=null;
 if(historical){
  let added=0,overlap=0;
  for(const r of historical.rows){
   const prior=accepted.get(r.game_id);
   if(prior){
    if(!fixtureMatch(prior,r)||prior.grade.actual.home!==r.grade.actual.home||prior.grade.actual.away!==r.grade.actual.away)throw Error('Conflicting historical and pilot final');
    duplicates.push({game_id:r.game_id,retained_report_digest:prior.verified_outcome.source_report_digest,ignored_report_digest:r.verified_outcome.source_report_digest,status:'PILOT_RECEIPT_RETAINED'});overlap++;continue;
   }
   accepted.set(r.game_id,r);added++;
  }
  const {rows:ignored,...source}=historical;historicalSummary={...source,added,overlap};
 }
 let seen=new Set();
 const ordered=bundles.map(b=>({b,cutoff:validArtifact(b.artifact,asOf)}));
 let previous=null;
 for(const {b,cutoff:known} of ordered){
  if(previous&&(known<previous.known||known===previous.known&&b.artifact.id<previous.id))throw Error('Grading artifacts must be appended in publication order');
  previous={known,id:b.artifact.id};
  if(seen.has(b.artifact.id))throw Error('Duplicate grading artifact');
  seen.add(b.artifact.id);
  if(stamp(b.publication.published_at)+999>=known||stamp(b.outcome.graded_as_of)>known)throw Error('Grading publication chronology mismatch');
  const reconstructed=batch(b.target,b.sidecar,b.publication,b.outcome,b.report);
  sealed(b.observations,'nba-v2-verified-observation-batch-v1');
  if(!eq(reconstructed,b.observations))throw Error('Stored observation batch mismatch');
  let added=0,ignored=0;
  for(const r of reconstructed.rows){
   validRow(r,known);const prior=accepted.get(r.game_id);
   if(prior){
    if(!fixtureMatch(prior,r)||prior.grade.actual.home!==r.grade.actual.home||prior.grade.actual.away!==r.grade.actual.away)throw Error('Conflicting verified physical game');
    duplicates.push({game_id:r.game_id,retained_report_digest:prior.verified_outcome.source_report_digest,ignored_report_digest:r.verified_outcome.source_report_digest,
     status:eq(prior.forecast,r.forecast)&&prior.group===r.group?'REPEATED_GRADE_IGNORED':'LATER_FORECAST_REVISION_IGNORED'});
    ignored++;continue;
   }
   accepted.set(r.game_id,r);added++;
   // Pair only the first accepted physical game's frozen candidate, if any.
   // Later re-grades/revisions cannot inflate or cherry-pick review samples.
   const decision=b.sidecar.decisions.find(d=>d.game_id===r.game_id);
   if(decision?.candidate){
    const errors=pairedErrors(r.forecast,decision.candidate,r.grade.actual);
    paired.push({game_id:r.game_id,group:r.group,...errors,candidate_forecast:decision.candidate,
     decision_digest:decision.digest,outcome_report_digest:b.outcome.digest,artifact_id:b.artifact.id});
   }
  }
  sources.push({artifact_id:b.artifact.id,artifact_digest:b.artifact.digest,run_id:b.artifact.workflow_run.id,published_at:b.artifact.created_at,
   batch_digest:reconstructed.digest,added,ignored,held:reconstructed.held.length});
 }
 const rows=[...accepted.values()];
 const p={schema:'nba-v2-cumulative-observations-v1',status:'RESEARCH_ONLY',as_of:new Date(asOf).toISOString(),
  pilot_published_at:pilotPublishedAt,pilot_graded:pilotRows.filter(r=>r.grade).length,historical:historicalSummary,sources,duplicates,rows,
  groups:[...new Set(rows.map(r=>r.group))].map(group=>({group,verified_games:rows.filter(r=>r.group===group).length,training_minimum:30})),
  paired_evaluation:cumulative([...new Set(rows.map(r=>r.group))],paired),provider_requests:0,db_requests:0,promotion:false};
 return {...p,digest:hash(p)};
}
if(require.main===module)try{
 const [pilotDir,pilotMetaFile,bundleDir,manifestFile,out,historicalDir]=process.argv.slice(2),path=require('node:path');
 const read=p=>JSON.parse(fs.readFileSync(p,'utf8')),meta=read(pilotMetaFile),now=Date.now();
 if(meta.name!=='nba-v2-cohort-incremental-evidence'||meta.expired!==false||!artifactDigest(meta.digest)||
 meta.workflow_run?.head_branch!=='prop-shop-v2'||meta.workflow_run?.repository_id!==1430189698||
 !Number.isSafeInteger(meta.id)||!Number.isSafeInteger(meta.workflow_run.id))throw Error('Invalid pilot artifact metadata');
 const {bridge}=require('./game_nba_checkpoint_learning');
 const {rows,head}=bridge(read(path.join(pilotDir,'original/nba-v2-prospective-receipt.json')),read(path.join(pilotDir,'recovered/recovery.json')),
  read(path.join(pilotDir,'prior/cohort-grade.json')),read(path.join(pilotDir,'chain.json')),stamp(meta.created_at)+999);
 const ids=fs.readFileSync(manifestFile,'utf8').split(/\r?\n/).filter(Boolean);
 if(ids.some(id=>!(/^[1-9][0-9]*$/).test(id))||new Set(ids).size!==ids.length||fs.readdirSync(bundleDir).length!==ids.length)throw Error('Archive manifest mismatch');
 const bundles=ids.map(id=>{
  const base=path.join(bundleDir,id),get=p=>read(path.join(base,p));
  const artifact=get('metadata.json'),publication=get('evidence/reverified-publication.json'),capture=get('evidence/live-capture-meta.json');
  if(String(artifact.workflow_run?.id)!==id||publication.artifact_id!==capture.id||publication.artifact_digest!==capture.digest||
     publication.published_at!==capture.created_at)throw Error('Archive bundle provenance mismatch');
  return {artifact,publication,target:get('evidence/target/nba-v2-prospective-receipt.json'),sidecar:get('evidence/target/learning-sidecar.json'),
   outcome:get('evidence/outcome.json'),report:get('evidence/candidate-grade.json'),observations:get('evidence/observations.json')};
 });
 const historical=historicalDir?{artifact:read(path.join(historicalDir,'metadata.json')),report:read(path.join(historicalDir,'historical-observations.json')),publication:read(path.join(historicalDir,'historical-publication.json'))}:null;
 const archive=merge(rows,meta.created_at,bundles,now,historical),{digest,...p}=archive;
 const payload={...p,pilot_artifact:{id:meta.id,digest:meta.digest,run_id:meta.workflow_run.id,checkpoint_head:head.digest}};
 const output={...payload,digest:hash(payload)};
 fs.writeFileSync(out,JSON.stringify(output,null,2)+'\n',{flag:'wx'});
 console.log('NBA_OBSERVATION_ARCHIVE',JSON.stringify({pilot_graded:archive.pilot_graded,historical:archive.historical,verified_games:archive.rows.length,grade_artifacts:archive.sources.length,duplicates:archive.duplicates.length,groups:archive.groups,paired_evaluation:{paired_games:archive.paired_evaluation.paired_games,groups:archive.paired_evaluation.groups},promotion:false}));
}catch(e){console.log('NBA_OBSERVATION_ARCHIVE_HELD',JSON.stringify({reason:e.message,promotion:false}));process.exitCode=1;}
module.exports={batch,merge};
