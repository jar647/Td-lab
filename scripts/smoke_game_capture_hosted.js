'use strict';
// Hosted acceptance test with an ephemeral test account. No passwords or
// service credentials are printed. Only real pregame tickets are issued;
// no test forecasts or grades are added to the learning ledger.
const {randomBytes}=require('node:crypto');
const {fingerprint}=require('../game_simulator_capture_replay');
const {engineVersion}=require('../game_simulator_capture_replay_job');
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
 let id;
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
  }
 }finally{
  if(id)await request(base+'/auth/v1/admin/users/'+id,{method:'DELETE',headers:admin},'Temporary account cleanup');
 }
 console.log('PASS: hosted acceptance (valid submission still requires separate live test)');
}
run().catch(e=>{console.error(e.message);process.exitCode=1;});
