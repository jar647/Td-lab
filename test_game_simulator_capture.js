'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createCaptureService}=require('./game_simulator_capture_service');
const {createStore}=require('./game_simulator_capture_store');
const future=new Date(Date.now()+3600000).toISOString();
const result={runCount:100000,detailedGameCount:100000,audit:{passed:true},simulated:{home:110,away:105,homeWin:.6,awayWin:.4,tie:0}};
function fixture(){
 let calls=0,saves=0;
 const service=createCaptureService({loadFeeds:async()=>({games:{games:[{id:'1',status:'STATUS_SCHEDULED',date:future}]},injuries:{status:'ok',generated_at:new Date().toISOString()}}),version:async()=> 'test',api:{nbaGame:()=>({home:'A',away:'B'}),simulate:(m,market,n,seed)=>{assert.equal(n,100000);assert.deepEqual(market,{});calls++;return result;}},seed:()=>calls+1,store:{save:async x=>{saves++;assert.equal(x.result,result);return {id:String(saves)};}}});
 return {service,counts:()=>[calls,saves]};
}
test('each press runs and saves a fresh forecast',async()=>{const f=fixture();const a=await f.service({sport:'NBA',gameId:'1'}),b=await f.service({sport:'NBA',gameId:'1'});assert.notEqual(a.seed,b.seed);assert.notEqual(a.captureId,b.captureId);assert.deepEqual(f.counts(),[2,2]);});
test('client cannot submit a forecast or model',async()=>{const f=fixture();await assert.rejects(f.service({sport:'NBA',gameId:'1',forecast:{}}));assert.deepEqual(f.counts(),[0,0]);});
test('unknown matchup rejected',async()=>{const f=fixture();await assert.rejects(f.service({sport:'NBA',gameId:'2'}));assert.deepEqual(f.counts(),[0,0]);});
test('store rejects incomplete simulation and postgame capture',async()=>{const store=createStore({url:'https://example.com',key:'test',fetchImpl:async()=>{throw Error('unexpected write');}});const input={sport:'NBA',gameId:'1',startsAt:future,modelVersion:'test',model:{},result};await assert.rejects(store.save({...input,result:{...result,runCount:99999}}),/integrity/);await assert.rejects(store.save({...input,startsAt:'2000-01-01'}),/pregame/);});
test('store persists displayed means and requires receipt',async()=>{const store=createStore({url:'https://example.com',key:'test',fetchImpl:async(url,opts)=>{const row=JSON.parse(opts.body);assert.equal(row.forecast.margin,5);assert.equal(row.forecast.total,215);assert.equal(row.draws,100000);return {ok:true,json:async()=>[{id:'saved'}]};}});assert.equal((await store.save({sport:'NBA',gameId:'1',startsAt:future,modelVersion:'test',model:{},result})).id,'saved');});

test('NFL uses trusted slate and saves full new simulation',async()=>{
 const model={home:'A',away:'B'},game={game_id:'n1',kickoff_at:future};
 let saved=0;
 const service=createCaptureService({loadFeeds:async sport=>{assert.equal(sport,'NFL');return {slate:{games:[game],season:2026,week:14},history:[],lineupHistory:[]};},version:async()=> 'nfl-test',api:{nflGame:(g)=>{assert.equal(g,game);return model;},simulate:(m,market,n)=>{assert.equal(m,model);assert.deepEqual(market,{});assert.equal(n,100000);return result;}},store:{save:async x=>{assert.equal(x.sport,'NFL');assert.equal(x.result,result);saved++;return {id:'nfl-save'};}}});
 assert.equal((await service({sport:'NFL',gameId:'n1'})).captureId,'nfl-save');assert.equal(saved,1);
});
test('storage failure cannot produce a successful receipt',async()=>{
 const store=createStore({url:'https://example.com',key:'test',fetchImpl:async()=>({ok:false,status:503})});
 await assert.rejects(store.save({sport:'NBA',gameId:'1',startsAt:future,modelVersion:'test',model:{},result}),/503/);
});

const {gradeCapture,reportCaptures}=require('./game_simulator_capture_grading');
const past=new Date(Date.now()-7200000).toISOString(),start=new Date(Date.now()-3600000).toISOString();
const captured={id:'nfl-1',sport:'NFL',game_id:'g1',tipoff:start,captured_at:past,draws:100000,source:'interactive',model_version:'test',input_snapshot:{home:'A',away:'B'},forecast:{home:25,away:20,margin:5,total:45,probabilities:{home:.6,away:.39,tie:.01}}};
const finals={games:{g1:{home:24,away:21,home_team:'A',away_team:'B'}}};
test('grade trusted NFL final against immutable displayed forecast',()=>{
 const graded=gradeCapture(captured,{nflFinals:finals});
 assert.equal(graded.actual_home,24);assert.equal(graded.actual_away,21);
 assert.equal(graded.metrics.errors.margin,2);assert.equal(graded.metrics.errors.total,0);
 assert.equal(gradeCapture(captured,{nflFinals:{games:{}}}),null);
 assert.equal(gradeCapture({...captured,captured_at:start},{nflFinals:finals}),null);
 assert.equal(gradeCapture({...captured,input_snapshot:{home:'X',away:'B'}},{nflFinals:finals}),null);
});
test('repeated captures count once for learning per game and version',()=>{
 const later={...captured,id:'nfl-2',captured_at:new Date(Date.parse(past)+1000).toISOString()};
 const rows=reportCaptures([captured,later],[gradeCapture(captured,{nflFinals:finals}),gradeCapture(later,{nflFinals:finals})]);
 assert.equal(rows[0].frozen,2);assert.equal(rows[0].unique_games,1);assert.equal(rows[0].graded,1);
});

test('grading job stores final once and reports one graded game',async()=>{
 const {run}=require('./game_simulator_capture_grade_job');
 const saved=[];
 const fetchImpl=async(u,o)=>{
  if(u.pathname.endsWith('/game_simulator_forecasts'))return {ok:true,json:async()=>[captured]};
  if(u.pathname.endsWith('/game_simulator_shadow_candidates'))return {ok:true,json:async()=>[]};
  if(o.method==='POST'){saved.push(JSON.parse(o.body));return {ok:true,json:async()=>[saved.at(-1)]};}
  return {ok:true,json:async()=>saved.slice()};
 };
 const args={url:'https://example.com',key:'test',feeds:{nflFinals:finals},fetchImpl};
 const first=await run(args),second=await run(args);
 assert.equal(first.inserted,1);assert.equal(first.graded,1);
 assert.equal(second.inserted,0);assert.equal(second.groups[0].graded,1);assert.equal(saved.length,1);
});

const replayAPI=require('./game_simulator_capture_replay');
test('replay accepts exact forecast from a trusted pregame snapshot',()=>{
 const model={home:'A',away:'B'},issued={id:'ticket-1',engineVersion:'v1',model,modelHash:replayAPI.fingerprint(model),seed:123,issuedAt:past,startsAt:start};
 const submission={ticketId:issued.id,receivedAt:new Date(Date.parse(past)+1000).toISOString(),forecast:replayAPI.forecast(result)};
 const args={issued,submission,engineVersion:'v1',replay:t=>{assert.equal(t.seed,123);return result;}};
 assert.equal(replayAPI.verify(args).verified,true);
 assert.throws(()=>replayAPI.verify({...args,submission:{...submission,forecast:{...submission.forecast,home:999}}}),/mismatch/);
 assert.throws(()=>replayAPI.verify({...args,submission:{...submission,receivedAt:start}}),/pregame/);
 assert.throws(()=>replayAPI.verify({...args,issued:{...issued,model:{home:'X',away:'B'}}}),/snapshot/);
 assert.throws(()=>replayAPI.verify({...args,engineVersion:'v2'}),/version/);
});

const {createGateway}=require('./game_simulator_capture_gateway');
test('gateway issues trusted seed and inputs and stores only pregame forecast',async()=>{
 const id='12345678-1234-4234-8234-123456789abc',stamp=new Date().toISOString();
 let ticket=null,submission=null;
 const gateway=createGateway({authorize:async c=>c==='allowed',engineVersion:'v1',loadFeeds:async()=>({games:{games:[{id:'1',status:'STATUS_SCHEDULED',date:future}]},injuries:{status:'ok',generated_at:stamp}}),seed:()=>123,api:{nbaGame:()=>({home:'A',away:'B'})},store:{issue:async row=>(ticket={...row,id,issued_at:stamp}),ticket:async()=>ticket,submit:async row=>(submission={...row,received_at:stamp})}});
 await assert.rejects(gateway({action:'issue',sport:'NBA',gameId:'1'},'bad'),/Unauthorized/);
 await assert.rejects(gateway({action:'issue',sport:'NBA',gameId:'1',seed:99},'allowed'),/Invalid/);
 const t=await gateway({action:'issue',sport:'NBA',gameId:'1'},'allowed');assert.equal(t.seed,123);
 const interval={p10:1,p25:2,median:3,p75:4,p90:5};
 const f={home:110,away:105,margin:5,total:215,probabilities:{home:.6,away:.4,tie:0},margin_interval:interval,total_interval:interval};
 await assert.rejects(gateway({action:'submit',ticketId:id,forecast:f,received_at:past},'allowed'),/Invalid/);
 const saved=await gateway({action:'submit',ticketId:id,forecast:f},'allowed');assert.equal(saved.status,'PENDING_VERIFICATION');assert.equal(submission.ticket_id,id);assert.equal(submission.forecast.total,215);
 await assert.rejects(gateway({action:'submit',ticketId:id,forecast:{...f,total:999}},'allowed'),/scores/);
});

const {createClient}=require('./game_simulator_capture_client');
test('browser capture runs fresh 100k and returns only after exact persistence receipt',async()=>{
 const requests=[],seeds=[],interval={p10:1,p25:2,median:3,p75:4,p90:5};
 const actual={...result,simulated:{...result.simulated,margin:interval,total:interval}};
 let issued=0,fail=false;
 class WorkerMock{
  postMessage(data){assert.equal(data.count,100000);seeds.push(data.seed);queueMicrotask(()=>this.onmessage({data:{requestId:1,result:actual}}));}
  terminate(){}
 }
 const client=createClient({endpoint:'https://example.com/functions/v1/capture',credential:async()=>({accessToken:'test',publishableKey:'public'}),WorkerImpl:WorkerMock,fetchImpl:async(url,opts)=>{
  const body=JSON.parse(opts.body);requests.push(body);
  if(body.action==='issue'){issued++;return {ok:true,json:async()=>({ticketId:'ticket-'+issued,model:{sport:'NBA'},engineVersion:'v1',seed:100+issued,startsAt:future})};}
  assert.equal(body.forecast.total,215);assert.equal(body.ticketId,'ticket-'+issued);
  if(fail)return {ok:false,status:503};
  return {ok:true,json:async()=>({ticketId:body.ticketId,status:'PENDING_VERIFICATION',receivedAt:new Date().toISOString()})};
 }});
 const a=await client.run({sport:'NBA',gameId:'1'});const b=await client.run({sport:'NBA',gameId:'1'});
 assert.equal(a.result,actual);assert.notEqual(a.receipt.ticketId,b.receipt.ticketId);assert.deepEqual(seeds,[101,102]);
 fail=true;await assert.rejects(client.run({sport:'NBA',gameId:'1'}),/503/);
 assert.deepEqual(requests.map(r=>r.action),['issue','submit','issue','submit','issue','submit']);
 assert.deepEqual(Object.keys(requests[0]).sort(),['action','deferredPilot','gameId','sport']);
});

test('edge bundle uses exact same engine source version as replay runner',async()=>{
 const fs=require('node:fs'),path=require('node:path');
 const {buildBundle}=require('./scripts/build_game_capture_edge');
 const {engineVersion,engineFiles}=require('./game_simulator_capture_replay_job');
 const names=[...engineFiles,'game_simulator_learning.js','game_simulator_capture_replay.js','game_simulator_capture_gateway.js','game_simulator_capture_gateway_store.js'];
 const bundle=buildBundle(Object.fromEntries(names.map(f=>[f,fs.readFileSync(path.join(__dirname,f),'utf8')])));
 const mod=await import('data:text/javascript;base64,'+Buffer.from(bundle).toString('base64'));
 assert.equal(mod.engineVersion,engineVersion());
 assert.equal(typeof mod.createGateway,'function');
 assert.equal(typeof mod.createGatewayStore,'function');
});

const {createAuth}=require('./game_simulator_capture_auth');
test('authorized user signs in once and refreshes automatically',async()=>{
 const data=new Map(),storage={getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k)};
 let now=Date.now(),authorized=true;
 const grants=[];
 const auth=createAuth({base:'https://example.com',key:'sb_publishable_test',storage,clock:()=>now,fetchImpl:async(url,opts)=>{
  if(url.pathname.endsWith('/logout'))return {ok:true};
  const grant=url.searchParams.get('grant_type');grants.push(grant);
  const body=JSON.parse(opts.body);
  if(grant==='refresh_token')assert.equal(body.refresh_token,'refresh1');
  return {ok:true,json:async()=>({access_token:'token'+grants.length,refresh_token:'refresh'+grants.length,expires_in:3600,user:{app_metadata:{prop_shop_capture:authorized}}})};
 }});
 await assert.rejects(auth.credential(),/Sign in/);
 await auth.signIn('test@example.com','never-store-this');
 assert.equal((await auth.credential()).accessToken,'token1');
 assert.ok(![...data.values()].join('').includes('never-store-this'));
 now+=3550000;
 assert.equal((await auth.credential()).accessToken,'token2');
 assert.deepEqual(grants,['password','refresh_token']);
 await auth.signOut();assert.equal(auth.signedIn(),false);
 authorized=false;await assert.rejects(auth.signIn('test@example.com','x'),/not authorized/);
});

test('replay queue promotes verified records, rejects tampering and reports old engine tickets',async()=>{
 const {run}=require('./game_simulator_capture_replay_job');
 const good={ticket_id:'good',received_at:past,forecast:{home:110},game_simulator_tickets:{id:'good',engine_version:'v1'}};
 const bad={...good,ticket_id:'bad',game_simulator_tickets:{id:'bad',engine_version:'v1'}};
 const retry={...good,ticket_id:'retry',game_simulator_tickets:{id:'retry',engine_version:'v1'}};
 const writes=[];
 const report=await run({url:'https://example.com',key:'test',version:'v1',verifyImpl:({issued})=>{
  if(issued.id==='bad')throw Error('Replay mismatch');
  if(issued.id==='retry')throw Error('Isolated full-scale replay failed');
  return {verified:true,ticketId:issued.id};
 },fetchImpl:async(url,opts)=>{
  if(opts.method==='POST'){
   const body=JSON.parse(opts.body);writes.push([url.pathname,body]);
   return {ok:true,json:async()=>url.pathname.includes('/rpc/')?'verified-id':[]};
  }
  const filter=url.searchParams.get('game_simulator_tickets.engine_version');
  if(filter==='eq.v1')return {ok:true,json:async()=>[good,bad,retry]};
  if(filter==='neq.v1')return {ok:true,json:async()=>[{ticket_id:'old',game_simulator_tickets:{engine_version:'v0'}}]};
  throw Error('Unexpected storage request');
 }});
 assert.equal(report.verified,1);assert.equal(report.rejected,1);
 assert.equal(report.olderVersionPendingAtLeast,1);
 assert.deepEqual(report.held.map(x=>x.ticket),['old','retry']);
 assert.equal(writes.length,2);
 assert.equal(writes[0][1].p_ticket_id,'good');
 assert.equal(writes[1][1].ticket_id,'bad');
 assert.equal(writes[1][1].status,'REJECTED');
});

test('interactive learning separates fallback from full model and retains frozen pace',()=>{
 const {diagnosticForecast,modelGroup}=require('./game_simulator_capture_grading');
 const nbaRow={...captured,sport:'NBA',input_snapshot:{home:'A',away:'B',possessionModel:{pace:98.5,version:'pos-v1',strengthAnchor:{version:'strength-v1'}}}};
 const fallback={...nbaRow,input_snapshot:{home:'A',away:'B',rotationFallback:{reason:'missing'}}};
 assert.equal(diagnosticForecast(nbaRow).pace,98.5);
 assert.equal(diagnosticForecast(fallback).pace,undefined);
 assert.notEqual(modelGroup(nbaRow),modelGroup(fallback));
 assert.equal(reportCaptures([nbaRow,fallback],[]).length,2);
 const nflRow={...captured,input_snapshot:{home:'A',away:'B',matchupScenario:{home:{rushYards:{expectedAttempts:25},passYards:{expectedAttempts:35}},away:{rushYards:{expectedAttempts:28},passYards:{expectedAttempts:32}}}}};
 const f=diagnosticForecast(nflRow);
 assert.equal(f.pace,120);assert.equal(f.team_stats.A.plays,60);
 const actual={...finals,team_statistics:{g1:{pace:115,teams:{A:{rush_attempts:22,pass_plays:34,plays:56},B:{rush_attempts:29,pass_plays:30,plays:59}}}}};
 const g=gradeCapture(nflRow,{nflFinals:actual});
 assert.equal(g.metrics.pace_error,5);
 assert.equal(g.metrics.team_errors['A|plays'],4);
 assert.equal(nflRow.forecast.pace,undefined);
});

test('interactive shadow uses thirty distinct known games and only frozen pregame candidates count',()=>{
 const {candidatesToFreeze}=require('./game_simulator_capture_grading');
 const now=Date.now(),iso=t=>new Date(t).toISOString();
 const rows=[],grades=[];
 for(let i=0;i<30;i++){
  const row={...captured,id:'train-'+i,game_id:'train-'+i,captured_at:iso(now-(i+3)*86400000),tipoff:iso(now-(i+3)*86400000+3600000)};
  rows.push(row);grades.push({forecast_id:row.id,metrics:{graded_at:iso(Date.parse(row.tipoff)+3600000),actual:{home:24,away:21},errors:{home:1,away:-1,margin:2,total:0},brier:.1}});
 }
 const next={...captured,id:'next',game_id:'next',captured_at:iso(now-1000),tipoff:iso(now+3600000)};
 const candidates=candidatesToFreeze([...rows,next],grades,[],now);
 assert.equal(candidates.length,1);assert.equal(candidates[0].forecast_id,'next');
 assert.equal(candidates[0].candidate.training_games,30);
 const nextGrade={forecast_id:'next',metrics:{graded_at:iso(now+7200000),actual:{home:24,away:21},errors:{home:1,away:-1,margin:2,total:0},brier:.1}};
 const saved={...candidates[0],frozen_at:iso(now)};
 assert.equal(reportCaptures([...rows,next],[...grades,nextGrade],[saved])[0].shadow.games,1);
 assert.equal(reportCaptures([...rows,next],[...grades,nextGrade],[{...saved,frozen_at:next.tipoff}])[0].shadow.games,0);
 assert.equal(candidatesToFreeze([...rows,next],grades,[],Date.parse(next.tipoff)).length,0);
 assert.equal(candidatesToFreeze([...rows.slice(1),next],grades.slice(1),[],now).length,0);
});

test('archived replay uses exact trusted history and promotes only matching pregame forecasts',async()=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{execFileSync}=require('node:child_process');
 const {engineFiles,engineVersion,historicalReplayResolver,run}=require('./game_simulator_capture_replay_job');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'capture-history-test-'));
 const git=(...args)=>execFileSync('git',args,{cwd:dir,stdio:'pipe'});
 let archive;
 try{
  git('init');git('config','user.name','Replay Test');git('config','user.email','replay@example.com');
  for(const file of engineFiles)fs.writeFileSync(path.join(dir,file),'module.exports={};\n');
  const engine=path.join(dir,engineFiles[0]);
  fs.writeFileSync(engine,'module.exports.simulate=(m,market,n,seed)=>{if(n!==100000||seed!==123)throw Error("wrong replay");return '+JSON.stringify(result)+'};\n');
  git('add','.');git('commit','-m','old engine');
  const oldVersion=engineVersion(dir);
  fs.writeFileSync(engine,'module.exports.simulate=()=>{throw Error("wrong current engine")};\n');
  git('add','.');git('commit','-m','new engine');
  const current=engineVersion(dir);assert.notEqual(oldVersion,current);
  archive=historicalReplayResolver(dir);
  assert.equal(archive.resolve('a'.repeat(64)),null);
  assert.equal(archive.resolve('../invalid'),null);
  assert.equal(typeof archive.resolve(oldVersion),'function');
  const model={home:'A',away:'B'},forecast=replayAPI.forecast(result);
  const good={ticket_id:'old-good',received_at:new Date(Date.parse(past)+1000).toISOString(),forecast,game_simulator_tickets:{id:'old-good',engine_version:oldVersion,seed:123,model,model_hash:replayAPI.fingerprint(model),issued_at:past,starts_at:start}};
  const bad={...good,ticket_id:'old-bad',forecast:{...forecast,home:999},game_simulator_tickets:{...good.game_simulator_tickets,id:'old-bad'}};
  const late={...good,ticket_id:'old-late',received_at:start,game_simulator_tickets:{...good.game_simulator_tickets,id:'old-late'}};
  const unknown={...good,ticket_id:'unknown',game_simulator_tickets:{...good.game_simulator_tickets,id:'unknown',engine_version:'a'.repeat(64)}};
  const writes=[];
  const report=await run({url:'https://example.com',key:'test',version:current,resolveHistorical:archive.resolve,fetchImpl:async(u,o)=>{
   if(o.method==='POST'){writes.push(JSON.parse(o.body));return {ok:true,json:async()=>u.pathname.includes('/rpc/')?'verified-id':[]};}
   const filter=u.searchParams.get('game_simulator_tickets.engine_version');
   return {ok:true,json:async()=>filter==='eq.'+current?[]:[good,bad,late,unknown]};
  }});
  assert.equal(report.verified,1);assert.equal(report.historicalVerified,1);assert.equal(report.rejected,2);
  assert.deepEqual(report.held.map(x=>x.ticket),['unknown']);
  assert.equal(writes[0].p_ticket_id,'old-good');
  assert.equal(writes[1].reason,'Replay mismatch');
  assert.equal(writes[2].reason,'Not a pregame submission');
 }finally{archive?.cleanup();fs.rmSync(dir,{recursive:true,force:true});}
});

test('stalled sign-in aborts, leaves no session, and allows retry',async()=>{
 const values=new Map(),storage={getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};
 const payload={access_token:'token',refresh_token:'refresh',expires_in:3600,user:{app_metadata:{prop_shop_capture:true}}};
 let finished,signal,calls=0;
 const auth=createAuth({base:'https://example.com',key:'sb_publishable_test',storage,timeoutMs:20,fetchImpl:async(_,opts)=>{
  signal=opts.signal;
  if(++calls===1)return {ok:true,json:()=>new Promise(resolve=>{finished=resolve})};
  return {ok:true,json:async()=>payload};
 }});
 await assert.rejects(auth.signIn('test@example.com','fixture'),/took too long/);
 assert.equal(signal.aborted,true);
 finished(payload);
 await Promise.resolve();
 assert.equal(auth.signedIn(),false);
 await auth.signIn('test@example.com','fixture');
 assert.equal((await auth.credential()).accessToken,'token');
});


test('deferred NBA ticket does not draw until trusted worker completion',()=>{
 const engine=require('./game_odds_engine'),nba=require('./nba_possession_engine'),strength=require('./nba_spread_strength');
 const originals={build:nba.build,draws:nba.draws,prepare:strength.prepare,anchor:strength.anchor,anchorPrepared:strength.anchorPrepared};
 const game={id:'deferred',status:'STATUS_SCHEDULED',date:future,home:'A',away:'B'};
 const games=Array.from({length:12},(_,i)=>({id:String(i),status:'STATUS_FINAL',season_type:2,date:new Date(Date.now()-(i+1)*86400000).toISOString(),home:'A',away:'B',players:['A','B'].flatMap(team=>Array.from({length:8},(_,j)=>({team,id:team+j,stats:{PTS:team==='A'?14:13}})))}));
 let calls=0;
 const model={game:{home:'A',away:'B'},version:'test',teams:Object.fromEntries(['A','B'].map(t=>[t,{games:12,players:Array.from({length:6},(_,id)=>({id:t+id}))}])),limits:'test'};
 try{
  nba.build=()=>JSON.parse(JSON.stringify(model));
  nba.draws=()=>{calls++;return {home:[110],away:[105]};};
  strength.prepare=()=>({margin:5});
  const anchor=(_g,_eng,m,p)=>({model:{...m,strengthAnchor:{version:'test'}},pilot:p});
  strength.anchor=(g,_feed,eng,m,p)=>anchor(g,eng,m,p);strength.anchorPrepared=anchor;
  const context={integrateStrength:true,allowScoreFallback:true};
  const deferred=engine.nbaGame(game,{games},{...context,deferPilot:true});
  assert.equal(calls,0);assert.equal(deferred.deferredPilot.version,1);
  assert.throws(()=>engine.simulate(deferred),/pilot must be completed/);
  const finished=engine.completeNBA(deferred);assert.equal(calls,1);
  const direct=engine.nbaGame(game,{games},context);assert.deepEqual(finished,direct);
 }finally{Object.assign(nba,{build:originals.build,draws:originals.draws});Object.assign(strength,{prepare:originals.prepare,anchor:originals.anchor,anchorPrepared:originals.anchorPrepared});}
});
