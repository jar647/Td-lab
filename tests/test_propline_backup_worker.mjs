import assert from 'node:assert/strict';
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
const root='supabase/functions/prop-shop-odds-backup';
const source=fs.readFileSync(root+'/index.ts','utf8').replace('./core.mjs',pathToFileURL(root+'/core.mjs').href);
let handler;
globalThis.Deno={env:{get:()=> 'fake-service-role'},serve:fn=>{handler=fn;}};
await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
const sport='basketball_nba', now=Date.now();
const old={sport,fetched_at:new Date(now-8*60000).toISOString(),event_starts:[new Date(now+3600000).toISOString()],quota:{limit:5000,remaining:4900,reset:Math.floor(now/1000)+3600}};
let mode, calls, statusUpdates;
const request=()=>new Request('https://example.invalid',{method:'POST',headers:{'X-Prop-Shop-Refresh':'1234567890.'+'a'.repeat(64)}});
globalThis.fetch=async (input,options)=>{
  const u=new URL(input), body=options.body?JSON.parse(options.body):null;
  if(u.hostname==='api.prop-line.com'){
    calls.push('provider');
    if(mode==='provider_failure')return new Response('',{status:500});
    if(mode==='rate_limit')return new Response('',{status:429});
    return Response.json([{id:'event',sport_key:sport,home_team:'Home',away_team:'Away',commence_time:new Date(Date.now()+3600000).toISOString(),bookmakers:[{key:'hardrock',markets:[{key:'player_points',last_update:new Date(Date.now()-1000).toISOString(),line_type:'main',outcomes:[{name:'Over',description:'Player',point:20.5,price:-110}]}]}]}],{headers:{'X-Daily-Limit':'5000','X-Daily-Remaining':'4899','X-Daily-Reset':String(Math.floor(now/1000)+3600)}});
  }
  const route=u.pathname.split('/rest/v1/')[1];
  calls.push(route);
  if(route==='rpc/prop_shop_backup_credential')return Response.json('fake-provider-key');
  if(route==='rpc/prop_shop_claim_odds_writer')return Response.json(mode!=='busy');
  if(route==='rpc/prop_shop_release_odds_writer')return Response.json(true);
  if(route==='prop_shop_odds_board_manifest')return Response.json([{...old,...(mode==='fresh'?{fetched_at:new Date().toISOString()}:{}),...(mode==='reserve'?{quota:{...old.quota,remaining:1000}}:{})},{...old,sport:'football_nfl',fetched_at:new Date().toISOString(),...(mode==='reserve'?{quota:{...old.quota,remaining:1000}}:{})}]);
  if(route==='prop_shop_odds_backup_state'&&options.method==='GET')return Response.json(mode==='backup_backoff'?[{sport,status:'unavailable',next_due_at:new Date(now+1800000).toISOString()}]:[]);
  if(route==='prop_shop_odds_refresh_state'&&options.method==='GET')return Response.json([]);
  if(route==='prop_shop_odds_board_chunks')return mode==='storage_failure'?new Response('',{status:500}):new Response(null,{status:204});
  if(route==='rpc/prop_shop_finalize_board')return Response.json(body.p_expected_quotes);
  if(['prop_shop_odds_backup_state','prop_shop_odds_refresh_state'].includes(route)){statusUpdates.push([route,body.status]);return new Response(null,{status:204});}
  throw Error('unexpected route: '+route);
};
async function test(name,expected,provider,updates){
  mode=name;calls=[];statusUpdates=[];
  const result=await handler(request());
  assert.equal((await result.json()).status,expected,name);
  assert.equal(calls.filter(x=>x==='provider').length,provider,name);
  assert.deepEqual(statusUpdates,updates,name);
}
await test('busy','writer_busy',0,[]);
await test('fresh','not_due',0,[]);
await test('reserve','reserve',0,[]);
await test('backup_backoff','not_due',0,[]);
await test('provider_failure','unavailable',1,[['prop_shop_odds_backup_state','unavailable']]);
await test('storage_failure','storage_unavailable',1,[['prop_shop_odds_backup_state','storage_unavailable']]);
await test('rate_limit','rate_limited',1,[['prop_shop_odds_refresh_state','rate_limited']]);
await test('success','ok',1,[['prop_shop_odds_refresh_state','ok'],['prop_shop_odds_backup_state','ok']]);
console.log('Eight backup worker contract tests passed');

import {streamEvents} from '../supabase/functions/prop-shop-odds-backup/core.mjs';
const fixture=[{id:'é',note:'}{[\\"]',x:[{a:1}]},{id:'2',name:'漢字'}];
const encoded=new TextEncoder().encode(JSON.stringify(fixture));
for(const size of [1,2,7,128]){
  let offset=0;const received=[];
  const body=new ReadableStream({pull(c){if(offset>=encoded.length){c.close();return;}c.enqueue(encoded.slice(offset,offset+size));offset+=size;}});
  await streamEvents(new Response(body),e=>received.push(e));
  assert.deepEqual(received,fixture);
}
for(const bad of ['[{"a":1},]','[{"a":1}', '[{"a":1}]x']) await assert.rejects(streamEvents(new Response(bad),()=>{}));
console.log('Streaming parser tests passed');
