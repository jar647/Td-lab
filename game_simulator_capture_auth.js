/* Prop Shop private simulator capture login. Public project key only. */
(function(root){
'use strict';
const ENABLED=true; // Operator-approved release after hosted end-to-end acceptance.
const BASE='https://sztsnosjypcokgwpquxx.supabase.co';
const KEY="sb_publishable_KyvwkfbfFfN1lzOIl_E5FQ_LB-PfhvR";
const SESSION='prop-shop-capture-session-v1';
const AUTH_TIMEOUT_MS=12000;
function createAuth({base=BASE,key=KEY,storage,fetchImpl=root.fetch,clock=Date.now,timeoutMs=AUTH_TIMEOUT_MS}){
 const url=new URL(base);if(url.protocol!=='https:'||!key.startsWith('sb_publishable_'))throw Error('Invalid public auth configuration');
 let refresh=null;
 function read(){try{return JSON.parse(storage.getItem(SESSION)||'null');}catch(_){return null;}}
 function clear(){storage.removeItem(SESSION);}
 async function token(grant,body){
  const controller=new AbortController();
  let timer;
  const deadline=new Promise((_,reject)=>{
   timer=setTimeout(()=>{
    reject(Error('Sign-in service took too long to respond. Please try again.'));
    controller.abort();
   },timeoutMs);
  });
  let t;
  try{
   const request=async()=>{
    const response=await fetchImpl(new URL('/auth/v1/token?grant_type='+grant,url),{
     method:'POST',headers:{apikey:key,'Content-Type':'application/json'},
     body:JSON.stringify(body),cache:'no-store',signal:controller.signal
    });
    if(response.status===429)throw Error('Too many sign-in attempts. Wait a moment before trying again.');
    if(!response.ok)throw Error('Sign-in or session refresh failed');
    return response.json();
   };
   t=await Promise.race([request(),deadline]);
  }finally{clearTimeout(timer);}
  if(!t.access_token||!t.refresh_token||!Number.isFinite(t.expires_in)||t.expires_in<=0)throw Error('Invalid session response');
  if(t.user?.is_anonymous||t.user?.app_metadata?.prop_shop_capture!==true)throw Error('Account is not authorized for simulator capture');
  const s={accessToken:t.access_token,refreshToken:t.refresh_token,expiresAt:clock()+1000*t.expires_in};
  storage.setItem(SESSION,JSON.stringify(s));return s;
 }
 async function signIn(email,password){return token('password',{email,password});}
 async function credential(){
  let s=read();
  if(!s?.accessToken||!s.refreshToken)throw Error('Sign in to save your simulation');
  if(s.expiresAt-clock()<90000){
   if(!refresh)refresh=token('refresh_token',{refresh_token:s.refreshToken}).catch(e=>{clear();throw e;}).finally(()=>{refresh=null;});
   s=await refresh;
  }
  return {accessToken:s.accessToken,publishableKey:key};
 }
 async function signOut(){const s=read();clear();if(s?.accessToken)await fetchImpl(new URL('/auth/v1/logout?scope=local',url),{method:'POST',headers:{apikey:key,Authorization:'Bearer '+s.accessToken}}).catch(()=>{});}
 return {signIn,signOut,credential,signedIn:()=>!!read()?.accessToken};
}
function mount(){
 const auth=createAuth({storage:root.sessionStorage});
 // Config is set even before login so no unsaved forecast is silently displayed.
 root.CookGameCaptureConfig={endpoint:BASE+'/functions/v1/game-simulator-capture',credential:async()=>{try{return await auth.credential()}catch(e){update();throw e}},signedIn:auth.signedIn};
 const panel=document.createElement('details');panel.style.cssText='margin:12px;padding:12px;border:1px solid #777;border-radius:8px;';
 const summary=document.createElement('summary');summary.textContent='Private simulator capture & Hard Rock odds';panel.appendChild(summary);
 const form=document.createElement('form');form.style.cssText='display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:10px;';
 const email=document.createElement('input');email.type='email';email.required=true;email.placeholder='Email';email.autocomplete='username';email.setAttribute('aria-label','Email');
 const password=document.createElement('input');password.type='password';password.required=true;password.placeholder='Password';password.autocomplete='current-password';password.setAttribute('aria-label','Password');
 const submit=document.createElement('button');submit.type='submit';submit.textContent='Sign in';
 const logout=document.createElement('button');logout.type='button';logout.textContent='Sign out';
 const status=document.createElement('p');status.setAttribute('role','status');
 function update(){const signed=auth.signedIn();email.hidden=password.hidden=submit.hidden=signed;logout.hidden=!signed;status.textContent=signed?'Signed in for automatic forecast storage and private odds.':'Sign in once for this browser tab to enable automatic forecast storage and private odds.';root.dispatchEvent?.(new Event('prop-shop-auth-change'));}
 form.addEventListener('submit',async e=>{
  e.preventDefault();
  if(submit.disabled)return;
  submit.disabled=true;
  form.setAttribute('aria-busy','true');
  status.textContent='Signing in…';
  password.blur();
  try{await auth.signIn(email.value.trim(),password.value);update();panel.open=false;}
  catch(err){status.textContent=err instanceof TypeError?'Could not reach the sign-in service. Check your connection and try again.':err.message;}
  finally{password.value='';submit.disabled=false;form.removeAttribute('aria-busy');}
 });
 logout.addEventListener('click',async()=>{const pending=auth.signOut();update();await pending;});
 form.append(email,password,submit,logout);panel.append(form,status);document.body.prepend(panel);update();
}
if(typeof module==='object'&&module.exports)module.exports={createAuth};
if(ENABLED&&typeof document!=='undefined'){
 // Install config before any user click; mount controls when document is ready.
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount,{once:true});else mount();
}
})(typeof globalThis!=='undefined'?globalThis:this);
