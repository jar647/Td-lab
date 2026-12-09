'use strict';
// Hosted acceptance test with an ephemeral test account. No passwords or
// service credentials are printed. Only real pregame tickets are issued;
// optional full acceptance records genuine pregame forecasts, never synthetic results.
const {randomBytes}=require('node:crypto');
const {fingerprint}=require('../game_simulator_capture_replay');
const {engineVersion,run:replayPending}=require('../game_simulator_capture_replay_job');
const {forecast}=require('../game_simulator_capture_client');
const engine=require('../game_odds_engine');
const base='https://sztsnosjypcokgwpquxx.supabase.co';
const pages='https://jar647.github.io/Td-lab/data/';
const publicKey='sb_publishable_KyvwkfbfFfN1lzOIl_E5FQ_LB-PfhvR';
const key=process.env.CAPTURE_KEY;
if(!key)throw Error('Encrypted credential missing');
const admin={apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json'};
async function request(url,options={},label='Request'){
 const r=await fetch(url,{...options,signal:AbortSignal.timeout(30000)});
 if(!r.ok)throw Error(label+' HTTP '+r.status);
 return r.status===204?null:r.json();
}
async function run(){
 const email='capture-acceptance-'+randomBytes(12).toString('hex')+'@example.com',password=randomBytes(32).toString('base64url')+'!Aa9';
 let id;const verifiedInputs=[];
 const full=process.env.VERIFY_REAL_SUBMISSION==='true';
 try{
  const created=await request(base+'/auth/v1/admin/users',{method:'POST',headers:admin,body:JSON.stringify({email,password,email_confirm:true,app_metadata:{prop_shop_capture:true}})},'Temporary account creation');
  id=created?.id||created?.user?.id;
  if(!id)throw Error('Temporary account receipt missing');
  const auth=await request(base+'/auth/v1/token?grant_type=password',{method:'POST',headers:{apikey:publicKey,'Content-Type':'application/json'},body:JSON.stringify({email,password})},'Test sign-in');
  if(!auth.access_token||auth.user?.id!==id||auth.user?.app_metadata?.prop_shop_capture!==true)throw Error('Authenticated session not confirmed');
  console.log('PASS: authorized temporary account signs in');
  const headers={apikey:publicKey,Authorization:'Bearer '+auth.access_token,'Content-Type':'application/json'};
  const gateway=body=>request(base+'/functions/v1/game-simulator-capture',{method:'POST',headers,body:JSON.stringify(body)},'Hosted '+body.sport+' '+body.action);
  const [nba,nfl]=await Promise.all([request(pages+'nba_games.json',{},'NBA slate'),request(pages+'game_picks.json',{},'NFL slate')]);
  for(const [sport,games] of [['NBA',nba.games],['NFL',nfl.games]]){
   const game=games.find(g=>(sport==='NFL'||g.status==='STATUS_SCHEDULED')&&Date.parse(sport==='NBA'?g.date:g.kickoff_at)>Date.now()+600000);
   if(!game)throw Error('No upcoming '+sport+' game available for live test');
   const gameId=String(sport==='NBA'?game.id:game.game_id);
   const t=await gateway({action:'issue',sport,gameId});
   if(!t.ticketId||t.engineVersion!==engineVersion()||t.model.sport!==sport||fingerprint(t.model)!==t.modelHash)throw Error('Hosted '+sport+' trusted snapshot mismatch');
   console.log('PASS: '+sport+' hosted trusted ticket '+t.ticketId);
   const result=engine.simulate(t.model,{},100000,t.seed);
   const f=forecast(result);
   if(!Number.isFinite(f.total))throw Error('Invalid hosted model forecast');
   console.log('PASS: '+sport+' 100,000 outcomes from hosted inputs');
   const bad=await fetch(base+'/functions/v1/game-simulator-capture',{method:'POST',headers,body:JSON.stringify({action:'submit',ticketId:t.ticketId,forecast:{...f,total:9999}}),signal:AbortSignal.timeout(30000)});
   if(bad.ok)throw Error('Invalid forecast unexpectedly accepted');
   const submissions=await request(base+'/rest/v1/game_simulator_submissions?ticket_id=eq.'+t.ticketId+'&select=ticket_id',{headers:admin},'Submission absence verification');
   if(submissions.length!==0)throw Error('Test forecast unexpectedly stored');
   console.log('PASS: '+sport+' invalid submission rejected without learning records');
   if(full){
    const payload={action:'submit',ticketId:t.ticketId,forecast:f};
    const saved=await gateway(payload);
    if(saved.ticketId!==t.ticketId||saved.status!=='PENDING_VERIFICATION'||!(Date.parse(saved.receivedAt)<Date.parse(t.startsAt)))throw Error('Missing pregame receipt for '+sport);
    const repeated=await gateway(payload);
    if(repeated.receivedAt!==saved.receivedAt)throw Error('Exact retry changed original capture timestamp');
    const stored=await request(base+'/rest/v1/game_simulator_submissions?ticket_id=eq.'+t.ticketId+'&select=forecast,received_at',{headers:admin},'Stored submission');
    if(stored.length!==1||fingerprint(stored[0].forecast)!==fingerprint(f))throw Error('Stored submission differs from original forecast');
    verifiedInputs.push({sport,gameId,ticketId:t.ticketId,forecast:f});
    console.log('PASS: '+sport+' genuine pregame forecast stored exactly; duplicate retry idempotent');
   }
  }
  if(full){
   const report=await replayPending({url:base,key});
   if(report.verified!==verifiedInputs.length||report.rejected||report.held.length)throw Error('Independent replay failed: verified='+report.verified+' rejected='+report.rejected+' held='+report.held.length);
   for(const a of verifiedInputs){
    const receipt=await request(base+'/rest/v1/game_simulator_replay_receipts?ticket_id=eq.'+a.ticketId+'&select=status,forecast_id',{headers:admin},'Replay receipt');
    if(receipt.length!==1||receipt[0].status!=='VERIFIED'||!receipt[0].forecast_id)throw Error('Verified ledger receipt missing');
    const ledger=await request(base+'/rest/v1/game_simulator_forecasts?id=eq.'+receipt[0].forecast_id+'&select=sport,game_id,draws,forecast,captured_at,tipoff',{headers:admin},'Ledger readback');
    if(ledger.length!==1||ledger[0].sport!==a.sport||ledger[0].game_id!==a.gameId||ledger[0].draws!==100000||fingerprint(ledger[0].forecast)!==fingerprint(a.forecast)||!(Date.parse(ledger[0].captured_at)<Date.parse(ledger[0].tipoff)))throw Error('Immutable ledger verification failed');
    console.log('PASS: '+a.sport+' independently replayed and exact 100,000-run forecast preserved: '+receipt[0].forecast_id);
   }
  }
 }finally{
  if(id)await request(base+'/auth/v1/admin/users/'+id,{method:'DELETE',headers:admin},'Temporary account cleanup');
 }
 console.log(full?'PASS: full hosted acceptance with verified real pregame forecasts':'PASS: hosted acceptance (valid submission still requires separate live test)');
}
run().catch(e=>{console.error(e.message);process.exitCode=1;});
