'use strict';
// Run only from the private operator's trusted GitHub runner against the published site.
// Genuine pregame simulation outputs only. Never log authentication secrets or session contents.
const {chromium,webkit}=require('playwright');
const {randomBytes}=require('node:crypto');
const {fingerprint}=require('../game_simulator_capture_replay');
const {run:replayPending}=require('../game_simulator_capture_replay_job');
const base='https://sztsnosjypcokgwpquxx.supabase.co',site='https://jar647.github.io/Td-lab/';
const key=process.env.CAPTURE_KEY;
if(!key)throw Error('Missing encrypted runner credential');
const admin={apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json'};
async function request(path,options={},label='Request'){
 const r=await fetch(base+path,{...options,headers:{...admin,...options.headers},signal:AbortSignal.timeout(30000)});
 if(!r.ok)throw Error(label+' HTTP '+r.status);
 return r.status===204?null:r.json();
}
async function run(){
 const email='browser-acceptance-'+randomBytes(12).toString('hex')+'@example.com',password=randomBytes(32).toString('base64url')+'!Aa9';
 let id,browser;
 const captures=[];
 try{
  const u=await request('/auth/v1/admin/users',{method:'POST',body:JSON.stringify({email,password,email_confirm:true,app_metadata:{prop_shop_capture:true}})},'Temporary browser account');
  id=u.id||u.user?.id;if(!id)throw Error('Temporary account receipt missing');
  const devices=[{name:'WebKit mobile',type:webkit,options:{viewport:{width:390,height:844},isMobile:true,hasTouch:true}},{name:'Chromium desktop',type:chromium,options:{viewport:{width:1280,height:900}}}];
  for(const device of devices){
   browser=await device.type.launch({headless:true});
   const context=await browser.newContext(device.options);
   const page=await context.newPage();
   await page.goto(site+'game-odds.html?captureAcceptance='+Date.now(),{waitUntil:'domcontentloaded',timeout:60000});
   await page.getByText('Private simulator capture',{exact:true}).waitFor({timeout:30000});
   await page.getByText('Private simulator capture',{exact:true}).click();
   await page.getByRole('textbox',{name:'Email',exact:true}).fill(email);
   await page.locator('input[aria-label="Password"]').fill(password);
   await page.getByRole('button',{name:'Sign in',exact:true}).click();
   await page.waitForFunction(()=>document.querySelector('details form button[type="submit"]')?.hidden===true,{timeout:30000});
   console.log('PASS: '+device.name+' published page and private login');
   for(const sport of ['NFL','NBA']){
    await page.locator('#sport'+sport).click();
    await page.waitForFunction(()=>document.querySelector('#game')?.options.length>1,null,{timeout:60000});
    const opts=await page.locator('#game option').evaluateAll(os=>os.filter(o=>o.value).map(o=>({value:o.value,label:o.textContent})));
    const source=await fetch(site+'data/'+(sport==='NBA'?'nba_games.json':'game_picks.json')).then(r=>r.json());
    const upcoming=source.games.filter(g=>(sport==='NFL'||g.status==='STATUS_SCHEDULED')&&Date.parse(sport==='NBA'?g.date:g.kickoff_at)>Date.now()+900000);
    const option=opts.find(o=>upcoming.some(g=>o.value===String(sport==='NBA'?g.id:g.game_id)||o.value.endsWith(String(sport==='NBA'?g.id:g.game_id))));
    if(!option)throw Error('No eligible '+sport+' browser matchup');
    await page.locator('#game').selectOption(option.value);
    const responsePromise=page.waitForResponse(r=>r.url()===base+'/functions/v1/game-simulator-capture'&&r.request().method()==='POST'&&r.request().postDataJSON()?.action==='submit',{timeout:180000});
    await page.locator('#run').click();
    const response=await responsePromise;
    if(!response.ok())throw Error('Browser submission HTTP '+response.status());
    const f=response.request().postDataJSON().forecast,receipt=await response.json();
    if(!receipt.ticketId||receipt.status!=='PENDING_VERIFICATION')throw Error('Browser receipt missing');
    await page.locator('#results').waitFor({state:'visible',timeout:15000});
    await page.waitForFunction(()=>document.querySelector('#runStatus')?.textContent.includes('Permanently saved'),null,{timeout:15000});
    const scores=await page.locator('#results .scoreboard .score b').allTextContents();
    const kpis=await page.locator('#results .kpis .kpi b').allTextContents();
    if(scores.length!==2||Number(scores[0])!==f.away||Number(scores[1])!==f.home||Number(kpis[2])!==f.total||Number(kpis[3])!==f.margin||Math.abs(parseFloat(kpis[0])/100-f.probabilities.home)>.00051||Math.abs(parseFloat(kpis[1])/100-f.probabilities.away)>.00051)throw Error('Displayed '+sport+' forecast mismatch');
    const stored=await request('/rest/v1/game_simulator_submissions?ticket_id=eq.'+receipt.ticketId+'&select=forecast,received_at',{},'Stored browser forecast');
    if(stored.length!==1||fingerprint(stored[0].forecast)!==fingerprint(f))throw Error('Browser forecast not stored exactly');
    captures.push({sport,ticketId:receipt.ticketId,forecast:f});
    console.log('PASS: '+device.name+' '+sport+' Simulate button, no manual stats, matching displayed scores, probabilities and stored forecast');
   }
   // The other two published entry pages must also load the active private capture client.
   for(const path of ['nba.html','index.html']){
    await page.goto(site+path+'?captureAcceptance='+Date.now(),{waitUntil:'domcontentloaded',timeout:60000});
    await page.getByText('Private simulator capture',{exact:true}).waitFor({timeout:30000});
    if(!await page.evaluate(()=>Boolean(globalThis.CookGameCaptureConfig&&globalThis.CookGameCapture)))throw Error('Capture client missing on '+path);
    console.log('PASS: '+device.name+' '+path+' published capture integration loaded');
   }
   await context.close();await browser.close();browser=null;
  }
  const report=await replayPending({url:base,key});
  if(report.rejected||report.held.length)throw Error('Browser replay failed');
  for(const x of captures){
   const receipts=await request('/rest/v1/game_simulator_replay_receipts?ticket_id=eq.'+x.ticketId+'&select=status,forecast_id',{},'Browser replay receipt');
   if(receipts.length!==1||receipts[0].status!=='VERIFIED')throw Error('Verified browser forecast receipt missing');
   const rows=await request('/rest/v1/game_simulator_forecasts?id=eq.'+receipts[0].forecast_id+'&select=draws,forecast,captured_at,tipoff',{},'Immutable browser ledger');
   if(rows.length!==1||rows[0].draws!==100000||fingerprint(rows[0].forecast)!==fingerprint(x.forecast)||!(Date.parse(rows[0].captured_at)<Date.parse(rows[0].tipoff)))throw Error('Browser ledger mismatch');
  }
  console.log('PASS: '+captures.length+' real published browser forecasts independently verified and frozen');
 }finally{if(browser)await browser.close();if(id)await request('/auth/v1/admin/users/'+id,{method:'DELETE'},'Temporary account cleanup');}
}
run().catch(e=>{console.error(String(e.message).split('\n')[0]);process.exitCode=1;});
