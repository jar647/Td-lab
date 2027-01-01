'use strict';
// Integration acceptance using the authenticated real archive and an explicitly
// synthetic future game; never persist the synthetic forecast or result.
const fs=require('node:fs'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {verifyArchive}=require('./game_nba_archive_training');
const {freezeReceipt,verifySidecar}=require('./game_nba_prospective_learning');
const {seal,privateFree}=require('./game_nba_slate_receipt');
const {evaluate}=require('./game_nba_prospective_candidate_grade');
const iso=x=>new Date(x).toISOString(),hash=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
(async()=>{
 const [file,metaFile,expected]=process.argv.slice(2),archive=read(file),meta=read(metaFile);
 const {rows}=verifyArchive(archive,meta),pilot=rows.find(r=>r.nba_score_distribution);
 assert(pilot,'No authenticated prospective receipt in archive');
 const t=Math.max(Date.now()+60000,Date.parse(meta.created_at)+5000),hour=3600000;
 const rec=privateFree(structuredClone(pilot));
 rec.game_id='synthetic-archive-future';rec.captured_at=iso(t);rec.starts_at=iso(t+hour);rec.key=JSON.stringify([rec.group,rec.game_id,rec.starts_at]);
 const {digest:old,...cert}=rec.nba_score_distribution;
 Object.assign(cert,{game_id:rec.game_id,captured_at:rec.captured_at,starts_at:rec.starts_at});
 rec.nba_score_distribution={...cert,digest:hash(cert)};
 const target=seal({input_commit:'a'.repeat(40),engine_commit:'b'.repeat(40),started_at:iso(t-1000)},
  [{game_id:rec.game_id,home_team:rec.home_team,away_team:rec.away_team,starts_at:rec.starts_at,status:'CAPTURED'}],[rec],iso(t+1000));
 const args=[archive,null,null,null,target,meta],sidecar=freezeReceipt(...args,t+2000),d=sidecar.decisions[0];
 const count=rows.filter(r=>r.group===rec.group).length;
 if(expected!==undefined)assert.equal(count,Number(expected));
 assert.equal(d.training_available,count);assert.equal(d.training.length,Math.min(count,100));
 assert.equal(d.status,count>=30?'CANDIDATE_FROZEN':'INSUFFICIENT_PRIOR_VERIFIED_GAMES');
 assert.equal(d.history_checkpoint_digest,archive.digest);assert.equal(d.history_artifact_id,meta.id);
 const pub={id:535353,name:'nba-v2-independent-prospective-receipt',digest:'sha256:'+'a'.repeat(64),expired:false,created_at:iso(t+3000),workflow_run:{id:100,head_branch:'prop-shop-v2'}};
 const proof=verifySidecar(...args,sidecar,pub);
 assert.equal(proof.candidates,count>=30?1:0);assert.equal(proof.promotion,false);
 // GitHub's created_at is rounded down to whole seconds. A freeze at
 // .500 must reject publication in that same second, but the next
 // whole second is valid (provided it is still pre-tip).
 const fractional=Math.floor((t+5000)/1000)*1000+500;
 const fractionalSidecar=freezeReceipt(...args,fractional);
 const sameSecond=iso(Math.floor(fractional/1000)*1000);
 const nextSecond=iso(Math.floor(fractional/1000)*1000+1000);
 assert.throws(()=>verifySidecar(...args,fractionalSidecar,{...pub,created_at:sameSecond}),/publication/);
 assert.equal(verifySidecar(...args,fractionalSidecar,{...pub,created_at:nextSecond}).status,'PREGAME_PUBLICATION_VERIFIED');
 assert.throws(()=>verifySidecar(...args,sidecar,{...pub,created_at:rec.starts_at}),/publication/);
 assert.throws(()=>verifySidecar(archive,null,null,null,target,{...meta,id:meta.id+1},sidecar,pub),/mismatch/);
 assert.throws(()=>freezeReceipt(...args,t+hour),/not pregame/);
 assert.throws(()=>verifyArchive({...archive,rows:archive.rows.slice(1)},meta),/digest/);
 const rehash=x=>{const {digest,...p}=x;return {...p,digest:hash(p)};};
 const duplicated=structuredClone(archive);duplicated.rows[1]=duplicated.rows[0];
 assert.throws(()=>verifyArchive(rehash(duplicated),meta),/Invalid archived training observation/);
 const future=structuredClone(archive);future.rows[0].grade.graded_at=future.rows[0].verified_outcome.observed_at=iso(t+hour);
 assert.throws(()=>verifyArchive(rehash(future),meta),/Invalid archived training observation/);
 const late=freezeReceipt(archive,null,null,null,target,{...meta,created_at:iso(t+500)},t+2000);
 assert.equal(late.decisions[0].training_available,0);assert.equal(late.decisions[0].status,'HISTORY_NOT_AVAILABLE_AT_CAPTURE');
 const end=t+3*hour,final={id:rec.game_id,home:rec.home_team,away:rec.away_team,date:rec.starts_at,season_type:2,status:'STATUS_FINAL',
  players:[...Array.from({length:8},(_,i)=>({team:rec.home_team,stats:{PTS:i===0?17:14}})),...Array.from({length:8},(_,i)=>({team:rec.away_team,stats:{PTS:i===0?14:13}}))]};
 const feed={generated_at:iso(end-1),games:[final]},status={type:{name:'STATUS_FINAL',completed:true}};
 const event={id:rec.game_id,date:rec.starts_at,season:{type:2},status,competitions:[{id:rec.game_id,date:rec.starts_at,status,competitors:[
  {homeAway:'home',team:{displayName:rec.home_team},score:'115'},{homeAway:'away',team:{displayName:rec.away_team},score:'105'}]}]};
 const out=await evaluate(...args,sidecar,pub,feed,'a'.repeat(40),{clock:()=>end,scoreboardLoad:async()=>({body:JSON.stringify({events:[event]}),retrieved_at:iso(end)})});
 assert.equal(out.report.coverage.verified_finals,1);assert.equal(out.report.coverage.paired,count>=30?1:0);
 assert.equal(out.observations.rows.length,1);assert.equal(out.report.promotion,false);
 console.log('NBA ARCHIVE LEARNING ACCEPTANCE',JSON.stringify({verified_same_group:count,training_available:d.training_available,decision_status:d.status,synthetic_postgame_verified:1,real_provider_requests:0,promotion:false}));
})().catch(e=>{console.error(e);process.exitCode=1;});
