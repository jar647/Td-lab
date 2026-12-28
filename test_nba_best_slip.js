'use strict';
const assert=require('node:assert/strict');
const api=require('./cross_market_best_slip.js');
const now=Date.parse('2026-12-01T20:00:00Z');
const stamp=new Date(now-60000).toISOString();
const near=(actual,expected,message)=>assert(Math.abs(actual-expected)<1e-12,message||(actual+' != '+expected));
const gameDate=gameId=>new Date(now+(3+Number(String(gameId).replace(/\D/g,'')))*3600000).toISOString();
function prop(id,gameId,options={}){
 const n=String(gameId).replace(/\D/g,'');const home='H'+n,away='A'+n,wins=options.wins??600,line=options.line??14.5,market=options.market??'points';
 const samples=Array.from({length:1000},(_,i)=>(options.winAt?options.winAt(i):i<wins)?20:10);
 const game={id:gameId,home,away,date:gameDate(gameId),status:'STATUS_SCHEDULED'};
 const inputTimes={games:stamp,injuries:stamp,rosters:stamp};
 return {key:id+'|'+market,playerId:id,name:'Player '+id,gameId,game,team:away,opponent:home,market,side:'over',
  eligible:true,reviewRequired:false,score:90,line,samples,outcomeSetId:'batch-'+gameId,inputTimes,
  roleEvidence:{playerId:id,team:away,eligible:true,roleStatus:'SUPPORTED',status:'ACTIVE',projectedMinutes:30,
   minutesLow:29,minutesHigh:31,historyGames:10,holdReasons:[],inputTimes:{...inputTimes}}};
}
function quoteFor(candidate,options={}){
 return {line_type:options.line_type??'main',bookmaker:options.bookmaker??'hardrockbet',
  line:options.line??candidate.line,american_odds:options.american_odds??100,
  display_selection:'Over '+candidate.line,observed_at:options.observed_at??stamp,
  commence_time:options.commence_time??candidate.game.date,side:'over'};
}
function outcomes(gameId,options={}){
 const home=[],away=[];
 const homeWins=options.homeWins??600,overWins=options.overWins??600;
 for(let i=0;i<1000;i++){
  if(i<homeWins){home.push(115);away.push(105);}
  else{home.push(100);away.push(112);}
 }
 if(overWins!==homeWins)return {gameId,outcomeSetId:options.outcomeSetId??'batch-'+gameId,home,away,
  homeTeam:'H'+String(gameId).replace(/\D/g,''),awayTeam:'A'+String(gameId).replace(/\D/g,''),date:gameDate(gameId),status:'STATUS_SCHEDULED',inputTimes:{games:stamp,injuries:stamp,rosters:stamp}};
 return {gameId,outcomeSetId:options.outcomeSetId??'batch-'+gameId,home,away,
  homeTeam:'H'+String(gameId).replace(/\D/g,''),awayTeam:'A'+String(gameId).replace(/\D/g,''),date:gameDate(gameId),status:'STATUS_SCHEDULED',inputTimes:{games:stamp,injuries:stamp,rosters:stamp}};
}
function gameQuote(options={}){
 const groups=options.groups??['h2h','spreads','totals'];
 const market={};
 if(groups.includes('h2h')){market.homeML=options.homeML??100;market.awayML=options.awayML??100;}
 if(groups.includes('spreads')){market.homeSpread=options.homeSpread??-3.5;market.homeATS=options.homeATS??100;market.awayATS=options.awayATS??100;}
 if(groups.includes('totals')){market.total=options.total??215.5;market.over=options.over??100;market.under=options.under??100;}
 return {market,groups,observedAt:options.observedAt??stamp,expiresAt:options.expiresAt??now+600000,reason:options.reason??null};
}
function setup(specs){
 const quotes=new Map(),rows=specs.props.map(s=>{const c=prop(s.id,s.game,s);quotes.set(c.key,quoteFor(c,s));return c;});
 return {rows,quotes,gameOutcomes:Object.fromEntries(specs.games.map(g=>[g.gameId,outcomes(g.gameId,g)])),
  gameQuotes:Object.fromEntries(specs.games.map(g=>[g.gameId,g.quote===undefined?null:g.quote]))};
}
function generate(fixture,options={}){
 return api.generate({propCandidates:fixture.rows,gameOutcomes:fixture.gameOutcomes,gameQuotes:fixture.gameQuotes,
  getMainQuote:c=>fixture.quotes.get(c.key)||null,gameIds:options.gameIds||['g1','g2','g3'],
  count:options.count??3,stake:options.stake??25,now:options.now??now,sport:options.sport??'NBA'});
}

// Mixed prop + full-game legs in the same game use shared draws, not a product.
{
 const fixture=setup({props:[{id:'a',game:'g1'},{id:'b',game:'g2'},{id:'c',game:'g3',american_odds:600}],
  games:[{gameId:'g1',quote:gameQuote({groups:['h2h']})},{gameId:'g2',quote:null},{gameId:'g3',quote:null}]});
 const result=generate(fixture,{gameIds:['g1','g2'],count:3,stake:25});
 assert.equal(result.available,true,result.reason);
 assert.equal(result.legs.length,3);
 assert(!result.legs.some(leg=>leg.gameId==='g3'),'chosen games filter excludes other games');
 assert.equal(result.legs.filter(leg=>leg.legType==='game').length,1);
 const gameLeg=result.legs.find(leg=>leg.legType==='game');
 assert.equal(gameLeg.key,'game|g1|homeML');assert.equal(gameLeg.price,100);assert.equal(gameLeg.selection,'H1 moneyline');
 near(gameLeg.modelChance,.6);
 // g1 prop and homeML win together in 600/1000 draws; g2 prop wins 600/1000 separately.
 near(result.jointFrequency,.6*.6);
 near(result.nonLossFrequency,.6*.6);
 near(result.totalDecimal,8);
 assert.equal(result.americanOdds,700);
 near(result.payout,25*8);
 near(result.expectedProfit,25*(.36*8-1));
 near(result.expectedProfitPerUnit,.36*8-1);
 assert.equal(result.stake,25);assert.equal(result.calibrated,false);assert.equal(result.play,false);assert.equal(result.researchOnly,true);
 assert.match(result.reason,/maximum model expected profit/);assert.match(result.limits.join(' '),/Uncalibrated model chances/);
 assert.match(result.limits.join(' '),/not proven picks/);
 const group=result.gameGroups.find(g=>g.gameId==='g1');
 assert.equal(group.legs,2);assert.equal(group.allWinCount,600);assert.equal(group.pushOnlyCount,0);
 near(group.allWinFrequency,.6,'same-game prop + moneyline joint is counted from aligned draws');
 assert.equal(result.sameGameGroups,1);assert.equal(result.independentGames,true);
}
// Same-game pair beats two independent games at equal leg count and prices.
{
 const fixture=setup({props:[{id:'a',game:'g1'},{id:'b',game:'g2'}],
  games:[{gameId:'g1',quote:gameQuote({groups:['h2h']})}]});
 const result=generate(fixture,{gameIds:['g1','g2'],count:2,stake:10});
 assert.equal(result.available,true,result.reason);assert.equal(result.legs.length,2);
 assert(result.legs.every(leg=>leg.gameId==='g1'));
 near(result.jointFrequency,.6);near(result.expectedProfitPerUnit,.6*4-1);
 assert.notEqual(result.jointFrequency,.36);
}
// Leg count controls the search result.
{
 const fixture=setup({props:[{id:'a',game:'g1'},{id:'b',game:'g2'},{id:'c',game:'g3'}],games:[]});
 const two=generate(fixture,{gameIds:['g1','g2','g3'],count:2,stake:10});
 const three=generate(fixture,{gameIds:['g1','g2','g3'],count:3,stake:10});
 assert.equal(two.legs.length,2);assert.equal(three.legs.length,3);
 near(two.jointFrequency,.36);near(three.jointFrequency,.36*.6);
}
// Moneyline, spread and total are all included from fresh Hard Rock main lines.
{
 const fixture=setup({props:[],
  games:[{gameId:'g1',quote:gameQuote({groups:['h2h'],homeML:150,awayML:150})},
   {gameId:'g2',quote:gameQuote({groups:['spreads'],homeATS:150,awayATS:150,homeSpread:-3.5})},
   {gameId:'g3',quote:gameQuote({groups:['totals'],over:150,under:150,total:215.5})}]});
 const result=generate(fixture,{gameIds:['g1','g2','g3'],count:3,stake:10});
 assert.equal(result.available,true,result.reason);
 assert.deepEqual(new Set(result.legs.map(leg=>leg.market)),new Set(['moneyline','spread','total']));
 assert(result.legs.some(leg=>leg.selection==='H1 moneyline'));
 assert(result.legs.some(leg=>leg.selection==='H2 -3.5'));
 assert(result.legs.some(leg=>leg.selection==='Over 215.5'));
}
// Stale, missing, alternate and pre-start quotes are blocked.
{
 const staleProps=setup({props:[{id:'a',game:'g1',observed_at:new Date(now-16*60000).toISOString()}],games:[]});
 let result=generate(staleProps,{gameIds:['g1'],count:2,stake:10});
 assert.equal(result.available,false);assert.equal(result.legs.length,0);
 assert(result.exclusions.some(row=>/Fresh Hard Rock main-line quote/.test(row.reason)));
 const missing=setup({props:[{id:'a',game:'g1'}],games:[]});missing.quotes.clear();
 result=generate(missing,{gameIds:['g1'],count:2,stake:10});
 assert.equal(result.available,false);assert.equal(result.legs.length,0);
 const alternate=setup({props:[{id:'a',game:'g1',line_type:'alternate'}],games:[]});
 result=generate(alternate,{gameIds:['g1'],count:2,stake:10});
 assert.equal(result.available,false);assert.equal(result.legs.length,0);
 const moved=setup({props:[{id:'a',game:'g1',commence_time:new Date(now-1000).toISOString()}],games:[]});
 result=generate(moved,{gameIds:['g1'],count:2,stake:10});
 assert.equal(result.available,false);assert.equal(result.legs.length,0);
 const staleGame=setup({props:[{id:'a',game:'g1'},{id:'b',game:'g2'}],
  games:[{gameId:'g1',quote:gameQuote({observedAt:new Date(now-16*60000).toISOString()})},{gameId:'g2',quote:null}]});
 result=generate(staleGame,{gameIds:['g1','g2'],count:2,stake:10});
 assert.equal(result.available,true,'valid props remain usable when a full-game quote is stale');
 assert(result.legs.every(leg=>leg.legType==='prop'),'stale full-game markets are left out');
 assert(result.exclusions.some(row=>row.key==='game|g1'&&/Fresh Hard Rock main game markets/.test(row.reason)));
 const missingGame=setup({props:[{id:'a',game:'g1'},{id:'b',game:'g2'}],
  games:[{gameId:'g1',quote:null},{gameId:'g2',quote:null}]});
 result=generate(missingGame,{gameIds:['g1','g2'],count:2,stake:10});
 assert.equal(result.available,true);assert(result.legs.every(leg=>leg.legType==='prop'));
 const oneSide=setup({props:[{id:'a',game:'g1'},{id:'b',game:'g2'}],
  games:[{gameId:'g1',quote:{market:{homeML:100},groups:['h2h'],observedAt:stamp}},{gameId:'g2',quote:null}]});
 result=generate(oneSide,{gameIds:['g1','g2'],count:2,stake:10});
 assert.equal(result.available,true);assert(result.legs.every(leg=>leg.legType==='prop'),'unpaired or ambiguous main quotes are not used');
}
// Misaligned prop and game simulation batches are never combined as same-game legs.
{
 const fixture=setup({props:[{id:'a',game:'g1'}],games:[{gameId:'g1',quote:gameQuote({groups:['h2h']})}]});
 fixture.gameOutcomes.g1=outcomes('g1',{outcomeSetId:'different-batch'});
 const result=generate(fixture,{gameIds:['g1'],count:2,stake:10});
 assert.equal(result.available,false,'misaligned same-game bids cannot form a complete ticket');
 assert.equal(result.legs.length,1);
}
// NFL is supported (tested with shared score draws in test_nfl_combined_slips.js);
// an empty NFL pool and an unsupported sport are both blocked clearly.
{
 const nfl=api.generate({sport:'NFL',propCandidates:[],gameOutcomes:{},gameQuotes:{},gameIds:['x'],count:2,stake:10,now});
 assert.equal(nfl.available,false);assert.equal(nfl.sport,'NFL');
 assert.match(nfl.reason,/No qualified player props or fresh Hard Rock main full-game markets/);
 const other=api.generate({sport:'MLB',propCandidates:[],gameOutcomes:{},gameQuotes:{},gameIds:['x'],count:2,stake:10,now});
 assert.equal(other.available,false);assert.match(other.reason,/not available for MLB/);
}
console.log('Cross-market best slip: chosen games, leg count, stake math, same-game joint counting, mixed prop + game legs, full-game markets and stale/missing/ambiguous quote blocking PASS');
