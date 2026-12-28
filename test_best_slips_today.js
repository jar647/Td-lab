'use strict';
const assert=require('node:assert/strict');
const api=require('./cross_market_best_slip.js');
const now=Date.parse('2026-12-01T20:00:00Z');
const stamp=new Date(now-60000).toISOString();
const near=(actual,expected,message)=>assert(Math.abs(actual-expected)<1e-12,message||(actual+' != '+expected));
const gameIds=['g1','g2','g3','g4'];
const gameDate=gameId=>new Date(now+(3+Number(String(gameId).replace(/\D/g,'')))*3600000).toISOString();
function prop(id,gameId,options={}){
 const n=String(gameId).replace(/\D/g,''),home='H'+n,away='A'+n,wins=options.wins??600,line=options.line??14.5,market=options.market??'points';
 const samples=Array.from({length:1000},(_,i)=>(i<500||(i>=600&&i<700))?20:10);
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
function outcome(gameId,options={}){
 const n=String(gameId).replace(/\D/g,''),home=[],away=[],homeWins=options.homeWins??600;
 for(let i=0;i<1000;i++){if(i<homeWins){home.push(115);away.push(105);}else{home.push(100);away.push(112);}}
 return {gameId,outcomeSetId:'batch-'+gameId,home,away,homeTeam:'H'+n,awayTeam:'A'+n,date:gameDate(gameId),
  status:'STATUS_SCHEDULED',inputTimes:{games:stamp,injuries:stamp,rosters:stamp}};
}
function gameQuote(options={}){
 return {market:{homeML:options.homeML??150,awayML:options.awayML??150},
  groups:['h2h'],observedAt:options.observedAt??stamp,expiresAt:now+600000,reason:null};
}
function fixture(){
 const candidates=gameIds.map(id=>prop('p'+id.slice(1),id));
 const quoteMap=new Map(candidates.map(candidate=>[candidate.key,quoteFor(candidate)]));
 const gameOutcomes={},gameQuotes={};
 for(const id of gameIds){gameOutcomes[id]=outcome(id);gameQuotes[id]=gameQuote();}
 return {candidates,quoteMap,gameOutcomes,gameQuotes,input:()=>({sport:'NBA',stake:10,now,gameIds:[...gameIds],
  propCandidates:candidates,gameOutcomes,gameQuotes,getMainQuote:candidate=>quoteMap.get(candidate.key)||null})};
}
{
 // Home selection: short, medium and long slips are distinct leg counts from one exact-profit pool.
 const f=fixture();
 const result=api.generateToday(f.input());
 assert.equal(result.available,true,result.reason);
 assert.deepEqual(result.slips.map(slip=>slip.legs.length),[2,3,4]);
 assert.deepEqual(result.slips.map(slip=>slip.label),['Short slip','Medium slip','Long slip']);
 assert.equal(result.slips.filter(slip=>slip.highestExpectedProfit).length,1);
 const top=result.slips.find(slip=>slip.highestExpectedProfit);
 assert.equal(top.expectedProfitPerUnit,Math.max(...result.slips.map(slip=>slip.expectedProfitPerUnit)));
 assert.equal(new Set(result.slips.map(slip=>slip.legs.map(leg=>leg.key).sort().join('|'))).size,3,'Slips must not be copies');
 for(const slip of result.slips){
  assert.equal(slip.available,true);
  assert.equal(slip.legs.length,slip.requested);
  assert.equal(slip.stake,10);
  assert.equal(slip.payout,10*slip.totalDecimal);
  assert(Number.isFinite(slip.jointWinProbability)&&slip.jointWinProbability>0);
  near(slip.expectedProfitPerUnit,slip.jointWinProbability*slip.totalDecimal-1);
  near(slip.expectedProfit,10*slip.expectedProfitPerUnit);
  for(const leg of slip.legs){
   assert(leg.price>=100||leg.price<=-100);
   assert(leg.market&&leg.marketLabel&&Number.isFinite(leg.modelChance));
  }
 }
 const short=result.slips[0];
 const conservativeSameGame=.5*(.55/.6);
 near(short.totalDecimal,5);near(short.payout,50);
 near(short.expectedProfit,10*(conservativeSameGame*5-1));near(short.expectedProfitPerUnit,conservativeSameGame*5-1);
 near(short.jointWinProbability,conservativeSameGame);near(short.modelJointWinProbability,0.5);
 assert(short.legs.some(leg=>leg.legType==='game'&&Math.abs(leg.moneyChance-.55)<1e-12&&Math.abs(leg.modelChance-.6)<1e-12));
 assert(short.limits.some(line=>/conservative chance/.test(line)));
 assert(result.slips.some(slip=>slip.legs.some(leg=>leg.legType==='game')),'Full-game main lines must be in the same pool');
 assert(result.slips.some(slip=>slip.legs.some(leg=>leg.legType==='prop')),'Player props must be in the same pool');
 assert(result.slips.some(slip=>slip.gameGroups.some(group=>group.legs>1)),'Same-game legs must be counted jointly');
 assert.equal(result.calibrated,false);assert.equal(result.researchOnly,true);
 assert(result.limits.some(line=>/Uncalibrated model chances/.test(line)));
}
{
 // Chosen games restrict every suggested slip.
 const f=fixture(),input=f.input();input.gameIds=['g1','g2'];
 const result=api.generateToday(input);
 assert.equal(result.available,true,result.reason);
 assert(result.slips.length>=2);
 for(const slip of result.slips)for(const leg of slip.legs)assert(['g1','g2'].includes(leg.gameId));
}
{
 // Stale prop quote is blocked; valid fresh legs can still form slips and the reason is visible.
 const f=fixture();
 f.quoteMap.set('p3|points',quoteFor(f.candidates.find(c=>c.key==='p3|points'),{observed_at:new Date(now-16*60000).toISOString()}));
 const result=api.generateToday(f.input());
 assert.equal(result.available,true,result.reason);
 assert(!result.slips.some(slip=>slip.legs.some(leg=>leg.key==='p3|points')),'Stale prop must not enter any slip');
 assert(result.exclusions.some(row=>row.reason==='Fresh Hard Rock main-line quote is required.'&&/Player p3/.test(row.name)));
}
{
 // Missing or stale full-game snapshot leaves game markets out rather than assuming independence.
 const f=fixture();
 f.gameQuotes.g2=gameQuote({observedAt:new Date(now-16*60000).toISOString()});
 delete f.gameQuotes.g3;
 const result=api.generateToday(f.input());
 assert.equal(result.available,true,result.reason);
 assert(!result.slips.some(slip=>slip.legs.some(leg=>leg.legType==='game'&&['g2','g3'].includes(leg.gameId))),'Stale or missing game markets must be excluded');
 assert(result.exclusions.filter(row=>row.reason==='Fresh Hard Rock main game markets are required.').length>=2);
}
{
 // If every quote is stale or missing, no slip is shown.
 const f=fixture();
 const input=f.input();input.getMainQuote=()=>null;input.gameQuotes={};
 const result=api.generateToday(input);
 assert.equal(result.available,false);assert.equal(result.slips.length,0);
 assert.match(result.reason,/No qualified player props or fresh Hard Rock main full-game markets/);
 assert(result.exclusions.some(row=>/Fresh Hard Rock main-line quote is required/.test(row.reason)));
 assert(result.exclusions.some(row=>/Fresh Hard Rock main game markets are required/.test(row.reason)));
}
{
 // An unsupported sport stays out of combined slips with a clear reason.
 const result=api.generateToday({sport:'MLB',stake:10,now});
 assert.equal(result.available,false);assert.equal(result.slips.length,0);
 assert.match(result.reason,/not available for MLB/);
}
console.log('Best slips today core: short/medium/top selection, distinct slips, chosen games, stake math, same-game joint counting, conservative full-game money math, mixed prop + game legs and stale/missing quote blocking PASS');
