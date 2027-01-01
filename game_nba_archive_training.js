'use strict';
// The archive must already have been authenticated against the exact GitHub
// run and ZIP digest by the workflow. Validate the content and training
// chronology again before allowing any score-mean learning.
const crypto=require('node:crypto');
const {grade}=require('./game_simulator_learning');
const {pairedErrors,cumulative}=require('./game_nba_paired_score_metrics');
const hash=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b),stamp=Date.parse,finite=Number.isFinite;
const sha=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const artifactDigest=x=>typeof x==='string'&&/^sha256:[a-f0-9]{64}$/.test(x);
const score=x=>Number.isInteger(x)&&x>0;
const NAME='nba-v2-cumulative-observation-evidence';
function verifyArchive(archive,artifact){
 const w=artifact?.workflow_run,published=stamp(artifact?.created_at);
 if(artifact?.name!==NAME||artifact.expired!==false||!Number.isSafeInteger(artifact.id)||artifact.id<1||!artifactDigest(artifact.digest)||
 !finite(published)||w?.head_branch!=='prop-shop-v2'||w.repository_id!==1430189698||w.head_repository_id!==1430189698||
 !Number.isSafeInteger(w.id)||w.id<53089531136)throw Error('Invalid cumulative archive artifact');
 if(!archive||archive.schema!=='nba-v2-cumulative-observations-v1'||archive.status!=='RESEARCH_ONLY'||archive.promotion!==false||
 archive.provider_requests!==0||archive.db_requests!==0)throw Error('Invalid cumulative archive');
 const {digest,...p}=archive,asOf=stamp(archive.as_of);
 if(!sha(digest)||hash(p)!==digest||!finite(asOf)||asOf>published+999||
 !archive.pilot_artifact||!artifactDigest(archive.pilot_artifact.digest)||!sha(archive.pilot_artifact.checkpoint_head)||
 !archive.historical||!artifactDigest(archive.historical.artifact_digest)||!sha(archive.historical.import_digest)||
 !finite(stamp(archive.historical.published_at))||stamp(archive.historical.published_at)+999>asOf||
 !Array.isArray(archive.rows)||!Array.isArray(archive.sources)||!Array.isArray(archive.groups)||
 !Array.isArray(archive.duplicates))throw Error('Invalid cumulative archive evidence or digest');
 const h=archive.historical;
 if(![archive.pilot_graded,h.verified,h.added,h.overlap,h.held].every(x=>Number.isInteger(x)&&x>=0)||h.verified!==h.added+h.overlap||
 archive.sources.some(s=>!Number.isInteger(s.added)||s.added<0||!artifactDigest(s.artifact_digest)||!finite(stamp(s.published_at))||stamp(s.published_at)+999>asOf)||
 archive.rows.length!==archive.pilot_graded+h.added+archive.sources.reduce((n,s)=>n+s.added,0))throw Error('Cumulative archive coverage mismatch');
 const ids=new Set(),counts=new Map();
 for(const r of archive.rows){
  const captured=stamp(r.captured_at),tip=stamp(r.starts_at),observed=stamp(r.verified_outcome?.observed_at),f=r.forecast,p=f?.probabilities;
  const expectedGroup=['NBA','ui-strength',r.engine_version,r.model_version,100000,'simulated-score-v1'].join('|');
  if(typeof r.game_id!=='string'||!r.game_id||ids.has(r.game_id)||r.sport!=='NBA'||r.mode!=='ui-strength'||r.group!==expectedGroup||r.draws!==100000||
  ![captured,tip,observed].every(finite)||!(captured<tip&&tip<observed&&observed<=asOf)||
  stamp(r.grade?.graded_at)!==observed||!sha(r.verified_outcome?.source_report_digest)||
  !score(r.grade?.actual?.home)||!score(r.grade?.actual?.away)||r.grade.actual.home===r.grade.actual.away||
  f?.basis!=='simulated-score-v1'||![f.home,f.away,f.margin,f.total,p?.home,p?.away,p?.tie].every(finite)||
  [p.home,p.away,p.tie].some(x=>x<0||x>1)||Math.abs(p.home+p.away+p.tie-1)>1e-8)throw Error('Invalid archived training observation');
  if(r.historical_score_only){
   if(r.nba_score_distribution||r.historical_score_only.distribution_evidence!==false||r.historical_score_only.market_settlement!==false||
   !finite(stamp(r.historical_score_only.published_at))||stamp(r.historical_score_only.published_at)+999>=tip)throw Error('Invalid score-only provenance');
  }else if(!sha(r.nba_score_distribution?.digest))throw Error('Missing prospective distribution evidence');
  const rebuilt=grade({...r,grade:null},r.grade.actual,observed);
  if(!rebuilt.grade||!eq(rebuilt.grade.errors,r.grade.errors))throw Error('Archived score errors mismatch');
  ids.add(r.game_id);counts.set(r.group,(counts.get(r.group)||0)+1);
 }
 if(archive.groups.length!==counts.size||new Set(archive.groups.map(g=>g.group)).size!==counts.size||
 archive.groups.some(g=>g.verified_games!==counts.get(g.group)||g.training_minimum!==30))throw Error('Archive group counts mismatch');
 // Older immutable archives predate cumulative paired validation. New
 // archives include a recomputable review, never used as training outcomes.
 if(archive.paired_evaluation!==undefined){
  const review=archive.paired_evaluation,pairs=review?.pairs;
  if(!Array.isArray(pairs))throw Error('Invalid cumulative paired evidence');
  const byGame=new Map(archive.rows.map(r=>[r.game_id,r]));
  for(const p of pairs){
   const r=byGame.get(p.game_id);
   if(!r||r.historical_score_only||p.group!==r.group||!sha(p.decision_digest)||
    p.outcome_report_digest!==r.verified_outcome.source_report_digest||!archive.sources.some(s=>s.artifact_id===p.artifact_id&&s.added>0))throw Error('Unlinked cumulative paired result');
   const errors=pairedErrors(r.forecast,p.candidate_forecast,r.grade.actual);
   if(!eq(errors.baseline,p.baseline)||!eq(errors.candidate,p.candidate))throw Error('Invalid cumulative paired errors');
  }
  if(!eq(cumulative([...counts.keys()],pairs),review))throw Error('Cumulative paired review mismatch');
 }
 return {rows:archive.rows,head:{digest}};
}
module.exports={verifyArchive,NAME};
