'use strict';
// Trusted Node runner only. Never expose its service credential to the browser.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const {verify}=require('./game_simulator_capture_replay');
const engineFiles=['game_odds_engine.js','nba_possession_engine.js','nba_game_context.js','nba_spread_strength.js','nba_game_candidate.js','nfl_matchup_scenario.js'];
function engineVersion(root=__dirname){
 const hash=createHash('sha256');
 for(const file of engineFiles)hash.update(file+'\n').update(fs.readFileSync(path.join(root,file))).update('\n');
 return hash.digest('hex');
}
async function run({url,key,version=engineVersion(),fetchImpl=globalThis.fetch,verifyImpl=verify,limit=10}){
 if(!url||!key||!Number.isInteger(limit)||limit<1||limit>50)throw Error('Invalid replay runner configuration');
 const base=new URL(url);
 if(base.protocol!=='https:')throw Error('HTTPS required');
 const headers={apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json'};
 async function request(resource,query={},options={}){
  const u=new URL('/rest/v1/'+resource,base);
  u.search=new URLSearchParams(query).toString();
  const r=await fetchImpl(u,{...options,headers:{...headers,...options.headers}});
  if(!r.ok)throw Error('Replay storage HTTP '+r.status);
  return r.json();
 }
 const pending=await request('game_simulator_submissions',{
  select:'*,game_simulator_tickets!inner(*),game_simulator_replay_receipts(ticket_id)',
  'game_simulator_replay_receipts':'is.null',
  'game_simulator_tickets.engine_version':'eq.'+version,
  order:'received_at.asc,ticket_id.asc',limit:String(limit)
 });
 if(!Array.isArray(pending)||pending.length>limit)throw Error('Invalid pending replay response');
 // Never replay a frozen snapshot using a different engine. Surface older
 // pending tickets for an operator to replay using the original engine revision.
 const older=await request('game_simulator_submissions',{
  select:'ticket_id,game_simulator_tickets!inner(engine_version),game_simulator_replay_receipts(ticket_id)',
  'game_simulator_replay_receipts':'is.null',
  'game_simulator_tickets.engine_version':'neq.'+version,
  order:'received_at.asc,ticket_id.asc',limit:String(limit)
 });
 if(!Array.isArray(older)||older.length>limit)throw Error('Invalid older-version replay response');
 const report={pending:pending.length,verified:0,rejected:0,held:older.map(row=>({ticket:row.ticket_id,reason:'Original engine revision required',engineVersion:row.game_simulator_tickets?.engine_version})),olderVersionPendingAtLeast:older.length};
 for(const row of pending){
  const t=row.game_simulator_tickets;
  if(!t||t.id!==row.ticket_id||t.engine_version!==version){report.held.push({ticket:row.ticket_id,reason:'Missing matching trusted ticket'});continue;}
  try{
   const verdict=verifyImpl({issued:{id:t.id,engineVersion:t.engine_version,seed:t.seed,model:t.model,modelHash:t.model_hash,issuedAt:t.issued_at,startsAt:t.starts_at},submission:{ticketId:row.ticket_id,receivedAt:row.received_at,forecast:row.forecast},engineVersion:version});
   if(verdict?.verified!==true||verdict.ticketId!==t.id)throw Error('Missing verification receipt');
  }catch(e){
   // Infrastructure errors must remain retryable rather than become permanent rejections.
   if(!['Replay mismatch','Trusted snapshot hash mismatch','Not a pregame submission'].includes(e.message)){report.held.push({ticket:t.id,reason:e.message});continue;}
   await request('game_simulator_replay_receipts',{on_conflict:'ticket_id'},{method:'POST',headers:{Prefer:'resolution=ignore-duplicates,return=representation'},body:JSON.stringify({ticket_id:t.id,status:'REJECTED',reason:e.message})});
   report.rejected++;continue;
  }
  const id=await request('rpc/promote_verified_game_simulator_capture',{}, {method:'POST',body:JSON.stringify({p_ticket_id:t.id})});
  if(typeof id!=='string'||!id)throw Error('Missing verified forecast ID');
  report.verified++;
 }
 return report;
}
if(require.main===module)run({url:process.env.SUPABASE_URL,key:process.env.SUPABASE_SERVICE_ROLE_KEY}).then(r=>{console.log(JSON.stringify(r));if(r.held.length)process.exitCode=1;}).catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={engineFiles,engineVersion,run};
