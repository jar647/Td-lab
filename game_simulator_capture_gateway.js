'use strict';
const engine=require('./game_odds_engine');
const {selectNFL}=require('./game_simulator_learning');
const {fingerprint}=require('./game_simulator_capture_replay');
const {randomInt}=require('node:crypto');
const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function validateForecast(f){
 const keys=['home','away','margin','total','probabilities','margin_interval','total_interval'];
 if(!f||Object.keys(f).length!==keys.length||keys.some(k=>!Object.hasOwn(f,k)))throw Error('Invalid forecast fields');
 if(![f.home,f.away,f.margin,f.total].every(Number.isFinite)||f.home<0||f.away<0||f.home>400||f.away>400||Math.abs(f.margin-(f.home-f.away))>.051||Math.abs(f.total-(f.home+f.away))>.051)throw Error('Invalid forecast scores');
 const p=f.probabilities;if(!p||Object.keys(p).length!==3||![p.home,p.away,p.tie].every(x=>Number.isFinite(x)&&x>=0&&x<=1)||Math.abs(p.home+p.away+p.tie-1)>1e-8)throw Error('Invalid forecast probabilities');
 for(const q of [f.margin_interval,f.total_interval]){const k=['p10','p25','median','p75','p90'];if(!q||Object.keys(q).length!==5||!k.every((x,i)=>Number.isFinite(q[x])&&Math.abs(q[x])<=800&&(!i||q[x]>=q[k[i-1]])))throw Error('Invalid forecast interval');}
 return canonical(f);
}
function createGateway({loadFeeds,store,engineVersion,authorize,api=engine,clock=Date.now,onStage=()=>{},seed=()=>randomInt(1,2147483647)}){
 if(!loadFeeds||!store?.issue||!store?.submit||!store?.ticket||!authorize||!engineVersion)throw Error('Missing gateway dependencies');
 async function handle(request,credential){
  // Authorize and enforce deployment-specific rate limits before any feed or DB work.
  if(!await authorize(credential,request?.action))throw Error('Unauthorized capture request');
  if(request?.action==='issue'){
   if(Object.keys(request).some(k=>!['action','sport','gameId','deferredPilot'].includes(k))||(request.deferredPilot!==undefined&&request.deferredPilot!==true)||!['NBA','NFL'].includes(request.sport)||typeof request.gameId!=='string'||!request.gameId||request.gameId.length>128)throw Error('Invalid matchup request');
   const {sport,gameId}=request;onStage(sport,"feeds-start");
   const feeds=await loadFeeds(sport),now=clock();onStage(sport,"feeds-ready");
   let game,model,startsAt;
   if(sport==='NBA'){
    game=feeds.games.games.find(g=>String(g.id)===gameId&&g.status==='STATUS_SCHEDULED');
    if(!game)throw Error('Upcoming NBA matchup unavailable');
    startsAt=game.date;
    const age=now-Date.parse(feeds.injuries?.generated_at);
    if(!Number.isFinite(age)||age<0||age>600000||feeds.injuries.status!=='ok')throw Error('Current NBA injury report required');
    onStage(sport,"model-start");
    model=api.nbaGame(game,feeds.games,{injuries:feeds.injuries,rosters:feeds.rosters,gameContext:feeds.gameContext,now,allowScoreFallback:true,integrateStrength:true,deferPilot:request.deferredPilot===true});
    onStage(sport,"model-ready");
   }else{
    game=feeds.slate.games.find(g=>String(g.game_id)===gameId);
    if(!game)throw Error('Upcoming NFL matchup unavailable');
    startsAt=game.kickoff_at;
    model=selectNFL(game,feeds.slate,feeds.history,feeds.lineupHistory,api).model;
   }
   if(!(clock()<Date.parse(startsAt)))throw Error('Game is not pregame');
   // Use identical JSON-safe, ordered inputs in browser and independent replay.
   model=canonical(JSON.parse(JSON.stringify(model)));
   onStage(sport,"ticket-write");
   const t=await store.issue({sport,game_id:gameId,starts_at:startsAt,engine_version:engineVersion,seed:seed(),model,model_hash:fingerprint(model)});
   if(!uuid.test(t?.id||'')||!Number.isFinite(Date.parse(t.issued_at))||!(Date.parse(t.issued_at)<Date.parse(startsAt)))throw Error('Ticket storage not confirmed');
   onStage(sport,"ticket-ready");
   return {ticketId:t.id,issuedAt:t.issued_at,startsAt,engineVersion,seed:t.seed,model,modelHash:fingerprint(model)};
  }
  if(request?.action==='submit'){
   if(Object.keys(request).some(k=>!['action','ticketId','forecast'].includes(k))||!uuid.test(request.ticketId||''))throw Error('Invalid submission');
   const forecast=validateForecast(request.forecast),t=await store.ticket(request.ticketId);
   if(!t||t.id!==request.ticketId||t.engine_version!==engineVersion||!(clock()<Date.parse(t.starts_at)))throw Error('Valid pregame ticket required');
   const saved=await store.submit({ticket_id:t.id,issued_at:t.issued_at,starts_at:t.starts_at,forecast});
   if(saved?.ticket_id!==t.id||fingerprint(saved.forecast)!==fingerprint(forecast)||!(Date.parse(saved.received_at)<Date.parse(t.starts_at)))throw Error('Submission not confirmed');
   return {ticketId:t.id,receivedAt:saved.received_at,status:'PENDING_VERIFICATION'};
  }
  throw Error('Unknown capture action');
 }
 return handle;
}
module.exports={createGateway,validateForecast,canonical};

