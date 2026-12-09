'use strict';
function createGatewayStore({url,key,fetchImpl=globalThis.fetch}){
 if(!url||!key||typeof fetchImpl!=='function')throw Error('Server database configuration required');
 const base=new URL(url);if(base.protocol!=='https:')throw Error('HTTPS required');
 const headers={apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json'};
 async function call(table,query={},options={}){
  const u=new URL('/rest/v1/'+table,base);u.search=new URLSearchParams(query).toString();
  const r=await fetchImpl(u,{...options,headers:{...headers,...options.headers}});
  if(!r.ok)throw Error('Capture storage HTTP '+r.status);
  const rows=await r.json();if(!Array.isArray(rows)||rows.length>1)throw Error('Invalid capture response');
  return rows[0]||null;
 }
 const insert=(table,row)=>call(table,{}, {method:'POST',headers:{Prefer:'return=representation'},body:JSON.stringify(row)});
 return {
  issue:row=>insert('game_simulator_tickets',row),
  ticket:id=>call('game_simulator_tickets',{id:'eq.'+id,select:'id,issued_at,starts_at,engine_version',limit:'1'}),
  submit:async row=>{
   // Ignore exact duplicate retries, never update a previous submitted forecast.
   const saved=await call('game_simulator_submissions',{on_conflict:'ticket_id'},{method:'POST',headers:{Prefer:'resolution=ignore-duplicates,return=representation'},body:JSON.stringify(row)});
   return saved||call('game_simulator_submissions',{ticket_id:'eq.'+row.ticket_id,limit:'1'});
  }
 };
}
module.exports={createGatewayStore};
