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

test('page scripts together: real auth wiring, all ticket formats, expiry, quota hold and sign-out',async()=>{
 const vm=require('node:vm');
 const html=fs.readFileSync('nba-v2.html','utf8');
 // Load the actual page scripts in declared order, not an injected auth stub.
 const scripts=[...html.matchAll(/<script defer src="\.\/([^"]+)"/g)].map(m=>m[1]);
 assert.deepEqual(scripts,['game_simulator_capture_auth.js','nba-v2.js','nba-v2-private.js']);
 class Element {
  constructor(tag){this.tag=tag;this.children=[];this.events={};this.style={};this.hidden=false;this.disabled=false;this.textContent='';this.value='';this.classList={toggle(){}}}
  append(...nodes){this.children.push(...nodes)}
  appendChild(node){this.append(node);return node}
  prepend(node){this.children.unshift(node)}
  replaceChildren(){this.children=[]}
  addEventListener(name,fn){(this.events[name]??=[]).push(fn)}
  setAttribute(){} removeAttribute(){} blur(){}
  async emit(name,event={}){for(const fn of this.events[name]||[])await fn(event)}
 }
 const els=new Map([...html.matchAll(/id="([^"]+)"/g)].map(m=>[m[1],new Element('html')]));
 const doc=new Element('document');doc.readyState='loading';doc.body=new Element('body');doc.getElementById=id=>els.get(id);doc.createElement=tag=>new Element(tag);
 const store=()=>{const m=new Map();return {getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)}};
 const win=new Element('window');let tick,clock=now,mode='normal',authCalls=0,reads=0,logouts=0,publicReads=0;
 const DateMock=class extends Date {constructor(...args){super(...(args.length?args:[clock]))}static now(){return clock}};
 const bundle=()=>{
  const f=feed(clock);const r=f.candidates[0];f.candidates[1]={...r,market:'totals',selection:'Over',line:220.5};
  f.candidates.push({...r,fixture:'Other @ Team',market:'player_points',selection:'Synthetic Player over',line:15});
  f.tickets=[{...f.tickets[0],joint_status:'JOINT_RESEARCH_VERIFIED',all_win_probability:.6},
   {...f.tickets[0],kind:'MULTI_GAME',legs:[0,2],joint_status:'CROSS_GAME_BOUNDS_ONLY',all_win_probability:null},
   {...f.tickets[0],kind:'MIXED',legs:[0,1,2],joint_status:'CROSS_GAME_BOUNDS_ONLY',all_win_probability:null}];
  return f;
 };
 Object.assign(win,{document:doc,sessionStorage:store(),localStorage:store(),navigator:{},URL,AbortController,Date:DateMock,
  setTimeout,clearTimeout,setInterval:fn=>{tick=fn},Event:class {constructor(type){this.type=type}},
  dispatchEvent(e){void win.emit(e.type,e)},
  fetch:async(url,opt)=>{
   const u=String(url);
   if(u==='./data/nba-v2-coverage.json'){publicReads++;return {ok:true,json:async()=>JSON.parse(fs.readFileSync('data/nba-v2-coverage.json','utf8'))}}
   if(u.includes('/auth/v1/token?grant_type=password')){
    authCalls++;assert.equal(opt.method,'POST');
    return {ok:true,status:200,json:async()=>({access_token:'synthetic-token',refresh_token:'synthetic-refresh',expires_in:3600,user:{is_anonymous:false,app_metadata:{prop_shop_capture:true}}})};
   }
   if(u.includes('/auth/v1/logout?scope=local')){logouts++;return {ok:true,status:204}}
   assert.match(u,/\/rest\/v1\/prop_shop_v2_nba_research_feed\?select=feed&limit=2$/);
   reads++;assert.equal(opt.headers.Authorization,'Bearer synthetic-token');
   return mode==='restricted'?response([],402,'300'):response([{feed:bundle()}]);
  }});
 const ctx=vm.createContext(win);
 for(const script of scripts)vm.runInContext(fs.readFileSync(script,'utf8'),ctx,{filename:script});
 await doc.emit('DOMContentLoaded');await win.emit('DOMContentLoaded');await Promise.resolve();
 const btn=els.get('v2-private-refresh'),content=els.get('v2-private-content'),rows=els.get('v2-private-candidates'),tickets=els.get('v2-private-tickets');
 assert.equal(publicReads,1);assert.equal(reads,0);assert.equal(authCalls,0);
 assert.equal(els.get('v2-markets').children.length,14);assert(btn.disabled);assert(content.hidden);
 const panel=doc.body.children[0],form=panel.children[1],[email,password,,logout]=form.children;
 email.value='fixture@example.test';password.value='not-a-real-password';
 await form.emit('submit',{preventDefault(){}});
 assert.equal(authCalls,1);assert.equal(password.value,'');assert.equal(reads,0);assert.equal(btn.disabled,false);
 await btn.emit('click');assert.equal(reads,1);assert.equal(content.hidden,false);
 assert.equal(rows.children.length,3);assert.equal(tickets.children.length,3);
 assert.deepEqual(tickets.children.map(t=>t.children[0].textContent),['Same-game parlay','Multi-game parlay','Mixed parlay']);
 // Expiry is tested by advancing only the synthetic clock.
 clock+=120000;tick();assert(content.hidden);assert.equal(tickets.children.length,0);assert.equal(reads,1);
 mode='restricted';await btn.emit('click');assert.equal(reads,2);assert(btn.disabled);
 await btn.emit('click');tick();assert.equal(reads,2);
 await logout.emit('click');assert.equal(logouts,1);assert(content.hidden);assert(btn.disabled);
 assert.equal(win.CookGameCaptureConfig.signedIn(),false);
 assert.equal(els.get('v2-private-status').textContent,'Sign in using the private account panel above.');
});
