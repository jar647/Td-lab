/* Shared NFL simulation provider for the cross-market best-slip builder.
 * Runs the same NFL game worker used by player props, collects aligned player
 * outcomes AND final team score draws from one seeded batch per game, and
 * returns candidates in the pool shape expected by cross_market_best_slip.js.
 * NFL legs that cannot be settled from those draws are passed through with no
 * samples so the engine blocks them with a clear reason instead of estimating.
 * Research only; chances are uncalibrated.
 */
(function(root,factory){
 const common=typeof module==='object'&&module.exports;
 const api=factory();
 if(common)module.exports=api;
 root.PropShopNFLCombinedSlipProvider=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const SUPPORTED=['passYards','passTDs','rushYards','rushRecYards','recYards','receptions'];
 const MARKETS_BY_POS={
  QB:['passYards','passTDs','rushYards'],
  RB:['rushYards','rushRecYards','recYards','receptions'],
  WR:['rushYards','recYards','receptions'],
  TE:['recYards','receptions']
 };
 const PAIR_KEY=r=>[String(r?.team||''),String(r?.opp||'')].sort().join('|');
 const FIXTURE_KEY=g=>[String(g?.home||''),String(g?.away||'')].sort().join('|');
 const fixtureId=g=>String(g?.game_id??g?.id??'');
 const isoTimestamp=value=>{const stamp=Date.parse(value);return Number.isFinite(stamp)?new Date(stamp).toISOString():new Date().toISOString();};
 function requestedMarkets(records){
  const out=[],seen=new Set();
  for(const record of records){
   const keys=MARKETS_BY_POS[String(record?.pos||'')]||[];
   const id=String(record?.player_id||(record?.team+'|'+record?.player));
   for(const market of keys){
    const key=JSON.stringify([id,market]);
    if(seen.has(key))continue;
    seen.add(key);out.push({id,market});
    if(out.length>=150)return out;
   }
  }
  return out;
 }
 function create(options={}){
  const now=options.now||Date.now;
  let sequence=0;
  async function runWorker(fixture,records,at,requestId){
   if(typeof options.workerFactory!=='function')throw Error('The NFL simulation worker is unavailable.');
   const worker=options.workerFactory();
   try{
    return await new Promise((resolve,reject)=>{
     const timer=setTimeout(()=>{try{worker.terminate?.();}catch(_){}reject(Error('NFL combined-slip simulation timed out.'));},45000);
     const finish=(error,result)=>{clearTimeout(timer);try{worker.terminate?.();}catch(_){}error?reject(error):resolve(result);};
     worker.onerror=()=>finish(Error('NFL combined-slip simulation failed.'));
     worker.onmessage=event=>{
      const data=event.data||{},result=data.result;
      if(data.requestId!==requestId)return;
      if(data.error)return finish(Error(String(data.error)));
      if(!result||result.count!==10000||result.seed!==982451653||!result.modelVersion||!result.outcomeSetId||!result.finalScores)
       return finish(Error('Invalid NFL simulation response.'));
      finish(null,result);
     };
     worker.postMessage({
      players:records,count:10000,seed:982451653,selected:[],requestId,
      options:{weatherFixture:fixture,weatherNow:at,collectPlayerOutcomes:requestedMarkets(records),optionalPlayerOutcomes:true}
     });
    });
   }catch(error){throw error;}
  }
  async function getCandidates(request={}){
   if(typeof options.getState!=='function')return {ready:false,reason:'The NFL research state is unavailable.',candidates:[],gameOutcomes:{}};
   const state=options.getState();
   if(!state?.ready)return {ready:false,reason:state?.reason||'Current NFL research is unavailable.',candidates:[],gameOutcomes:{}};
   const at=now(),stamp=isoTimestamp(at),inputTimes={games:stamp,injuries:stamp,rosters:stamp};
   const fixtures=(Array.isArray(state.fixtures)?state.fixtures:[]).filter(fixture=>fixture&&fixtureId(fixture)&&fixture.home&&fixture.away&&Date.parse(fixture.kickoff_at||fixture.date)>at);
   const readyGames=fixtures.slice(0,40);
   if(!readyGames.length)return {ready:true,reason:'',signature:'empty',candidates:[],gameOutcomes:{},fixtures:[]};
   const candidates=[],gameOutcomes={},games=[];
   const records=Array.isArray(state.records)?state.records:[];
   const topCandidates=Array.isArray(state.candidates)?state.candidates:[];
   for(const fixture of readyGames){
    const gameId=fixtureId(fixture),home=String(fixture.home),away=String(fixture.away),date=fixture.kickoff_at||fixture.date,status=fixture.status||'STATUS_SCHEDULED';
    const game={id:gameId,home,away,date,status};
    games.push(game);
    const gameRecords=records.filter(record=>record.market==='ATD'&&PAIR_KEY(record)===FIXTURE_KEY(fixture));
    const available=new Set();
    let result=null;
    try{
     result=await runWorker(fixture,gameRecords,at,'nfl-combined-'+(++sequence));
    }catch(error){
     gameOutcomes[gameId]={gameId,homeTeam:home,awayTeam:away,date,status,inputTimes,unavailableReason:String(error?.message||error)};
    }
    if(result){
     gameOutcomes[gameId]={
      gameId,outcomeSetId:result.outcomeSetId,home:result.finalScores.home,away:result.finalScores.away,
      homeTeam:result.finalScores.homeTeam??home,awayTeam:result.finalScores.awayTeam??away,date,status,inputTimes
     };
     const recordById=new Map(gameRecords.map(record=>[String(record.player_id||(record.team+'|'+record.player)),record]));
     for(const outcome of Array.isArray(result.playerOutcomes)?result.playerOutcomes:[]){
      const playerId=String(outcome?.id||''),market=String(outcome?.market||'');
      if(!SUPPORTED.includes(market)||!Array.isArray(outcome.values)||outcome.values.length!==10000)continue;
      const record=recordById.get(playerId);
      if(!record)continue;
      const base={
       playerId,name:record.player,p:record,gameId,game,fixture,market,
       samples:outcome.values,outcomeSetId:result.outcomeSetId,inputTimes,
       team:record.team,opponent:record.opp
      };
      for(const side of ['at_least','under']){
       const key=[gameId,playerId,market,side].join('|');
       available.add(JSON.stringify([playerId,market,side==='under'?'under':'over']));
       candidates.push({...base,key,side,line:null});
      }
     }
    }
    // Unsettleable research rows (for example Anytime TD or missing player
    // history) are shown as explicit blocked exclusions, never estimated.
    const pair=FIXTURE_KEY(fixture);
    for(const row of topCandidates){
     if(!row||FIXTURE_KEY(row.fixture||fixture)!==pair)continue;
     const playerId=String(row?.p?.player_id||row?.playerId||'');
     const market=String(row?.market||'');
     if(!playerId||!market)continue;
     if(SUPPORTED.includes(market)&&available.has(JSON.stringify([playerId,market,'over'])))continue;
     if(SUPPORTED.includes(market)&&available.has(JSON.stringify([playerId,market,'under'])))continue;
     candidates.push({
      key:String(row.key||[gameId,playerId,market,row.side||'blocked'].join('|')),
      playerId,name:String(row?.p?.player||row?.name||''),p:row.p||{},gameId,game,fixture,market,
      side:row.side||'at_least',line:row.line??null,samples:null,outcomeSetId:result?.outcomeSetId||null,inputTimes,
      team:row?.p?.team,opponent:row?.p?.opp,
      unavailableReason:market==='anytime_td'
       ?'Anytime TD is not settled from the shared NFL game draws. Only passing, rushing, receiving yards, receptions and passing touchdowns are settled from the shared draws.'
       :result?'Aligned shared-draw outcomes are unavailable for this player market.'
       :'The shared game simulation for this game did not complete.'
     });
    }
   }
   return {ready:true,reason:'',signature:JSON.stringify([state.signature||'',at,readyGames.map(fixtureId)]),
    candidates,gameOutcomes,fixtures:games,modelVersion:state.modelVersion||null};
  }
  return {getCandidates,requestedMarkets};
 }
 return {create,requestedMarkets,SUPPORTED};
});
