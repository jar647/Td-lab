'use strict';
const engine=require('./game_odds_engine');
const {selectNFL}=require('./game_simulator_learning');
const {randomInt}=require('node:crypto');
// Dependencies must be server-owned. The client supplies only sport and game ID.
function createCaptureService({loadFeeds,store,version,api=engine,clock=Date.now,seed=()=>randomInt(1,2147483647)}){
 if(typeof loadFeeds!=='function'||typeof version!=='function'||typeof store?.save!=='function')throw Error('Missing trusted service dependencies');
 return async function simulateMatchup(request){
  if(!request||Object.keys(request).some(k=>!['sport','gameId'].includes(k))||!['NBA','NFL'].includes(request.sport)||typeof request.gameId!=='string'||!request.gameId||request.gameId.length>128)throw Error('Invalid matchup request');
  const {sport,gameId}=request,feeds=await loadFeeds(sport),now=clock();
  let game,model,startsAt;
  if(sport==='NBA'){
   game=feeds.games.games.find(g=>String(g.id)===gameId&&g.status==='STATUS_SCHEDULED');
   if(!game)throw Error('Upcoming NBA matchup unavailable');
   startsAt=game.date;
   const age=now-Date.parse(feeds.injuries?.generated_at);
   if(!Number.isFinite(age)||age<0||age>600000||feeds.injuries.status!=='ok')throw Error('Current NBA injury report required');
   model=api.nbaGame(game,feeds.games,{injuries:feeds.injuries,rosters:feeds.rosters,gameContext:feeds.gameContext,now,allowScoreFallback:true,integrateStrength:true});
  }else{
   game=feeds.slate.games.find(g=>String(g.game_id)===gameId);
   if(!game)throw Error('Upcoming NFL matchup unavailable');
   startsAt=game.kickoff_at;
   model=selectNFL(game,feeds.slate,feeds.history,feeds.lineupHistory,api).model;
  }
  if(!(clock()<Date.parse(startsAt)))throw Error('Game is not pregame');
  const modelVersion=await version(sport),runSeed=seed();
  const result=api.simulate(model,{},100000,runSeed);
  if(!(clock()<Date.parse(startsAt)))throw Error('Game started during simulation');
  const receipt=await store.save({sport,gameId,startsAt,modelVersion,model:{...model,captureSeed:runSeed},result});
  if(!receipt?.id)throw Error('Permanent capture not confirmed');
  return {captureId:receipt.id,capturedAt:receipt.captured_at,seed:runSeed,model,result};
 };
}
module.exports={createCaptureService};
