'use strict';
const assert=require('node:assert/strict');
const {prepare,verifyHistory,GROUP,PRE}=require('./game_nba_historical_score_import');
const {grade}=require('./game_simulator_learning');
const iso=s=>s,cap='2026-12-29T23:40:00Z',tip='2026-12-30T00:00:00Z',end='2026-12-30T04:00:00Z',now=Date.parse('2027-01-01T04:00:00Z');
const f={key:'a',sport:'NBA',mode:'ui-strength',group:GROUP,engine_version:'e',model_version:'m',game_id:'1',captured_at:cap,starts_at:tip,home_team:'Home',away_team:'Away',draws:100000,seed:1,strength_error:null,
 forecast:{basis:'simulated-score-v1',home:110,away:105,margin:5,total:215,probabilities:{home:.6,away:.4,tie:0}},input_timestamps:{games:cap},grade:null};
const proof={schema:'nba-v2-historical-pregame-publication-v1',commit:PRE,run_id:52637850113,job_id:162892319436,push_at:'2026-12-29T23:43:14.648Z',workflow_completed_at:'2026-12-29T23:43:16Z',log_sha256:'a'.repeat(64)};
const pre={generated_at:'2026-12-29T23:43:12Z',records:[f]};
const graded=grade(f,{home:112,away:104},Date.parse(end));
const post={generated_at:end,records:[graded]};
const final={id:'1',home:'Home',away:'Away',date:tip,season_type:2,status:'STATUS_FINAL',
 players:[...Array.from({length:8},()=>({team:'Home',stats:{PTS:14}})),...Array.from({length:8},()=>({team:'Away',stats:{PTS:13}}))]};
const feed={generated_at:end,games:[final]};
assert.equal(prepare(pre,post,feed,proof,now).rows.length,1);
const changed=structuredClone(post);changed.records[0].forecast.home++;
assert.equal(prepare(pre,changed,feed,proof,now).held[0].reason,'PREGAME_FORECAST_NOT_IDENTICAL');
assert.equal(prepare(pre,post,feed,{...proof,workflow_completed_at:tip},now).rows.length,0);
assert.equal(prepare(pre,post,{...feed,games:[]},proof,now).held[0].reason,'FINAL_BOX_SCORE_MISMATCH');
assert.throws(()=>prepare(pre,{...post,records:[graded,graded]},feed,proof,now),/Duplicate/);
(async()=>{
 const status={type:{name:'STATUS_FINAL',completed:true}},event={id:'1',date:tip,season:{type:2},status,competitions:[{id:'1',date:tip,status,competitors:[{homeAway:'home',team:{displayName:'Home'},score:'112'},{homeAway:'away',team:{displayName:'Away'},score:'104'}]}]};
 const report=await verifyHistory(pre,post,feed,proof,{clock:()=>now,scoreboardLoad:async()=>({body:JSON.stringify({events:[event]}),retrieved_at:new Date(now).toISOString()})});
 assert.equal(report.coverage.verified,1);assert.equal(report.rows[0].historical_score_only.distribution_evidence,false);
 assert.equal(report.rows[0].grade.graded_at,new Date(now).toISOString());assert.equal(report.promotion,false);
 const {merge}=require('./game_nba_learning_observations');
 const artifact={id:123,name:'nba-v2-historical-score-observations',digest:'sha256:'+'a'.repeat(64),expired:false,created_at:new Date(now+1000).toISOString(),workflow_run:{id:124,head_branch:'prop-shop-v2',repository_id:1430189698,head_repository_id:1430189698}};
 const bundle={artifact,report,publication:proof},archive=merge([],proof.workflow_completed_at,[],now+2000,bundle);
 assert.equal(archive.rows.length,1);assert.equal(archive.historical.added,1);
 const dedup=merge([report.rows[0]],new Date(now).toISOString(),[],now+2000,bundle);
 assert.equal(dedup.rows.length,1);assert.equal(dedup.historical.overlap,1);
 assert.throws(()=>merge([],proof.workflow_completed_at,[],now,bundle),/historical artifact provenance/);
 assert.throws(()=>merge([],proof.workflow_completed_at,[],now+2000,{...bundle,report:{...report,rows:[]}}),/Digest mismatch/);
 event.competitions[0].competitors[0].score='113';
 const held=await verifyHistory(pre,post,feed,proof,{clock:()=>now,scoreboardLoad:async()=>({body:JSON.stringify({events:[event]}),retrieved_at:new Date(now).toISOString()})});
 assert.equal(held.coverage.verified,0);assert.equal(held.coverage.held,1);
 console.log('NBA HISTORICAL SCORE IMPORT: unchanged forecasts, server chronology, exact finals, no retroactive verification or distribution claim PASS');
})().catch(e=>{console.error(e);process.exitCode=1;});
