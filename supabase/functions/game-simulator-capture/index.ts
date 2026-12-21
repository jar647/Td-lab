// @ts-nocheck
import { createGateway, createGatewayStore, engineVersion } from './capture_bundle.js';
const url=Deno.env.get('SUPABASE_URL'), key=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'), anon=Deno.env.get('SUPABASE_ANON_KEY');
const origin='https://jar647.github.io',base='https://jar647.github.io/Td-lab/data/';
const cors={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info','Access-Control-Allow-Methods':'POST, OPTIONS','Vary':'Origin'};
const respond=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{...cors,'Content-Type':'application/json','Cache-Control':'no-store'}});
async function json(url,optional=false){try{const r=await fetch(url,{cache:'no-store',headers:{'User-Agent':'Mozilla/5.0','Accept':'application/json'},signal:AbortSignal.timeout(15000)});if(!r.ok)throw Error('Feed HTTP '+r.status);return await r.json();}catch(e){console.warn('Capture feed unavailable:',new URL(url).hostname,new URL(url).pathname,String(e.message).slice(0,80));if(optional)return null;throw e;}}
const read=(name,optional=false)=>json(base+name,optional);
async function loadFeeds(sport){
 if(sport==='NFL'){const [slate,history,lineupHistory]=await Promise.all([read('game_picks.json'),read('game_picks_backtest.json'),read('nfl_score_model_audit.json',true)]);return {slate,history,lineupHistory};}
 const [games,rosters,gameContext,published,direct]=await Promise.all([read('nba_games.json'),read('nba_rosters.json'),read('nba_game_context.json',true),read('nba_injuries.json',true),json('https://site.api.espn.com/apis/site/v2/sports/basketball/nba/injuries',true)]);
 const injuries=[];
 for(const group of direct?.injuries||[])for(const item of Array.isArray(group.injuries)?group.injuries:[group]){
  const a=item.athlete||{},name=a.displayName||a.fullName;
  if(name&&typeof item.status==='string'&&item.status.trim())injuries.push({player_id:String(a.id||''),player:name,team:group.team?.displayName||group.displayName||'',status:item.status,source_updated_at:item.date||null});
 }
 console.info('NBA injury refresh diagnostics:',JSON.stringify({directGroups:Array.isArray(direct?.injuries)?direct.injuries.length:0,validDirectRows:injuries.length,publishedAgeMinutes:published?.generated_at?Math.round((Date.now()-Date.parse(published.generated_at))/60000):null,publishedStatus:published?.status||'missing'}));
 const report=injuries.length>=5?{generated_at:new Date().toISOString(),source:'ESPN direct server refresh',status:'ok',injuries}:published;
 return {games,rosters,gameContext,injuries:report};
}
async function authorize(token,action){
 if(!url||!key||!anon||!/^Bearer [^ ]+$/.test(token||'')||!['issue','submit'].includes(action))return false;
 const r=await fetch(url+'/auth/v1/user',{headers:{Authorization:token,apikey:anon},signal:AbortSignal.timeout(8000)});
 if(!r.ok)return false;
 const u=await r.json();
 if(!u.id||u.is_anonymous||u.app_metadata?.prop_shop_capture!==true)return false;
 const q=await fetch(url+'/rest/v1/rpc/claim_game_simulator_capture_quota',{method:'POST',headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({p_actor:u.id,p_action:action}),signal:AbortSignal.timeout(8000)});
 return q.ok&&await q.json()===true;
}
Deno.serve(async req=>{
 if(req.headers.get('origin')&&req.headers.get('origin')!==origin)return respond({error:'Origin denied'},403);
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers:cors});
 if(req.method!=='POST')return respond({error:'Method denied'},405);
 try{
  const reader=req.body?.getReader();if(!reader)return respond({error:'Missing body'},400);
  const chunks=[];let size=0;
  while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>65536){await reader.cancel();return respond({error:'Request too large'},413);}chunks.push(value);}
  const bytes=new Uint8Array(size);let offset=0;for(const c of chunks){bytes.set(c,offset);offset+=c.byteLength;}
  const payload=JSON.parse(new TextDecoder().decode(bytes));
  if(!payload||typeof payload!=='object'||Array.isArray(payload))return respond({error:'Invalid request'},400);
  const started=performance.now();
  const gateway=createGateway({loadFeeds,store:createGatewayStore({url,key}),engineVersion,authorize,onStage:(sport,stage)=>console.info("Capture stage",sport,stage,Math.round(performance.now()-started)+"ms wall")});
  return respond(await gateway(payload,req.headers.get('authorization')));
 }catch(e){if(e.message==='Unauthorized capture request')return respond({error:'Capture access denied or quota exhausted'},403);console.error('Capture request failed:',String(e.message).slice(0,200));return respond({error:'Secure capture unavailable'},400);}
});

