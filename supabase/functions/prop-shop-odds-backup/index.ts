import {MARKETS,GAME,normalize,stamp,iso,reserve,backupDue,chunks,groups} from "./core.mjs";
const URL_BASE="https://sztsnosjypcokgwpquxx.supabase.co";
const service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});
async function db(path,data,upsert=false,timeout=12000) {
  const headers={apikey:service,Authorization:"Bearer "+service,Accept:"application/json"};
  if (data!==undefined) headers["Content-Type"]="application/json";
  if (upsert) headers.Prefer="resolution=merge-duplicates,return=minimal";
  const res=await fetch(URL_BASE+"/rest/v1/"+path,{method:data===undefined?"GET":"POST",headers,body:data===undefined?undefined:JSON.stringify(data),signal:AbortSignal.timeout(timeout),redirect:"error"});
  if(!res.ok) {await res.body?.cancel();throw Error("storage_unavailable");}
  const t=await res.text();return t?JSON.parse(t):null;
}
async function boundedJSON(response) {
  const reader=response.body.getReader();const parts=[];let total=0;
  try {
    for (;;) {const {value,done}=await reader.read();if(done)break;total+=value.length;
      if(total>35000000) throw Error("unavailable");
      parts.push(value);
    }
  } finally {await reader.cancel().catch(()=>{});}
  const all=new Uint8Array(total);let offset=0;
  for(const part of parts){all.set(part,offset);offset+=part.length;}
  return JSON.parse(new TextDecoder().decode(all));
}
async function record(sport,status,delay,backup=false) {
  const now=Date.now();
  await db((backup?"prop_shop_odds_backup_state":"prop_shop_odds_refresh_state")+"?on_conflict=sport",{sport,attempted_at:iso(now),next_due_at:iso(now+delay),status},true);
}
async function pull(sport,key) {
  const query=new URLSearchParams({bookmakers:"hardrock",markets:[...GAME,...Object.keys(MARKETS[sport])].join(","),max_age:"900"});
  const res=await fetch("https://api.prop-line.com/v1/sports/"+sport+"/odds?"+query,{headers:{"X-API-Key":key,Accept:"application/json"},signal:AbortSignal.timeout(40000),redirect:"error"});
  if(!res.ok){await res.body?.cancel();throw Error(res.status===429?"rate_limited":"unavailable");}
  const quota={};
  for(const name of ["limit","used","remaining","reset"]){const value=res.headers.get("X-Daily-"+name);if(value&&/^\d+$/.test(value))quota[name]=Number(value);}
  const data=await boundedJSON(res), now=Date.now();
  const rows=normalize(sport,data,now);
  if(!rows.length)throw Error("unavailable");
  return {fetched:iso(now),quota,rows};
}
Deno.serve(async req=>{
  if(req.method!=="POST")return json({status:"method_not_allowed"},405);
  const token=req.headers.get("X-Prop-Shop-Refresh")||"";
  if (!service || !/^[0-9]{10}\.[0-9a-f]{64}$/.test(token))return json({status:"unauthorized"},401);
  let owner=null;
  try {
    const key=await db("rpc/prop_shop_backup_credential",{p_token:token});
    if(typeof key!=="string" || !key)return json({status:"unauthorized"},401);
    owner=crypto.randomUUID();
    const claimed=await db("rpc/prop_shop_claim_odds_writer",{p_owner:owner,p_seconds:300});
    if(claimed!==true){owner=null;return json({status:"writer_busy"});}
    const [boards,states,backups]=await Promise.all([db("prop_shop_odds_board_manifest?select=sport,fetched_at,quota,event_starts"),db("prop_shop_odds_refresh_state?select=sport,next_due_at,status"),db("prop_shop_odds_backup_state?select=sport,next_due_at,status")]);
    if(!Array.isArray(boards)||!Array.isArray(states)||!Array.isArray(backups))throw Error("metadata_unavailable");
    const now=Date.now();
    if(states.some(s=>s.status==="rate_limited"&&(stamp(s.next_due_at)??0)>now))return json({status:"provider_cooldown"});
    const newest=[...boards].sort((a,b)=>(stamp(b.fetched_at)??0)-(stamp(a.fetched_at)??0))[0];
    const quota=newest?.quota||{};
    if(reserve(quota,now))return json({status:"reserve"});
    const board=s=>boards.find(b=>b.sport===s), state=s=>states.find(b=>b.sport===s);
    const sport=Object.keys(MARKETS).filter(s=>backupDue(board(s),state(s),now)&&backupDue(board(s),backups.find(b=>b.sport===s),now)).sort((a,b)=>(stamp(board(a)?.fetched_at)??0)-(stamp(board(b)?.fetched_at)??0))[0];
    if(!sport)return json({status:"not_due"});
    let batch;
    try {batch=await pull(sport,key);}
    catch(e){const limited=e.message==="rate_limited";await record(sport,limited?"rate_limited":"unavailable",limited?3600000:1800000,!limited);return json({sport,status:limited?"rate_limited":"unavailable"},503);}
    // Renew immediately before staging; never switch the manifest before every chunk is present.
    if(await db("rpc/prop_shop_claim_odds_writer",{p_owner:owner,p_seconds:300})!==true)throw Error("lease_lost");
    try {
      const staged=chunks(sport,batch.fetched,batch.rows);
      const deadline=Date.now()+80000;
      for(const group of groups(staged)){
        if(Date.now()>deadline)throw Error("storage_unavailable");
        await db("prop_shop_odds_board_chunks?on_conflict=sport,fetched_at,provider_event_id,chunk_index",group,true);
      }
      const starts=[...new Set(batch.rows.map(r=>r.commence_time))].sort();
      const count=await db("rpc/prop_shop_finalize_board",{p_sport:sport,p_fetched_at:batch.fetched,p_quota:batch.quota,p_expected_chunks:staged.length,p_expected_quotes:batch.rows.length,p_event_starts:starts});
      if(count!==batch.rows.length)throw Error("storage_unavailable");
      await record(sport,"ok",300000);
      await record(sport,"ok",300000,true);
      return json({sport,status:"ok",quotes:count});
    } catch {await record(sport,"storage_unavailable",1800000,true);return json({sport,status:"storage_unavailable"},503);}
  } catch {return json({status:"worker_unavailable"},503);}
  finally {if(owner) await db("rpc/prop_shop_release_odds_writer",{p_owner:owner}).catch(()=>{});}
});
