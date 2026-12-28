'use strict';
const assert=require('node:assert/strict');
const ui=require('./cross_market_best_slip_ui.js');
const now=Date.parse('2026-12-01T20:00:00Z');
const stamp=new Date(now-60000).toISOString();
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
 const market={};
 if((options.groups||['h2h']).includes('h2h')){market.homeML=options.homeML??100;market.awayML=options.awayML??100;}
 if((options.groups||[]).includes('spreads')){market.homeSpread=-3.5;market.homeATS=options.homeATS??100;market.awayATS=options.awayATS??100;}
 return {market,groups:options.groups||['h2h'],observedAt:options.observedAt??stamp,expiresAt:now+600000,reason:null};
}
function host(){return {innerHTML:'',listeners:{},addEventListener(type,fn){this.listeners[type]=fn},removeEventListener(type){delete this.listeners[type]}};}
function fixture(){
 const candidates=[prop('a','g1'),prop('b','g2')];
 const quoteMap=new Map(candidates.map(c=>[c.key,propQuote(c)]));
 return {candidates,quoteMap,payload:{ready:true,candidates,signature:'sig-1',gameOutcomes:{g1:outcome('g1'),g2:outcome('g2')}},
  gameQuotes:{g1:gameQuote({groups:['h2h'],homeML:150,awayML:150}),g2:null}};
}
(async()=>{
 // Chosen games: only the selected game is sent to full-game quote loading and to the search.
 {
  const root=host(),f=fixture(),loaded=[],providerCalls=[],picks=[];
  const view=ui.create({root,now:()=>now,signedIn:()=>true,quickSlip:{add:pick=>picks.push(pick)},
   getCandidates:async opts=>{providerCalls.push(opts);return f.payload;},
   preparePropQuotes:async()=>{},
   getMainQuote:c=>f.quoteMap.get(c.key)||null,
   loadGameMarket:async game=>{loaded.push(game.id);return f.gameQuotes[game.id]||null;}});
  assert.match(root.innerHTML,/Find best slip/);assert.match(root.innerHTML,/Uncalibrated research · not proven picks/);
  await view.loadGames();
  assert.deepEqual(view.getState().games.map(g=>g.id),['g1','g2']);
  view.setGameMode('chosen');view.toggleGame('g1',true);view.setCount(2);view.setStake('25');
  const result=await view.generate();
  assert.equal(result.available,true,result.reason);
  assert.deepEqual(loaded,['g1']);
  assert(result.legs.every(leg=>leg.gameId==='g1'));
  assert.equal(result.legs.length,2);
  assert.equal(result.stake,25);assert.equal(result.payout,125);assert.ok(Math.abs(result.expectedProfit-32.29166666666667)<1e-9);
  assert.match(root.innerHTML,/Stake:<\/strong> \$25\.00/);assert.match(root.innerHTML,/Payout:<\/strong> \$125\.00/);
  assert.match(root.innerHTML,/Expected profit:<\/strong> \+\$32\.29/);assert.match(root.innerHTML,/Joint win chance \(money math\):<\/strong> 45\.8%/);
  assert.match(root.innerHTML,/Raw model joint chance:<\/strong> 50\.0%/);
  assert.match(root.innerHTML,/model chance 60\.0%/);assert.match(root.innerHTML,/money-math chance 55\.0%/);
  assert.match(root.innerHTML,/no-vig market 50\.0%/);
  assert.match(root.innerHTML,/Same-game expected profit multiplies single-leg prices; real sportsbook same-game parlay prices differ\./);
  assert.match(root.innerHTML,/Hard Rock main \+150/);assert.match(root.innerHTML,/H1 moneyline/);assert.match(root.innerHTML,/OVER 14\.5 points/);
  assert.match(root.innerHTML,/Uncalibrated research · not proven picks/);
  assert.match(root.innerHTML,/Same-game legs are counted jointly/);
  assert.equal(view.add(),true);assert.equal(picks.length,2);
  assert.equal(picks[0].researchMethod,'nba-cross-market-best-slip');assert.equal(picks[0].parlayType,'cross_market');
  view.destroy();assert.deepEqual(root.listeners,{});
 }
 // Stale/missing quotes are blocked and the reasons are shown, not filled with replacements.
 {
  const root=host(),f=fixture(),loaded=[];
  const view=ui.create({root,now:()=>now,signedIn:()=>true,
   getCandidates:async()=>f.payload,preparePropQuotes:async()=>{},
   getMainQuote:()=>null,loadGameMarket:async game=>{loaded.push(game.id);return null;}});
  const result=await view.generate();
  assert.equal(result.available,false);assert.equal(result.legs.length,0);
  assert.deepEqual(loaded,['g1','g2']);
  assert.match(result.reason,/No qualified player props or fresh Hard Rock main full-game markets/);
  assert.match(root.innerHTML,/Fresh Hard Rock main-line quote is required/);
  assert.match(root.innerHTML,/Fresh Hard Rock main game markets are required/);
  assert.match(root.innerHTML,/Left out and why/);
  view.destroy();
 }
 // Stale full-game snapshot leaves game markets out but valid player props still form the slip.
 {
  const root=host(),f=fixture();
  const view=ui.create({root,now:()=>now,signedIn:()=>true,
   getCandidates:async()=>f.payload,preparePropQuotes:async()=>{},
   getMainQuote:c=>f.quoteMap.get(c.key)||null,
   loadGameMarket:async()=>({market:{homeML:150,awayML:150},groups:['h2h'],observedAt:new Date(now-16*60000).toISOString()})});
  view.setCount(2);
  const result=await view.generate();
  assert.equal(result.available,true,result.reason);assert(result.legs.every(leg=>leg.legType==='prop'));
  assert.match(root.innerHTML,/Fresh Hard Rock main game markets are required/);
  view.destroy();
 }
 // Sign-in and NFL availability are explained without pulling public odds or simulating.
 {
  const root=host(),f=fixture();let calls=0;
  let view=ui.create({root,now:()=>now,signedIn:()=>false,getCandidates:async()=>{calls++;return f.payload;},
   getMainQuote:()=>null,loadGameMarket:async()=>null});
  const signedOut=await view.generate();
  assert.equal(signedOut,null);assert.equal(calls,0);
  assert.match(root.innerHTML,/Sign in with your simulator account/);
  view.destroy();
  const root2=host();
  view=ui.create({root:root2,now:()=>now,signedIn:()=>true,getCandidates:async opts=>{calls++;return opts?.sport==='NFL'?{ready:false,reason:'NFL combined slips are on the NFL page (index.html).'}:f.payload;}});
  view.setSport('NFL');
  await Promise.resolve();await Promise.resolve();
  assert.match(root2.innerHTML,/NFL combined slips are on the NFL page/);
  const nfl=await view.generate();assert.match(String(nfl),/NFL combined slips are on the NFL page/);assert.match(String(view.getState().result),/NFL combined slips are on the NFL page/);
  assert(calls>=1);view.destroy();
 }
 console.log('Cross-market best slip UI: chosen games, leg count, conservative money math labels, same-game price note, stale/missing quote blocking, NFL message and Quick Slip PASS');
})().catch(error=>{console.error(error);process.exit(1)});
