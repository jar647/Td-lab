'use strict';
// Integration acceptance using the authenticated real archive and an explicitly
// synthetic future game; never persist the synthetic forecast or result.
const fs=require('node:fs'),crypto=require('node:crypto'),assert=require('node:assert/strict');
const {verifyArchive}=require('./game_nba_archive_training');
const {freezeReceipt,verifySidecar}=require('./game_nba_prospective_learning');
const {seal,privateFree}=require('./game_nba_slate_receipt');
const {evaluate}=require('./game_nba_prospective_candidate_grade');
const {batch,merge}=require('./game_nba_learning_observations');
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
 // Exercise the same authenticated archive through a stale production feed.
 const detail=(r)=>({header:{id:r.game_id,season:{type:2},competitions:[{id:r.game_id,date:r.starts_at,status,competitors:[
  {homeAway:'home',team:{id:'h',displayName:r.home_team},score:'112'},{homeAway:'away',team:{id:'a',displayName:r.away_team},score:'105'}]}]},
  boxscore:{players:[['h',r.home_team],['a',r.away_team]].map(([id,name],i)=>({team:{id,displayName:name},statistics:[{labels:['PTS','FG','3PT','FT'],
   athletes:Array.from({length:7},(_,j)=>({athlete:{id:id+j},stats:i?['15','6-12','1-4','2-3']:['16','6-12','2-5','2-3']}))}]}))}});
 const stuck={...final,status:'STATUS_SCHEDULED',players:[]};
 const stale={generated_at:iso(t-1),games:[stuck]};
 const recoveredEvent=structuredClone(event);recoveredEvent.competitions[0].competitors[0].score='112';
 let calls=0;
 const recoveryOpts={clock:()=>end,summaryLoad:async id=>{assert.equal(id,rec.game_id);calls++;return {body:JSON.stringify(detail(rec)),retrieved_at:iso(end)};},
  scoreboardLoad:async()=>({body:JSON.stringify({events:[recoveredEvent]}),retrieved_at:iso(end)})};
 const rescue=await evaluate(...args,sidecar,pub,stale,'a'.repeat(40),recoveryOpts);
 assert.equal(calls,1);assert.equal(rescue.report.coverage.verified_finals,1);assert.equal(rescue.observations.rows.length,1);
 assert.equal(rescue.outcome.games[0].actual.source,'ESPN summary player box score');assert.equal(rescue.outcome.result_recovery.requests,1);
 const held=await evaluate(...args,sidecar,pub,stale,'a'.repeat(40),{...recoveryOpts,clock:()=>t+5000,summaryLoad:async()=>{throw Error('Pregame pull');}});
 assert.equal(held.report.coverage.verified_finals,0);assert.equal(held.outcome.scoreboard.requests,0);assert.equal(held.outcome.result_recovery,undefined);
 const wrong=await evaluate(...args,sidecar,pub,stale,'a'.repeat(40),{...recoveryOpts,scoreboardLoad:async()=>({body:JSON.stringify({events:[event]}),retrieved_at:iso(end)})});
 assert.equal(wrong.report.coverage.verified_finals,0);assert.equal(wrong.observations.rows.length,0);
 // Mixed slate: preserve a valid existing final while recovering a second
 // exact nonfinal game from the same stale feed, without touching the final.
 const rec2=structuredClone(rec);rec2.game_id='synthetic-archive-second';rec2.key=JSON.stringify([rec2.group,rec2.game_id,rec2.starts_at]);
 const {digest:old2,...cert2}=rec2.nba_score_distribution;cert2.game_id=rec2.game_id;rec2.nba_score_distribution={...cert2,digest:hash(cert2)};
 const target2=seal({input_commit:'a'.repeat(40),engine_commit:'b'.repeat(40),started_at:iso(t-1000)},
  [rec,rec2].map(r=>({game_id:r.game_id,home_team:r.home_team,away_team:r.away_team,starts_at:r.starts_at,status:'CAPTURED'})),[rec,rec2],iso(t+1000));
 const args2=[archive,null,null,null,target2,meta],side2=freezeReceipt(...args2,t+2000);
 const end2=end+hour,feed2={generated_at:iso(t+hour+60000),games:[final,{...stuck,id:rec2.game_id}]};
 const event2=structuredClone(recoveredEvent);event2.id=rec2.game_id;event2.competitions[0].id=rec2.game_id;
 const ids=[];
 const mixed=await evaluate(...args2,side2,pub,feed2,'a'.repeat(40),{clock:()=>end2,summaryLoad:async id=>{ids.push(id);return {body:JSON.stringify(detail(rec2)),retrieved_at:iso(end2)};},
  scoreboardLoad:async()=>({body:JSON.stringify({events:[event,event2]}),retrieved_at:iso(end2)})});
 assert.deepEqual(ids,[rec2.game_id]);assert.equal(mixed.report.coverage.verified_finals,2);assert.equal(mixed.observations.rows.length,2);
 assert.equal(mixed.outcome.games[0].actual.source,'existing NBA final box-score feed');assert.equal(mixed.outcome.games[1].actual.source,'ESPN summary player box score');
 console.log('NBA PROSPECTIVE STALE RECOVERY ACCEPTANCE: mature exact summary, pre-tip no pulls, disagreement held, mixed verified finals PASS');
 // In-memory synthetic 30-game training fixture: never persisted or
 // treated as actual verified history. Exercise the positive candidate path.
 const syntheticHistory=structuredClone(archive);
 const extras=Math.max(0,30-count);
 for(let i=0;i<extras;i++){
  const copy=structuredClone(pilot);copy.game_id='synthetic-training-only-'+i;
  copy.key=JSON.stringify([copy.group,copy.game_id,copy.starts_at]);
  syntheticHistory.rows.push(copy);
 }
 syntheticHistory.pilot_graded+=extras;
 syntheticHistory.groups.find(g=>g.group===rec.group).verified_games+=extras;
 const syntheticMeta={...meta,id:919191,digest:'sha256:'+'4'.repeat(64)};
 const positiveArgs=[rehash(syntheticHistory),null,null,null,target,syntheticMeta];
 const positiveSidecar=freezeReceipt(...positiveArgs,t+2000);
 assert.equal(positiveSidecar.decisions[0].status,'CANDIDATE_FROZEN');
 const positive=await evaluate(...positiveArgs,positiveSidecar,pub,feed,'a'.repeat(40),{clock:()=>end,scoreboardLoad:async()=>({body:JSON.stringify({events:[event]}),retrieved_at:iso(end)})});
 assert.equal(positive.report.coverage.paired,1);
 const makeArtifact=(id,offset)=>({id,name:'nba-v2-prospective-candidate-grade-evidence',digest:'sha256:'+'5'.repeat(64),expired:false,created_at:iso(end+offset),
  workflow_run:{id:id+1,head_branch:'prop-shop-v2',repository_id:1430189698,head_repository_id:1430189698}});
 const bundle={artifact:makeArtifact(995001,3000),target,sidecar:positiveSidecar,publication:positive.report.publication,...positive};
 const again={...bundle,artifact:makeArtifact(995003,5000)};
 const merged=merge([],meta.created_at,[bundle,again],end+10000);
 assert.equal(merged.rows.length,1);assert.equal(merged.duplicates.length,1);assert.equal(merged.paired_evaluation.paired_games,1);
 assert.equal(merged.paired_evaluation.groups[0].status,'INSUFFICIENT_OR_NO_IMPROVEMENT');
 assert.deepEqual(merged.paired_evaluation.pairs[0].baseline,positive.report.games[0].baseline);
 const tampered=structuredClone(positive.report);tampered.games[0].candidate.total+=1;
 assert.throws(()=>batch(target,positiveSidecar,positive.report.publication,positive.outcome,rehash(tampered)),/Paired candidate score mismatch/);
 console.log('NBA CUMULATIVE PAIRED ARCHIVE ACCEPTANCE: synthetic positive path, repeated game dedup, altered errors rejected PASS');
 console.log('NBA ARCHIVE LEARNING ACCEPTANCE',JSON.stringify({verified_same_group:count,training_available:d.training_available,decision_status:d.status,synthetic_postgame_verified:1,real_provider_requests:0,promotion:false}));
})().catch(e=>{console.error(e);process.exitCode=1;});
