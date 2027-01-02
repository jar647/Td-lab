'use strict';
(function(root){
 const BASE='https://sztsnosjypcokgwpquxx.supabase.co';
 const PATH='/rest/v1/prop_shop_v2_nba_research_feed?select=feed&limit=2';
 const MARKETS=Object.freeze({h2h:'Moneyline',spreads:'Spread',totals:'Game total',player_points:'Points',player_rebounds:'Rebounds',player_assists:'Assists',player_points_rebounds_assists:'PRA',player_points_rebounds:'Points + rebounds',player_points_assists:'Points + assists',player_rebounds_assists:'Rebounds + assists',player_threes:'3-pointers',player_steals:'Steals',player_blocks:'Blocks',player_blocks_steals:'Steals + blocks'});
 const JOINT=Object.freeze({JOINT_RESEARCH_VERIFIED:'Frozen game simulation research',FROZEN_RECEIPT_UNVERIFIED:'Frozen game receipt unavailable',INVALID_TICKET_FIXTURE:'Invalid ticket fixture',JOINT_DISTRIBUTION_UNAVAILABLE:'Joint score distribution unavailable',JOINT_EVIDENCE_INVALID:'Game evidence invalid',ALIGNED_RESEARCH_VERIFIED:'Aligned simulation research',CROSS_GAME_BOUNDS_ONLY:'Cross-game bounds only',GAME_GROUP_EVIDENCE_HELD:'Game group evidence held',ALIGNED_RECEIPT_UNVERIFIED:'Aligned receipt unavailable',PUBLICATION_UNVERIFIED:'Publication unverified',FIXTURE_UNVERIFIED:'Fixture unverified',QUOTE_CHRONOLOGY_UNVERIFIED:'Quote chronology unverified',INVALID_TICKET_MARKET:'Invalid ticket market',PLAYER_IDENTITY_UNVERIFIED:'Player identity unverified',PLAYER_EVIDENCE_HELD:'Player evidence held',PLAYER_EVIDENCE_REQUIRED:'Player evidence required',ALIGNED_EVIDENCE_INVALID:'Aligned evidence invalid'});
 const QUOTE=Object.freeze({ACTUAL_TICKET_QUOTE_REQUIRED:'Actual combined price required',INVALID_OR_AMBIGUOUS_COMBINED_QUOTE:'Combined price unverified',ACTUAL_QUOTE_DIAGNOSTIC_ONLY:'Combined price diagnostic only'});
 const KIND={SGP:'Same-game parlay',MULTI_GAME:'Multi-game parlay',MIXED:'Mixed parlay'};
 const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
 const keys=(x,w)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===w.length&&w.every(k=>own(x,k));
 const time=x=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00:00)$/.test(x)?Date.parse(x):NaN;
 const between=(x,a,b)=>typeof x==='number'&&Number.isFinite(x)&&x>=a&&x<=b;
 const label=(x,n=100)=>typeof x==='string'&&x.length>0&&x.length<=n&&x===x.trim()&&!/[\x00-\x1f\x7f]/.test(x);
 const priceProb=p=>p>0?100/(100+p):-p/(100-p);
 function parseFeed(f,now=Date.now()){
  if(!keys(f,['schema','status','reason','evaluated_at','expires_at','candidates','tickets','promotion','plays'])||f.schema!=='nba-v2-private-research-v1'||f.status!=='RESEARCH_ONLY'||f.reason!==null||f.promotion!==false||!Array.isArray(f.plays)||f.plays.length||!Array.isArray(f.candidates)||f.candidates.length>40||!Array.isArray(f.tickets)||f.tickets.length>20)return null;
  const evaluated=time(f.evaluated_at),expires=time(f.expires_at);
  if(!Number.isFinite(evaluated)||!Number.isFinite(expires)||evaluated>now||now>=expires||expires-evaluated>300000)return null;
  const seen=new Set();
  for(const r of f.candidates){
   if(!keys(r,['fixture','market','selection','line','american_price','reference_count','market_probability','break_even','conservative_conditional_ev','expires_at','status'])||r.status!=='RESEARCH_ONLY'||!label(r.fixture,203)||!label(r.selection,106)||!own(MARKETS,r.market))return null;
   if(r.market==='h2h'?r.line!==null:!between(r.line,r.market==='spreads'?-1000:0,1000)||!Number.isInteger(r.line*2))return null;
   if(!Number.isSafeInteger(r.american_price)||Math.abs(r.american_price)<100||Math.abs(r.american_price)>100000||![3,4].includes(r.reference_count)||!between(r.market_probability,0,1)||!between(r.break_even,0,1)||Math.abs(r.break_even-priceProb(r.american_price))>1e-9||r.market_probability<r.break_even||!between(r.conservative_conditional_ev,0,1000))return null;
   const until=time(r.expires_at);
   if(!Number.isFinite(until)||until<expires||until-evaluated>300000)return null;
   const key=JSON.stringify([r.fixture,r.market,r.selection,r.line]);if(seen.has(key))return null;seen.add(key);
  }
  const tickets=new Set();
  for(const t of f.tickets){
   if(!keys(t,['kind','legs','joint_status','all_win_probability','combined_quote_status','status'])||t.status!=='RESEARCH_ONLY'||!own(KIND,t.kind)||!own(JOINT,t.joint_status)||!own(QUOTE,t.combined_quote_status)||!Array.isArray(t.legs)||t.legs.length<2||t.legs.length>6||new Set(t.legs).size!==t.legs.length||!t.legs.every(i=>Number.isSafeInteger(i)&&i>=0&&i<f.candidates.length))return null;
   if(['ALIGNED_RESEARCH_VERIFIED','JOINT_RESEARCH_VERIFIED'].includes(t.joint_status)){
    const pureGame=t.legs.every(i=>['h2h','spreads','totals'].includes(f.candidates[i].market));
    if(t.kind!=='SGP'||pureGame!==(t.joint_status==='JOINT_RESEARCH_VERIFIED')||!between(t.all_win_probability,0,1))return null;
   }else if(t.all_win_probability!==null)return null;
   const fixtures=new Set(t.legs.map(i=>f.candidates[i].fixture));
   if((t.kind==='SGP'&&(fixtures.size!==1||t.legs.length>3))||(t.kind==='MULTI_GAME'&&fixtures.size!==t.legs.length)||(t.kind==='MIXED'&&(fixtures.size<2||fixtures.size===t.legs.length)))return null;
   const key=JSON.stringify([...t.legs].sort((a,b)=>a-b));if(tickets.has(key))return null;tickets.add(key);
  }
  return f;
 }
 function createReader({auth,fetchImpl=root.fetch,clock=Date.now,timeoutMs=12000}={}){
  let revision=0,inflight=null,cooldown=0;
  const signed=()=>auth?.signedIn?.()===true;
  function invalidate(){revision++;inflight?.abort();inflight=null;}
  async function read(){
   if(!signed())return {status:'SIGNED_OUT'};
   if(clock()<cooldown)return {status:'COOLDOWN'};
   if(inflight)return {status:'BUSY'};
   const gen=revision,controller=new AbortController();inflight=controller;
   const live=()=>revision===gen&&signed()&&!controller.signal.aborted;
   const timer=setTimeout(()=>controller.abort(),timeoutMs);
   try{
    const token=await auth.credential();
    if(!live())return {status:'INVALIDATED'};
    if(typeof token?.accessToken!=='string'||!token.accessToken||typeof token?.publishableKey!=='string'||!token.publishableKey.startsWith('sb_publishable_'))return {status:'UNAVAILABLE'};
    const response=await fetchImpl(BASE+PATH,{method:'GET',headers:{apikey:token.publishableKey,Authorization:'Bearer '+token.accessToken,Accept:'application/json'},cache:'no-store',credentials:'omit',redirect:'error',signal:controller.signal});
    if(!live())return {status:'INVALIDATED'};
    if(response.status===402||response.status===429){
     const hint=String(response.headers?.get?.('Retry-After')||'');
     const retry=/^\d{1,8}$/.test(hint)?clock()+Number(hint)*1000:Date.parse(hint);
     cooldown=Math.max(clock()+300000,Number.isFinite(retry)?retry:0);return {status:'COOLDOWN'};
    }
    if(!response.ok)return {status:'UNAVAILABLE'};
    const body=await response.text();
    if(!live())return {status:'INVALIDATED'};
    if(typeof body!=='string'||body.length>70000)return {status:'UNAVAILABLE'};
    const rows=JSON.parse(body);
    if(!Array.isArray(rows)||rows.length>1)return {status:'UNAVAILABLE'};
    if(!rows.length)return {status:'NO_CURRENT'};
    const f=keys(rows[0],['feed'])&&parseFeed(rows[0].feed,clock());
    return f?{status:'CURRENT',feed:f}:{status:'UNAVAILABLE'};
   }catch(_){return {status:revision===gen?'UNAVAILABLE':'INVALIDATED'};}
   finally{clearTimeout(timer);if(inflight===controller)inflight=null;}
  }
  return {read,invalidate,signed,canRead:()=>signed()&&clock()>=cooldown&&!inflight};
 }
 const percent=x=>(x*100).toFixed(1)+'%';
 const odds=x=>x>0?'+'+x:String(x);
 function selection(r){return r.selection+(r.line===null?'':r.market==='spreads'&&r.line>0?' +'+r.line:' '+r.line);}
 function mount(doc,win,auth=win.CookGameCaptureConfig){
  const el=id=>doc.getElementById(id),btn=el('v2-private-refresh'),status=el('v2-private-status'),rows=el('v2-private-candidates'),tickets=el('v2-private-tickets'),content=el('v2-private-content'),stamp=el('v2-private-time');
  if(!btn||!status||!rows||!tickets||!content||!stamp)return;
  const reader=createReader({auth,fetchImpl:win.fetch.bind(win)});
  let epoch=0,feed=null,busy=false;
  const messages={SIGNED_OUT:'Sign in using the private account panel above.',NO_CURRENT:'No current verified research report. Check again after a validated capture.',UNAVAILABLE:'Private research unavailable or invalid. No prices retained.',COOLDOWN:'Private service restricted. Try again after the cooldown.',READY:'Signed in. Load the latest verified research report.',LOADING:'Checking private research…',EXPIRED:'Research expired. Reload to check for a new report.'};
  function clear(code){feed=null;rows.replaceChildren();tickets.replaceChildren();content.hidden=true;stamp.textContent='';status.textContent=messages[code]||messages.UNAVAILABLE;}
  function reset(){epoch++;reader.invalidate();busy=false;clear(reader.signed()?'READY':'SIGNED_OUT');btn.disabled=!reader.canRead();}
  const add=(parent,tag,text,cls)=>{const node=doc.createElement(tag);node.textContent=text;if(cls)node.className=cls;parent.append(node);return node;};
  function render(f){
   feed=f;content.hidden=false;status.textContent=f.candidates.length?'Current research only — no approved plays.':'Verified report: no research candidates.';
   stamp.textContent='Evaluated '+new Date(f.evaluated_at).toLocaleTimeString()+' · expires '+new Date(f.expires_at).toLocaleTimeString();
   for(const r of f.candidates){
    const card=doc.createElement('article');card.className='private-card';rows.append(card);
    add(card,'p',r.fixture,'private-fixture');add(card,'h3',selection(r));add(card,'p',MARKETS[r.market]+' · Hard Rock '+odds(r.american_price),'private-price');
    add(card,'p','Peer estimate '+percent(r.market_probability)+' · Break-even '+percent(r.break_even)+' · '+r.reference_count+' peer books');
    add(card,'p','Conditional research edge '+percent(r.conservative_conditional_ev)+' · not a calibrated forecast','note');
   }
   for(const t of f.tickets){
    const card=doc.createElement('article');card.className='private-card';tickets.append(card);add(card,'h3',KIND[t.kind]);
    const list=doc.createElement('ul');card.append(list);for(const i of t.legs){const r=f.candidates[i];add(list,'li',selection(r)+' · '+MARKETS[r.market]+' · '+r.fixture);}
    add(card,'p',JOINT[t.joint_status]+(t.all_win_probability===null?'':' · simulated all-win '+percent(t.all_win_probability)));
    add(card,'p',QUOTE[t.combined_quote_status]+' · not a recommendation','note');
   }
   if(!f.tickets.length)add(tickets,'p','No research tickets in this report.','note');
  }
  const refresh=async()=>{
   if(busy||!reader.canRead()||doc.hidden)return;
   const gen=++epoch;busy=true;clear('LOADING');btn.disabled=true;
   const result=await reader.read();
   if(gen!==epoch)return;
   busy=false;
   if(result.status==='CURRENT'&&reader.signed()&&!doc.hidden&&parseFeed(result.feed))render(result.feed);
   else clear(result.status==='INVALIDATED'?(reader.signed()?'READY':'SIGNED_OUT'):result.status);
   btn.disabled=!reader.canRead();
  };
  function tick(){
   if(!reader.signed()){if(feed||busy||status.textContent!==messages.SIGNED_OUT)reset();}
   else if(feed&&!parseFeed(feed))clear('EXPIRED');
   // No background refresh, even after an expiry or rate-limit.
   btn.disabled=busy||!reader.canRead();
  }
  btn.addEventListener('click',refresh);
  win.addEventListener('prop-shop-auth-change',reset);
  win.addEventListener('storage',e=>{if(e.key===null||e.key==='prop-shop-capture-session-v2')reset();});
  win.addEventListener('pagehide',reset);
  win.addEventListener('pageshow',tick);
  doc.addEventListener('visibilitychange',()=>{if(doc.hidden)reset();else tick();});
  win.setInterval(tick,500);
  reset();
 }
 if(typeof module==='object'&&module.exports)module.exports={parseFeed,createReader,mount,selection};
 else root.addEventListener('DOMContentLoaded',()=>mount(document,root),{once:true});
})(typeof globalThis!=='undefined'?globalThis:this);
