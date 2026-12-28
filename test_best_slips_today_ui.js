'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const ui=require('./best_slips_today_ui.js');
const builderUI=require('./cross_market_best_slip_ui.js');
const now=Date.parse('2026-12-01T20:00:00Z');
const stamp=new Date(now-60000).toISOString();
const gameIds=['g1','g2','g3','g4'];
const gameDate=gameId=>new Date(now+(3+Number(String(gameId).replace(/\D/g,'')))*3600000).toISOString();
function prop(id,gameId,options={}){
 const n=String(gameId).replace(/\D/g,''),home='H'+n,away='A'+n;
 const samples=Array.from({length:1000},(_,i)=>(i<500||(i>=600&&i<700))?20:10);
 const game={id:gameId,home,away,date:gameDate(gameId),status:'STATUS_SCHEDULED'};
 const inputTimes={games:stamp,injuries:stamp,rosters:stamp};
 return {key:id+'|points',playerId:id,name:'Player '+id,gameId,game,team:away,opponent:home,market:'points',side:'over',
  eligible:true,reviewRequired:false,score:90,line:options.line??14.5,samples,outcomeSetId:'batch-'+gameId,inputTimes,
  roleEvidence:{playerId:id,team:away,eligible:true,roleStatus:'SUPPORTED',status:'ACTIVE',projectedMinutes:30,
   minutesLow:29,minutesHigh:31,historyGames:10,holdReasons:[],inputTimes:{...inputTimes}}};
}
function outcome(gameId){
 const n=String(gameId).replace(/\D/g,''),home=[],away=[];
 for(let i=0;i<1000;i++){if(i<600){home.push(115);away.push(105);}else{home.push(100);away.push(112);}}
 return {gameId,outcomeSetId:'batch-'+gameId,home,away,homeTeam:'H'+n,awayTeam:'A'+n,date:gameDate(gameId),
  status:'STATUS_SCHEDULED',inputTimes:{games:stamp,injuries:stamp,rosters:stamp}};
}
function propQuote(candidate,options={}){
 return {line_type:'main',bookmaker:'hardrockbet',line:options.line??candidate.line,american_odds:options.american_odds??100,
  display_selection:'Over '+candidate.line,observed_at:options.observed_at??stamp,commence_time:candidate.game.date,side:'over'};
}
function gameQuote(options={}){
 return {market:{homeML:options.homeML??150,awayML:options.awayML??150},groups:['h2h'],
  observedAt:options.observedAt??stamp,expiresAt:now+600000,reason:null};
}
function host(){return {innerHTML:'',listeners:{},addEventListener(type,fn){this.listeners[type]=fn},removeEventListener(type){delete this.listeners[type]}};}
function fixture(){
 const candidates=gameIds.map(id=>prop('p'+id.slice(1),id));
 const quoteMap=new Map(candidates.map(candidate=>[candidate.key,propQuote(candidate)]));
 const gameOutcomes={},gameQuotes={};
 for(const id of gameIds){gameOutcomes[id]=outcome(id);gameQuotes[id]=gameQuote();}
 return {candidates,quoteMap,gameOutcomes,gameQuotes,
  payload:{ready:true,candidates,signature:'sig-today',gameOutcomes}};
}
(async()=>{
 // Home section renders distinct short/medium/top slips and updates stake math without another search.
 {
  const root=host(),f=fixture();let providerCalls=0;
  const view=ui.create({root,now:()=>now,signedIn:()=>true,
   getCandidates:async()=>{providerCalls++;return f.payload;},preparePropQuotes:async()=>{},
   getMainQuote:candidate=>f.quoteMap.get(candidate.key)||null,
   loadGameMarket:async game=>f.gameQuotes[game.id]||null});
  assert.match(root.innerHTML,/Uncalibrated research · not proven picks/);
  assert.match(root.innerHTML,/Hard Rock main lines only/);
  const result=await view.load();
  assert.equal(result.available,true,result.reason);
  assert.equal(result.slips.length,3);
  assert.equal(providerCalls,1);
  assert.match(root.innerHTML,/Short slip · 2 legs/);
  assert.match(root.innerHTML,/Medium slip · 3 legs/);
  assert.match(root.innerHTML,/Long slip · 4 legs/);
  assert.match(root.innerHTML,/Highest expected profit/);
  assert.match(root.innerHTML,/Joint win chance \(money math\):<\/strong> 45\.8%/);
  assert.match(root.innerHTML,/Raw model joint chance:<\/strong> 50\.0%/);
  assert.match(root.innerHTML,/model chance 60\.0%/);assert.match(root.innerHTML,/money-math chance 55\.0%/);
  assert.match(root.innerHTML,/no-vig market 50\.0%/);
  assert.match(root.innerHTML,/Same-game expected profit multiplies single-leg prices; real sportsbook same-game parlay prices differ\./);
  assert.match(root.innerHTML,/Hard Rock main \+\d+/);
  assert.match(root.innerHTML,/Full game/);
  assert.match(root.innerHTML,/Player prop/);
  assert.match(root.innerHTML,/Payout:<\/strong> \$50\.00/);
  assert.match(root.innerHTML,/Expected profit:<\/strong> \+\$12\.92/);
  assert.match(root.innerHTML,/Open exact slip in builder/);
  assert.equal(providerCalls,1,'Changing the sample stake must only recalculate displayed money');
  view.setStake('25');
  assert.match(root.innerHTML,/Payout:<\/strong> \$125\.00/);
  assert.match(root.innerHTML,/Expected profit:<\/strong> \+\$32\.29/);
  assert.equal(providerCalls,1);
  view.destroy();assert.deepEqual(root.listeners,{});
 }
 // One tap opens the same slip in the existing builder with sport, games, leg count and stake filled in.
 {
  const homeRoot=host(),builderRoot=host(),f=fixture();let onboarding=null;
  const builder=builderUI.create({root:builderRoot,now:()=>now,signedIn:()=>true,
   getCandidates:async()=>f.payload,preparePropQuotes:async()=>{},
   getMainQuote:candidate=>f.quoteMap.get(candidate.key)||null,
   loadGameMarket:async game=>f.gameQuotes[game.id]||null});
  const home=ui.create({root:homeRoot,now:()=>now,signedIn:()=>true,
   getCandidates:async()=>f.payload,preparePropQuotes:async()=>{},
   getMainQuote:candidate=>f.quoteMap.get(candidate.key)||null,
   loadGameMarket:async game=>f.gameQuotes[game.id]||null,
   onOpenSlip:preset=>{onboarding=preset;return builder.openPreset(preset);}});
  const result=await home.load();
  assert.equal(result.available,true,result.reason);
  home.setStake('25');
  const first=result.slips[0];
  const opened=await homeRoot.listeners.click({target:{closest:()=>({dataset:{bestSlipOpen:'0'}})}});
  assert.equal(onboarding.sport,'NBA');
  assert.equal(onboarding.gameMode,'chosen');
  assert.deepEqual([...onboarding.gameIds].sort(),[...new Set(first.legs.map(leg=>leg.gameId))].sort());
  assert.equal(onboarding.count,first.legs.length);
  assert.equal(onboarding.stake,25);
  const state=builder.getState();
  assert.equal(state.sport,'NBA');assert.equal(state.gameMode,'chosen');
  assert.deepEqual([...state.selectedGames].sort(),[...onboarding.gameIds].sort());
  assert.equal(state.count,first.legs.length);assert.equal(state.stake,'25');
  assert.equal(opened.available,true,opened.reason);
  assert.deepEqual(opened.legs.map(leg=>leg.key),first.legs.map(leg=>leg.key),'Builder must reopen the exact card slip');
  assert.equal(opened.stake,25);
  assert.match(builderRoot.innerHTML,/Find best slip/);
  home.destroy();builder.destroy();
 }
 // Stale and missing quotes block slips and show the reasons; no open button is rendered.
 {
  const root=host(),f=fixture();
  const view=ui.create({root,now:()=>now,signedIn:()=>true,
   getCandidates:async()=>f.payload,preparePropQuotes:async()=>{},
   getMainQuote:candidate=>propQuote(candidate,{observed_at:new Date(now-16*60000).toISOString()}),
   loadGameMarket:async game=>gameQuote({observedAt:new Date(now-16*60000).toISOString()})});
  const result=await view.load();
  assert.equal(result.available,false);assert.equal(result.slips.length,0);
  assert.match(root.innerHTML,/Fresh Hard Rock main-line quote is required/);
  assert.match(root.innerHTML,/Fresh Hard Rock main game markets are required/);
  assert.match(root.innerHTML,/Left out and why/);
  assert(!root.innerHTML.includes('Open exact slip in builder'));
  view.destroy();
 }
 // Missing full-game quotes still allow fresh prop-only slips, and stale game markets stay out.
 {
  const root=host(),f=fixture();
  const view=ui.create({root,now:()=>now,signedIn:()=>true,
   getCandidates:async()=>f.payload,preparePropQuotes:async()=>{},
   getMainQuote:candidate=>f.quoteMap.get(candidate.key)||null,
   loadGameMarket:async()=>null});
  const result=await view.load();
  assert.equal(result.available,true,result.reason);
  assert(result.slips.every(slip=>slip.legs.every(leg=>leg.legType==='prop')));
  assert.match(root.innerHTML,/Fresh Hard Rock main game markets are required/);
  view.destroy();
 }
 // Best slips today is hidden on the NBA page; the existing best slip builder stays.
 {
  const source=fs.readFileSync(path.join(__dirname,'nba.html'),'utf8');
  assert(!source.includes('id="nba-best-slips-today"'));
  assert(!source.includes('id="nba-best-slips-today-builder"'));
  assert(!source.includes('best_slips_today_ui.js'));
  assert(!source.includes('PropShopBestSlipsTodayUI.create'));
  assert(source.includes('id="nba-best-slip"'));
  assert(source.includes('cross_market_best_slip.js?v=20261228-nba-best-slip-honest-v1'));
  assert(source.includes('cross_market_best_slip_ui.js?v=20261228-nba-best-slip-honest-v1'));
  assert(source.indexOf('cross_market_best_slip.js')<source.indexOf('cross_market_best_slip_ui.js'));
  const inline=source.indexOf('<script>');
  assert(inline>0&&source.indexOf('cross_market_best_slip_ui.js')<inline);
 }
 console.log('Best slips today UI: home selection cards, distinct slips, conservative money math, sample stake math, one-tap builder prefill/open, stale/missing quote blocking and page cache tags PASS');
})().catch(error=>{console.error(error);process.exit(1)});
