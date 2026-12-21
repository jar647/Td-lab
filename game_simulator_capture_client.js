/* Game simulator only. No database service keys or client-chosen model inputs. */
(function(root){
'use strict';
const RUNS=100000;
function forecast(result){
 if(result?.runCount!==RUNS||result?.detailedGameCount!==RUNS||result?.audit?.passed!==true)throw Error('Simulation integrity check failed');
 const p=result.simulated;
 if(!p||![p.home,p.away,p.homeWin,p.awayWin,p.tie].every(Number.isFinite)||Math.abs(p.homeWin+p.awayWin+p.tie-1)>1e-8)throw Error('Invalid forecast');
 return {home:p.home,away:p.away,margin:Number((p.home-p.away).toFixed(1)),total:Number((p.home+p.away).toFixed(1)),probabilities:{home:p.homeWin,away:p.awayWin,tie:p.tie},margin_interval:p.margin,total_interval:p.total};
}
function createClient({endpoint,credential,fetchImpl=root.fetch,WorkerImpl=root.Worker,workerURL='./game_odds_worker.js?v=deferred-pilot-v1',clock=Date.now,timeout=120000}){
 if(!endpoint||typeof credential!=='function'||typeof fetchImpl!=='function'||!WorkerImpl)throw Error('Secure capture unavailable');
 const url=new URL(endpoint);if(url.protocol!=='https:')throw Error('HTTPS required');
 async function call(payload,signal){
  const auth=await credential();
  if(!auth?.accessToken||!auth?.publishableKey)throw Error('Capture authorization unavailable');
  const response=await fetchImpl(url,{method:'POST',headers:{Authorization:'Bearer '+auth.accessToken,apikey:auth.publishableKey,'Content-Type':'application/json'},body:JSON.stringify(payload),signal});
  if(!response.ok)throw Error('Capture service HTTP '+response.status);
  return response.json();
 }
 async function run({sport,gameId,market={},onProgress=()=>{},signal}){
  if(signal?.aborted)throw Error('Simulation cancelled');
  const t=await call({action:'issue',sport,gameId:String(gameId),...(sport==='NBA'?{deferredPilot:true}:{})},signal);
  if(!t?.ticketId||!t.model||!t.engineVersion||!Number.isInteger(t.seed)||t.seed<1||!(clock()<Date.parse(t.startsAt))||t.model.sport!==sport)throw Error('Invalid pregame simulation ticket');
  let completedModel=t.model;
  const result=await new Promise((resolve,reject)=>{
   const worker=new WorkerImpl(workerURL);
   let timer,done=false;
   const finish=(err,value)=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);worker.terminate();err?reject(err):resolve(value);};
   const abort=()=>finish(Error('Simulation cancelled'));
   timer=setTimeout(()=>finish(Error('Simulation timed out')),timeout);
   signal?.addEventListener('abort',abort,{once:true});
   if(signal?.aborted){abort();return;}
   worker.onmessage=e=>{const d=e.data;if(d?.requestId!==1)return;if(d.progress){onProgress(d.progress);return;}if(t.model.deferredPilot){if(!d.model||d.model.deferredPilot||d.model.id!==t.model.id||d.model.sport!==sport){finish(Error(d.error||'Trusted pilot not completed'));return;}completedModel=d.model;}finish(d.error?Error(d.error):null,d.result);};
   worker.onerror=e=>finish(Error(e.message||'Simulation worker failed'));
   worker.onmessageerror=()=>finish(Error('Unreadable simulation response'));
   try{worker.postMessage({requestId:1,game:t.model,market,count:RUNS,seed:t.seed});}catch(e){finish(e);}
  });
  const f=forecast(result);
  if(signal?.aborted||!(clock()<Date.parse(t.startsAt)))throw Error('Game started or simulation cancelled; no pregame forecast saved');
  const saved=await call({action:'submit',ticketId:t.ticketId,forecast:f},signal);
  if(saved?.ticketId!==t.ticketId||saved.status!=='PENDING_VERIFICATION'||!(Date.parse(saved.receivedAt)<Date.parse(t.startsAt)))throw Error('Permanent forecast storage not confirmed');
  return {result,model:completedModel,receipt:saved};
 }
 return {run};
}
const api={createClient,forecast};
if(typeof module==='object'&&module.exports)module.exports=api;
root.CookGameCapture=api;
})(typeof globalThis!=='undefined'?globalThis:this);

