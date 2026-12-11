'use strict';
// Trusted Node runner only. Never expose its service credential to the browser.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const {verify}=require('./game_simulator_capture_replay');
const {execFileSync,spawnSync}=require('node:child_process'),os=require('node:os');
const engineFiles=['game_odds_engine.js','nba_possession_engine.js','nba_game_context.js','nba_spread_strength.js','nba_game_candidate.js','nfl_matchup_scenario.js'];
function engineVersion(root=__dirname){
 const hash=createHash('sha256');
 for(const file of engineFiles)hash.update(file+'\n').update(fs.readFileSync(path.join(root,file))).update('\n');
 return hash.digest('hex');
}
// Search only the trusted main first-parent history, never a client-supplied ref.
function historicalReplayResolver(root=__dirname){
 const cache=new Map(), dirs=[];
 let revisions;
 function git(args){return execFileSync('git',args,{cwd:root,maxBuffer:8*1024*1024,timeout:60000});}
 function resolve(version){
  if(!/^[a-f0-9]{64}$/.test(version||''))return null;
  if(cache.has(version))return cache.get(version);
  revisions??=git(['log','--first-parent','--max-count=100','--format=%H','HEAD','--',...engineFiles]).toString('utf8').trim().split(/\s+/).filter(x=>/^[a-f0-9]{40}$/.test(x));
  for(const revision of revisions){
   let sources;
   try{sources=engineFiles.map(file=>git(['show',revision+':'+file]));}catch(e){if(e.status===128)continue;throw e;}
   const hash=createHash('sha256');
   for(let i=0;i<engineFiles.length;i++)hash.update(engineFiles[i]+'\n').update(sources[i]).update('\n');
   if(hash.digest('hex')!==version)continue;
   const dir=fs.mkdtempSync(path.join(os.tmpdir(),'capture-replay-'));dirs.push(dir);
   for(let i=0;i<engineFiles.length;i++)fs.writeFileSync(path.join(dir,engineFiles[i]),sources[i]);
   if(engineVersion(dir)!==version)throw Error('Archived engine fingerprint mismatch');
   const worker=path.join(dir,'game_simulator_capture_replay.js');
   fs.copyFileSync(path.join(__dirname,'game_simulator_capture_replay.js'),worker);
   const replay=ticket=>{
    const child=spawnSync(process.execPath,[worker,'--worker'],{input:JSON.stringify(ticket),encoding:'utf8',timeout:120000,maxBuffer:4*1024*1024,env:{}});
    if(child.error||child.status!==0)throw Error('Isolated full-scale replay failed');
    return JSON.parse(child.stdout);
   };
   cache.set(version,replay);return replay;
  }
  cache.set(version,null);return null;
 }
 return {resolve,cleanup:()=>{for(const dir of dirs)fs.rmSync(dir,{recursive:true,force:true});}};
}
async function run({url,key,version=engineVersion(),fetchImpl=globalThis.fetch,verifyImpl=verify,resolveHistorical=null,limit=10}){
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
 // Retrieve older submissions only when a matching archived engine can be verified.
 const older=await request('game_simulator_submissions',{
  select:'*,game_simulator_tickets!inner(*),game_simulator_replay_receipts(ticket_id)',
  'game_simulator_replay_receipts':'is.null',
  'game_simulator_tickets.engine_version':'neq.'+version,
  order:'received_at.asc,ticket_id.asc',limit:String(limit)
 });
 if(!Array.isArray(older)||older.length>limit)throw Error('Invalid older-version replay response');
 const report={pending:pending.length,verified:0,rejected:0,held:[],olderVersionPendingAtLeast:older.length,historicalVerified:0};
 const queue=[];
 for(const row of older){
  const oldVersion=row.game_simulator_tickets?.engine_version;
  let replay=null;
  try{replay=resolveHistorical?.(oldVersion);}catch(e){report.held.push({ticket:row.ticket_id,reason:'Archived engine lookup failed',engineVersion:oldVersion});continue;}
  if(typeof replay!=='function'){report.held.push({ticket:row.ticket_id,reason:'Original engine revision required',engineVersion:oldVersion});continue;}
  queue.push({row,replay,expectedVersion:oldVersion});
 }
 for(const row of pending)queue.push({row,expectedVersion:version});
 for(const {row,replay,expectedVersion} of queue){
  const t=row.game_simulator_tickets;
  if(!t||t.id!==row.ticket_id||t.engine_version!==expectedVersion){report.held.push({ticket:row.ticket_id,reason:'Missing matching trusted ticket'});continue;}
  try{
   const verdict=verifyImpl({issued:{id:t.id,engineVersion:t.engine_version,seed:t.seed,model:t.model,modelHash:t.model_hash,issuedAt:t.issued_at,startsAt:t.starts_at},submission:{ticketId:row.ticket_id,receivedAt:row.received_at,forecast:row.forecast},engineVersion:expectedVersion,...(replay?{replay}:{})});
   if(verdict?.verified!==true||verdict.ticketId!==t.id)throw Error('Missing verification receipt');
  }catch(e){
   // Infrastructure errors must remain retryable rather than become permanent rejections.
   if(!['Replay mismatch','Trusted snapshot hash mismatch','Not a pregame submission'].includes(e.message)){report.held.push({ticket:t.id,reason:e.message});continue;}
   await request('game_simulator_replay_receipts',{on_conflict:'ticket_id'},{method:'POST',headers:{Prefer:'resolution=ignore-duplicates,return=representation'},body:JSON.stringify({ticket_id:t.id,status:'REJECTED',reason:e.message})});
   report.rejected++;continue;
  }
  const id=await request('rpc/promote_verified_game_simulator_capture',{}, {method:'POST',body:JSON.stringify({p_ticket_id:t.id})});
  if(typeof id!=='string'||!id)throw Error('Missing verified forecast ID');
  report.verified++;if(replay)report.historicalVerified++;
 }
 return report;
}
if(require.main===module){
 const archive=historicalReplayResolver();
 run({url:process.env.SUPABASE_URL,key:process.env.SUPABASE_SERVICE_ROLE_KEY,resolveHistorical:archive.resolve}).then(r=>{console.log(JSON.stringify(r));if(r.held.length)process.exitCode=1;}).catch(e=>{console.error(e.message);process.exitCode=1;}).finally(archive.cleanup);
}
module.exports={engineFiles,engineVersion,historicalReplayResolver,run};
