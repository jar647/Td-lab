const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {parseFeed,createReader,mount,selection}=require('../nba-v2-private.js');
const now=Date.parse('2027-01-01T15:00:00Z'),iso=t=>new Date(t).toISOString();
function feed(at=now){
 const r={fixture:'Away @ Home',market:'h2h',selection:'Home',line:null,american_price:120,reference_count:3,market_probability:.6,break_even:100/220,conservative_conditional_ev:.2,expires_at:iso(at+120000),status:'RESEARCH_ONLY'};
 return {schema:'nba-v2-private-research-v1',status:'RESEARCH_ONLY',reason:null,evaluated_at:iso(at-1000),expires_at:r.expires_at,candidates:[r,{...r,market:'player_points',selection:'Alpha Player over',line:15}],tickets:[{kind:'SGP',legs:[0,1],joint_status:'ALIGNED_RESEARCH_VERIFIED',all_win_probability:.25,combined_quote_status:'ACTUAL_TICKET_QUOTE_REQUIRED',status:'RESEARCH_ONLY'}],promotion:false,plays:[]};
}
const response=(rows,status=200,hint=null)=>({ok:status===200,status,headers:{get:()=>hint},text:async()=>JSON.stringify(rows)});
const token={accessToken:'synthetic-token',publishableKey:'sb_publishable_synthetic'};
test('exact price and aligned ticket render as research, not plays',()=>{
 const f=feed();assert.equal(parseFeed(f,now),f);assert.equal(selection(f.candidates[1]),'Alpha Player over 15');
 assert.equal(selection({...f.candidates[0],market:'spreads',line:3.5}),'Home +3.5');
 const t=f.tickets[0];t.joint_status='CROSS_GAME_BOUNDS_ONLY';t.all_win_probability=null;t.kind='MULTI_GAME';f.candidates[1].fixture='Other @ Team';
 assert.equal(parseFeed(f,now),f);
});
test('malformed, stale, ambiguous or promoted reports fail closed',()=>{
 for(const mutate of [
  f=>f.promotion=true,f=>f.plays=['fake'],f=>f.reason='held',f=>f.status='HELD',
  f=>f.evaluated_at=iso(now+1),f=>f.expires_at=iso(now),f=>f.expires_at=iso(now+400000),
  f=>f.candidates[0].expires_at=iso(now-1),f=>f.candidates[0].american_price=99,
  f=>f.candidates[0].break_even=.5,f=>f.candidates[0].line=0,f=>f.candidates[0].market='__proto__',
  f=>f.candidates[0].extra='raw prices',f=>f.candidates[1].line=15.2,
  f=>f.candidates.push({...f.candidates[0]}),f=>f.candidates[0].selection='Home\n',
  f=>f.tickets[0].legs=[0,0],f=>f.tickets[0].legs=[0,9],f=>f.tickets[0].kind='MULTI_GAME',
  f=>f.tickets[0].joint_status='CROSS_GAME_BOUNDS_ONLY',f=>f.tickets[0].all_win_probability=null,
  f=>f.tickets[0].combined_quote_status='PROMOTED',f=>f.tickets.push({...f.tickets[0]})
 ]){const f=feed();mutate(f);assert.equal(parseFeed(f,now),null);}
 assert.equal(parseFeed(feed(),now+120000),null);
});
test('signed-out reader never obtains credentials or sends a request',async()=>{
 const r=createReader({auth:{signedIn:()=>false,credential:()=>assert.fail('credential')},fetchImpl:()=>assert.fail('fetch'),clock:()=>now});
 assert.deepEqual(await r.read(),{status:'SIGNED_OUT'});assert.equal(r.canRead(),false);
});
test('signed-in read is a bounded, credentialed GET only',async()=>{
 let calls=0;const r=createReader({auth:{signedIn:()=>true,credential:async()=>token},clock:()=>now,fetchImpl:async(url,opt)=>{
  calls++;assert.match(url,/^https:\/\/[^/]+\.supabase\.co\/rest\/v1\/prop_shop_v2_nba_research_feed\?select=feed&limit=2$/);
  assert.equal(opt.headers.Authorization,'Bearer synthetic-token');assert.equal(opt.headers.apikey,token.publishableKey);
  assert.equal(opt.method,'GET');assert.equal(opt.cache,'no-store');assert.equal(opt.credentials,'omit');assert.equal(opt.redirect,'error');return response([{feed:feed()}]);}});
 assert.equal((await r.read()).status,'CURRENT');assert.equal(calls,1);
});
test('missing, duplicate, expired, malformed or unauthorized rows never display prices',async()=>{
 for(const x of [response([]),response([{feed:feed()},{feed:feed()}]),response([{feed:feed(now-300000)}]),response([{feed:feed(),owner_id:'leak'}]),response([],401),response([],403),response([],404)]){
  const r=createReader({auth:{signedIn:()=>true,credential:async()=>token},clock:()=>now,fetchImpl:async()=>x});
  const out=await r.read();assert(['NO_CURRENT','UNAVAILABLE'].includes(out.status));assert(!out.feed);
 }
});
test('quota errors suppress repeated requests for at least five minutes',async()=>{
 for(const code of [402,429]){
  let t=now,calls=0;const r=createReader({auth:{signedIn:()=>true,credential:async()=>token},clock:()=>t,fetchImpl:async()=>{calls++;return response([],code,'360')}});
  assert.equal((await r.read()).status,'COOLDOWN');assert(!r.canRead());t+=300000;
  assert.equal((await r.read()).status,'COOLDOWN');assert.equal(calls,1);t+=60000;assert(r.canRead());
 }
});
test('inflight account change drops results even if transport ignores abort',async()=>{
 let finish,started;const ready=new Promise(r=>started=r);
 const r=createReader({auth:{signedIn:()=>true,credential:async()=>token},clock:()=>now,fetchImpl:async()=>{started();return new Promise(res=>finish=res);}});
 const p=r.read();await ready;r.invalidate();finish(response([{feed:feed()}]));assert.equal((await p).status,'INVALIDATED');
});
test('mount never auto-fetches; logout and hidden page remove private nodes',async()=>{
 class Node {constructor(){this.children=[];this.textContent='';this.hidden=false;this.events={};}append(n){this.children.push(n)}replaceChildren(){this.children=[]}addEventListener(n,fn){this.events[n]=fn}}
 const els=new Map(['v2-private-refresh','v2-private-status','v2-private-candidates','v2-private-tickets','v2-private-content','v2-private-time'].map(k=>[k,new Node()]));
 const doc={getElementById:k=>els.get(k),createElement:()=>new Node(),hidden:false,events:{},addEventListener(n,f){this.events[n]=f}};
 let signed=true,calls=0;const win={events:{},addEventListener(n,f){this.events[n]=f},setInterval(fn){this.tick=fn},fetch:async()=>{calls++;return response([{feed:feed(Date.now())}])}};
 const auth={signedIn:()=>signed,credential:async()=>token};mount(doc,win,auth);
 const btn=els.get('v2-private-refresh'),rows=els.get('v2-private-candidates'),content=els.get('v2-private-content');
 assert.equal(calls,0);assert(content.hidden);await btn.events.click();assert.equal(calls,1);assert.equal(rows.children.length,2);assert(!content.hidden);
 signed=false;win.events['prop-shop-auth-change']();assert(content.hidden);assert.equal(rows.children.length,0);assert(btn.disabled);
 signed=true;win.events['prop-shop-auth-change']();await btn.events.click();assert(!content.hidden);
 doc.hidden=true;doc.events.visibilitychange();assert(content.hidden);assert.equal(rows.children.length,0);assert.equal(calls,2);
});
test('V2 private module and auth appear only on V2 page with no embedded reports',()=>{
 const page=fs.readFileSync('nba-v2.html','utf8'),src=fs.readFileSync('nba-v2-private.js','utf8');
 assert.match(page,/game_simulator_capture_auth\.js/);assert.match(page,/nba-v2-private\.js/);
 assert.match(page,/id="v2-private-content" hidden/);assert(!src.includes('innerHTML'));assert(!src.includes('localStorage'));assert(!src.includes('service_role'));
 assert(!page.includes('Alpha Player'));assert(!page.includes('american_price'));
});

test('frozen same-game joint research is accepted only for game markets',()=>{
 const f=feed(),t=f.tickets[0];t.joint_status='JOINT_RESEARCH_VERIFIED';
 assert.equal(parseFeed(f,now),null);
 f.candidates[1]={...f.candidates[0],market:'totals',selection:'Over',line:220.5};
 assert.equal(parseFeed(f,now),f);
 t.joint_status='ALIGNED_RESEARCH_VERIFIED';assert.equal(parseFeed(f,now),null);
 t.joint_status='FROZEN_RECEIPT_UNVERIFIED';assert.equal(parseFeed(f,now),null);
 t.all_win_probability=null;assert.equal(parseFeed(f,now),f);
 t.joint_status='JOINT_DISTRIBUTION_UNAVAILABLE';assert.equal(parseFeed(f,now),f);
});
