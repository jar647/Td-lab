/* Cross-market best-slip search on one aligned game simulation.
 * Adds full-game main-line markets (moneyline, spread, total) to the same
 * qualified player-prop pool and reuses the exact expected-profit search.
 * Supports NBA and NFL separately; sports are never mixed in one slip.
 * Research only: model chances are uncalibrated and pushes are not credited. */
(function(root,factory){
 const common=typeof module==='object'&&module.exports;
 const api=factory(common?require('./nba_parlay.js'):root.PropShopNBAParlay,common?require('./market_odds.js'):root.CookItUpPricing);
 if(common)module.exports=api;root.PropShopCrossMarketBestSlip=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(parlay,pricing){
 'use strict';
 const MIN_SAMPLES=1000,MAX_SAMPLES=100000,QUOTE_AGE_MS=900000;
 const NFL_FULL_GAME_PAUSED_REASON='Full-game legs paused until the score model is closer.';
 const MAX_GAME_EDGE_CREDIT=0.05;
 const NESTED_IMPLICATION_THRESHOLD=0.95;
 const SAME_GAME_PRICE_NOTE='Same-game expected profit multiplies single-leg prices; real sportsbook same-game parlay prices differ.';
 const SPORTS=['NBA','NFL'];
 const finite=value=>typeof value==='number'&&Number.isFinite(value);
 const validPrice=value=>Number.isSafeInteger(value)&&Math.abs(value)>=100&&Math.abs(value)<=100000;
 const validLine=(value,min,max)=>finite(value)&&Number.isInteger(value*2)&&value>=min&&value<=max;
 const time=value=>typeof value==='string'&&/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)?Date.parse(value):NaN;
 const id=value=>typeof value==='string'&&value.trim()?value.trim():Number.isSafeInteger(value)&&value>=0?String(value):null;
 const priceOf=value=>pricing?.quote?pricing.quote(value):null;
 const noVigChance=(american,otherAmerican)=>{
  const price=priceOf(american),other=priceOf(otherAmerican);
  if(!price||!other)return null;
  const sum=price.implied+other.implied;
  return sum>0?price.implied/sum:null;
 };
 const conservativeGameChance=(modelChance,marketChance)=>{
  if(!finite(modelChance))return null;
  if(!finite(marketChance))return modelChance;
  return Math.min(modelChance,marketChance+MAX_GAME_EDGE_CREDIT);
 };
 const americanFromDecimal=decimal=>{
  if(!(decimal>1)||!Number.isFinite(decimal))return null;
  return decimal>=2?Math.round((decimal-1)*100):-Math.round(100/(decimal-1));
 };
 const PROP_LABELS={points:'points',rebounds:'rebounds',assists:'assists',threes:'three-pointers',pr:'points + rebounds',pa:'points + assists',ra:'rebounds + assists',pra:'points + rebounds + assists',steals:'steals',blocks:'blocks',stocks:'steals + blocks'};
 const NFL_PROP_LABELS={passYards:'passing yards',passTDs:'passing touchdowns',rushYards:'rushing yards',rushRecYards:'rushing + receiving yards',recYards:'receiving yards',receptions:'receptions'};
 const LIMITS=[
  'Uncalibrated model chances and expected profit only; these are not proven picks or a verified betting edge.',
  'Only fresh Hard Rock main lines are used: one agreed line and price, integer American odds of at least 100, before game start. Alternate lines are excluded.',
  'Same-game player and full-game legs are counted together from the same simulated game draws. Different games are combined under an explicit independence assumption.',
  'NBA and NFL legs are never mixed in one slip; the selected sport sets one player and game-market pool.',
  'Expected profit equals the joint all-win probability times the product of the individual Hard Rock decimal prices minus 1, applied to the entered stake. Player props use the model chance; full-game legs use a conservative chance: the no-vig market chance plus at most 5 percentage points of the model claimed edge, capped at the model raw chance. Pushes and void legs are not credited.',
  'Same-game expected profit multiplies single-leg prices; real sportsbook same-game parlay prices differ. Model chances and the search do not change matchup scores or simulated outcomes.',
  'Nested same-game legs are never combined: if one leg win implies the other leg win at 95% or more, including a team moneyline with that same team spread in either direction, the pair is blocked.',
  'NFL full-game legs (moneyline, spread, total) are paused until the score model is closer. NFL slips use player props only. Published NFL game projections stay on the old model because the measured 5% gate on stored graded games did not pass.'
 ];
 const sportLimits=sport=>sport==='NFL'?[...LIMITS]:LIMITS.filter(line=>!/^NFL combined slips use/.test(line));
 function fail(reason,{sport='NBA',requested=0,stake=null,legs=[],shortfall=requested,exclusions=[]}={}){
  return {available:false,status:'PASS',sport,requested,legs,shortfall,reason,exclusions,
   jointFrequency:null,jointWinProbability:null,nonLossFrequency:null,pushFrequency:null,
   totalDecimal:null,americanOdds:null,stake:finite(stake)?stake:null,payout:null,expectedProfit:null,
   expectedProfitPerUnit:null,gameGroups:[],independentGames:false,calibrated:false,play:false,researchOnly:true,limits:sportLimits(sport)};
 }
 function freshPropQuote(q,candidate,now){
  if(!q||q.line_type!=='main'||!validPrice(q.american_odds))return false;
  if(q.bookmaker!==undefined&&q.bookmaker!=='hardrockbet')return false;
  const observed=time(q.observed_at);
  if(!Number.isFinite(observed)||observed>now||now-observed>QUOTE_AGE_MS)return false;
  if(q.commence_time!==undefined){const start=time(q.commence_time);if(!Number.isFinite(start)||start<=now)return false;}
  const tip=time(candidate?.game?.date);
  return Number.isFinite(tip)&&tip>now&&validLine(q.line,.5,400);
 }
 function freshGameSnapshot(snapshot,game,now){
  if(!snapshot||!snapshot.market||typeof snapshot.market!=='object'||Array.isArray(snapshot.market))return false;
  if(snapshot.groups!==undefined&&(!Array.isArray(snapshot.groups)||!snapshot.groups.length))return false;
  const observed=Date.parse(snapshot.observedAt);
  if(!Number.isFinite(observed)||observed>now||now-observed>QUOTE_AGE_MS)return false;
  if(snapshot.expiresAt!==undefined&&(!Number.isFinite(snapshot.expiresAt)||snapshot.expiresAt<=now))return false;
  const tip=time(game?.date);
  if(!Number.isFinite(tip)||tip<=now||observed>=tip)return false;
  return true;
 }
 function sourceKey(inputTimes){
  if(!inputTimes||typeof inputTimes!=='object')return null;
  const stamps={};
  for(const key of ['games','injuries','rosters']){
   const stamp=time(inputTimes[key]);
   if(!Number.isFinite(stamp))return null;
   stamps[key]=stamp;
  }
  return JSON.stringify(stamps);
 }
 function prepareProps(propCandidates,{getMainQuote,gameIds,now,exclude}){
  const prepared=[],keys=new Set();
  for(const original of Array.isArray(propCandidates)?propCandidates:[]){
   const gameId=id(original?.gameId??original?.game?.id);
   if(!gameId||!gameIds.has(gameId))continue;
   const q=getMainQuote?.(original);
   if(!freshPropQuote(q,original,now)){exclude(original,'Fresh Hard Rock main-line quote is required.');continue;}
   const raw={...original,line:Number(q.line),mainOdds:q.american_odds,mainLine:Number(q.line)};
   let p=null;
   try{p=parlay.prepare(raw,now,reason=>exclude(original,reason));}catch(_){exclude(original,'Supported player, role or source evidence is unavailable.');continue;}
   if(!p)continue;
   if(keys.has(p.key))continue;
   const lineIssue=parlay.draftLineIssue(p.market,p.raw.line,p.probability);
   if(lineIssue){exclude(original,lineIssue);continue;}
   const price=priceOf(q.american_odds);
   if(!price){exclude(original,'Invalid Hard Rock main-line price.');continue;}
   const need=(1-(p.settlement.pushFrequency||0))/price.decimal;
   if(!(p.probability>need)){exclude(original,'Model chance is not above the Hard Rock main-line price chance.');continue;}
   keys.add(p.key);
   p.moneyProbability=p.probability;p.marketChance=null;
   p.decimalOdds=price.decimal;p.actualPrice=true;p.legType='prop';p.sport='NBA';
   p.marketKey=p.market;p.marketLabel=PROP_LABELS[p.market]||String(p.raw.market||'player prop');
   p.line=Number(p.raw.line);p.side=String(p.raw.side||'over').toLowerCase();
   p.selectionLabel=(p.side==='under'?'UNDER ':'OVER ')+p.line+' '+p.marketLabel;
   p.gameLabel=String(p.raw.game.away)+' @ '+String(p.raw.game.home);
   p.displayName=String(p.raw.name);p.quote={american:price.american,decimal:price.decimal,implied:price.implied,observedAt:q.observed_at,line:Number(q.line)};
   prepared.push(p);
  }
  return prepared;
 }
 function prepareNFLProps(propCandidates,{getMainQuote,gameIds,now,exclude}){
  const prepared=[],keys=new Set();
  for(const original of Array.isArray(propCandidates)?propCandidates:[]){
   if(!original||typeof original!=='object')continue;
   const fixture=original.fixture&&typeof original.fixture==='object'?original.fixture:null;
   const gameId=id(original.gameId??original.game?.id??fixture?.game_id??fixture?.id);
   if(!gameId||!gameIds.has(gameId))continue;
   const market=String(original.market||'');
   const pRecord=original.p&&typeof original.p==='object'?original.p:{};
   const playerId=id(original.playerId??pRecord.player_id);
   const name=String(original.name||pRecord.player||'').trim();
   if(!NFL_PROP_LABELS[market]){
    exclude(original,market==='anytime_td'
     ?'Anytime TD is not settled from the shared NFL game draws. Only passing, rushing, receiving yards, receptions and passing touchdowns are settled from the shared draws.'
     :'This NFL market is not settled from the shared NFL game draws. Only passing, rushing, receiving yards, receptions and passing touchdowns are supported.');
    continue;
   }
   const game=original.game&&typeof original.game==='object'&&original.game.id!==undefined
    ?{id:String(original.game.id),home:String(original.game.home||''),away:String(original.game.away||''),date:original.game.date,status:original.game.status||'STATUS_SCHEDULED'}
    :fixture?{id:gameId,home:String(fixture.home||''),away:String(fixture.away||''),date:fixture.date??fixture.kickoff_at,status:fixture.status||'STATUS_SCHEDULED'}:null;
   if(!game||!game.home||!game.away||game.home===game.away||!Number.isFinite(time(game.date))||time(game.date)<=now){
    exclude(original,'The fixture is not a supported upcoming game.');continue;
   }
   if(!playerId||!name||!pRecord||typeof pRecord!=='object'){
    exclude(original,'The NFL player identity could not be verified.');continue;
   }
   const samples=original.samples;
   if(!Array.isArray(samples)||samples.length<MIN_SAMPLES||samples.length>MAX_SAMPLES||
      samples.some(value=>!Number.isSafeInteger(value)||value<0)){
    exclude(original,original.unavailableReason||'Aligned shared-draw outcomes are unavailable for this leg, so it cannot be settled from the simulation.');continue;
   }
   const outcomeSetId=id(original.outcomeSetId),sourceStamp=sourceKey(original.inputTimes);
   if(!outcomeSetId||!sourceStamp){
    exclude(original,'The shared draw batch identity or input timestamps are missing.');continue;
   }
   const q=getMainQuote?.(original);
   if(!freshPropQuote(q,{game},now)){exclude(original,'Fresh Hard Rock main-line quote is required.');continue;}
   const price=priceOf(q.american_odds);
   if(!price){exclude(original,'Invalid Hard Rock main-line price.');continue;}
   const line=Number(q.line),side=String(original.side||'over').toLowerCase()==='under'||String(q.side||'').toLowerCase()==='under'?'under':'over';
   const count=samples.length;
   const win=new Uint8Array(count),nonLoss=new Uint8Array(count);
   const winBits=new Uint32Array(Math.ceil(count/32)),nonLossBits=new Uint32Array(winBits.length);
   let wins=0,pushes=0;
   for(let i=0;i<count;i++){
    const value=samples[i];
    const won=side==='under'?value<line:value>line,notLost=side==='under'?value<=line:value>=line;
    if(won){wins++;win[i]=1;winBits[i>>>5]|=1<<(i&31);}
    else if(value===line)pushes++;
    if(notLost){nonLoss[i]=1;nonLossBits[i>>>5]|=1<<(i&31);}
   }
   if(!wins){exclude(original,'No simulated winning outcomes at this main line.');continue;}
   const winFrequency=wins/count,pushFrequency=pushes/count;
   const need=(1-pushFrequency)/price.decimal;
   if(!(winFrequency>need)){exclude(original,'Model chance is not above the Hard Rock main-line price chance.');continue;}
   const key=String(original.key||[gameId,playerId,market,side].join('|'));
   if(keys.has(key))continue;
   keys.add(key);
   const raw={...original,game,line,mainOdds:q.american_odds,mainLine:line,side,name,team:String(original.team||pRecord.team||'')};
   prepared.push({
    key,gameId,playerId,legType:'prop',sport:'NFL',market,marketKey:market,line,side,
    marketLabel:NFL_PROP_LABELS[market],
    selectionLabel:(side==='under'?'UNDER ':'OVER ')+line+' '+NFL_PROP_LABELS[market],
    gameLabel:game.away+' @ '+game.home,displayName:name,
    raw,fixture:JSON.stringify([game.home,game.away,time(game.date)]),source:sourceStamp,set:outcomeSetId,
    win,nonLoss,winBits,nonLossBits,probability:winFrequency,moneyProbability:winFrequency,marketChance:null,
    settlement:{available:true,count,wins,pushes,losses:count-wins-pushes,winFrequency,pushFrequency,lossFrequency:(count-wins-pushes)/count},
    components:{matchup:0,stability:0,consistency:0,reliability:0},decimalOdds:price.decimal,actualPrice:true,
    quote:{american:price.american,decimal:price.decimal,implied:price.implied,observedAt:q.observed_at,line}
   });
  }
  return prepared;
 }
 function prepareGameLegs(gameOutcomes,gameQuotes,{sport='NBA',gameIds,now,exclude}){
  const prepared=[];
  const outcomesList=Array.isArray(gameOutcomes)?gameOutcomes:Object.entries(gameOutcomes&&typeof gameOutcomes==='object'?gameOutcomes:{}).map(([key,value])=>value&&typeof value==='object'?{...value,gameId:value.gameId??key}:null);
  const quotes=gameQuotes instanceof Map?Object.fromEntries(gameQuotes):gameQuotes&&typeof gameQuotes==='object'?gameQuotes:{};
  for(const source of outcomesList){
   if(!source||typeof source!=='object')continue;
   const gameId=id(source.gameId);
   if(!gameId||!gameIds.has(gameId))continue;
   const home=source.home,away=source.away;
   if(!Array.isArray(home)||!Array.isArray(away)||home.length!==away.length||home.length<MIN_SAMPLES||home.length>MAX_SAMPLES||
      home.some(value=>!Number.isInteger(value)||value<0)||away.some(value=>!Number.isInteger(value)||value<0)){
    exclude({key:'game|'+gameId,name:'Full-game markets',market:'game'},'Aligned full-game score outcomes are unavailable.');continue;
   }
   const homeTeam=String(source.homeTeam||''),awayTeam=String(source.awayTeam||'');
   const date=source.date;
   const game={id:gameId,home:homeTeam,away:awayTeam,date,status:source.status||'STATUS_SCHEDULED'};
   if(!homeTeam||!awayTeam||homeTeam===awayTeam||!Number.isFinite(time(date))||time(date)<=now){
    exclude({key:'game|'+gameId,name:'Full-game markets',market:'game'},'The fixture is not a supported upcoming game.');continue;
   }
   const snapshot=quotes[gameId];
   if(!freshGameSnapshot(snapshot,game,now)){
    exclude({key:'game|'+gameId,name:'Full-game markets',market:'game'},snapshot?.reason||'Fresh Hard Rock main game markets are required.');continue;
   }
   const count=home.length,outcomeSetId=id(source.outcomeSetId);
   if(!outcomeSetId){exclude({key:'game|'+gameId,name:'Full-game markets',market:'game'},'The game simulation batch identity is missing.');continue;}
   const fixture=JSON.stringify([homeTeam,awayTeam,time(date)]);
   const sourceStamp=sourceKey(source.inputTimes);
   const startPrice=snapshot.market;
   const add=(marketKey,market,line,side,american,otherAmerican,label,resultOf,team)=>{
    const price=priceOf(american);
    if(!price){exclude({key:'game|'+gameId+'|'+marketKey,name:label,market},'Missing or invalid Hard Rock main-line price.');return;}
    const win=new Uint8Array(count),nonLoss=new Uint8Array(count);
    const winBits=new Uint32Array(Math.ceil(count/32)),nonLossBits=new Uint32Array(winBits.length);
    let wins=0,pushes=0;
    for(let i=0;i<count;i++){
     const outcome=resultOf(home[i],away[i]);
     if(outcome>0){wins++;win[i]=1;winBits[i>>>5]|=1<<(i&31);nonLoss[i]=1;nonLossBits[i>>>5]|=1<<(i&31);}
     else if(outcome===0){pushes++;nonLoss[i]=1;nonLossBits[i>>>5]|=1<<(i&31);}
    }
    if(!wins){exclude({key:'game|'+gameId+'|'+marketKey,name:label,market},'No simulated winning outcomes at this main line.');return;}
    const winFrequency=wins/count,pushFrequency=pushes/count;
    const marketChance=noVigChance(american,otherAmerican);
    if(!finite(marketChance)){exclude({key:'game|'+gameId+'|'+marketKey,name:label,market},'Fresh two-sided Hard Rock main-line prices are required for the no-vig market chance.');return;}
    const moneyProbability=conservativeGameChance(winFrequency,marketChance);
    const need=(1-pushFrequency)/price.decimal;
    if(!(moneyProbability>need)){exclude({key:'game|'+gameId+'|'+marketKey,name:label,market},'Conservative full-game chance is not above the Hard Rock main-line price chance.');return;}
    const key='game|'+gameId+'|'+marketKey;
    prepared.push({
     key,gameId,playerId:key,legType:'game',sport,market,marketKey,line,side,marketLabel:market,
     selectionLabel:label,gameLabel:awayTeam+' @ '+homeTeam,displayName:label,
     raw:{team:'__game__',name:gameId+'|'+marketKey},fixture,source:sourceStamp,set:outcomeSetId,
     win,nonLoss,winBits,nonLossBits,probability:winFrequency,moneyProbability,marketChance,team:team||null,
     settlement:{available:true,count,wins,pushes,losses:count-wins-pushes,winFrequency,pushFrequency,lossFrequency:(count-wins-pushes)/count},
     components:{matchup:0,stability:0,consistency:0,reliability:0},decimalOdds:price.decimal,actualPrice:true,
     quote:{american:price.american,decimal:price.decimal,implied:price.implied,observedAt:snapshot.observedAt,line}
    });
   };
   if(validPrice(startPrice.homeML)&&validPrice(startPrice.awayML)){
    add('homeML','moneyline',null,'home',startPrice.homeML,startPrice.awayML,homeTeam+' moneyline',(h,a)=>Math.sign(h-a),homeTeam);
    add('awayML','moneyline',null,'away',startPrice.awayML,startPrice.homeML,awayTeam+' moneyline',(h,a)=>Math.sign(a-h),awayTeam);
   }
   if(validLine(startPrice.homeSpread,-40,40)&&validPrice(startPrice.homeATS)&&validPrice(startPrice.awayATS)){
    const spread=startPrice.homeSpread;
    add('homeATS','spread',spread,'home',startPrice.homeATS,startPrice.awayATS,homeTeam+' '+(spread>0?'+':'')+spread,(h,a)=>Math.sign(h-a+spread),homeTeam);
    add('awayATS','spread',-spread,'away',startPrice.awayATS,startPrice.homeATS,awayTeam+' '+(-spread>0?'+':'')+(-spread),(h,a)=>Math.sign(h-a+spread)*-1,awayTeam);
   }
   if(validLine(startPrice.total,0,400)&&validPrice(startPrice.over)&&validPrice(startPrice.under)){
    const total=startPrice.total;
    add('over','total',total,'over',startPrice.over,startPrice.under,'Over '+total,(h,a)=>Math.sign(h+a-total),null);
    add('under','total',total,'under',startPrice.under,startPrice.over,'Under '+total,(h,a)=>Math.sign(total-h-a),null);
   }
  }
  return prepared;
 }
 function sameTeamMoneylineSpread(a,b){
  if(a?.legType!=='game'||b?.legType!=='game'||a.gameId!==b.gameId)return false;
  if(!a.team||!b.team||a.team!==b.team)return false;
  const markets=[a.market,b.market];
  return markets.includes('moneyline')&&markets.includes('spread');
 }
 function isNestedPair(a,b){
  if(!a||!b||a.gameId!==b.gameId)return false;
  if(sameTeamMoneylineSpread(a,b))return true;
  if(!a.winBits||!b.winBits||a.winBits.length!==b.winBits.length)return false;
  if(a.fixture!==b.fixture||a.source!==b.source||!a.set||a.set!==b.set)return false;
  let joint=0;
  for(let i=0;i<a.winBits.length;i++){
   let word=(a.winBits[i]&b.winBits[i])>>>0;
   word=word-((word>>>1)&0x55555555);
   word=(word&0x33333333)+((word>>>2)&0x33333333);
   word=(word+(word>>>4))&0x0f0f0f0f;
   joint+=Math.imul(word,0x01010101)>>>24;
  }
  const winsA=a.settlement?.wins??0,winsB=b.settlement?.wins??0;
  if(!(winsA>0)||!(winsB>0))return false;
  return joint/winsA>=NESTED_IMPLICATION_THRESHOLD||joint/winsB>=NESTED_IMPLICATION_THRESHOLD;
 }
 function preparePool(input={}){
  const now=input.now,sport=SPORTS.includes(input.sport)?input.sport:'NBA';
  const gameIds=new Set((Array.isArray(input.gameIds)?input.gameIds:[]).map(String).filter(Boolean));
  const exclusions=[],excluded=new Set();
  const exclude=(item,reason)=>{
   const key=String(item?.key||[item?.gameId,item?.playerId,item?.market].filter(Boolean).join('|')||'unknown');
   if(excluded.has(key))return;
   excluded.add(key);
   exclusions.push({key,name:String(item?.name||item?.displayName||'Selection'),market:String(item?.market||item?.marketKey||'selection'),
    score:finite(item?.score)?item.score:null,reason});
  };
  if(!finite(now))return {props:[],gameLegs:[],pool:[],exclusions,gameIds,error:'Current simulation time is unavailable.'};
  if(!gameIds.size)return {props:[],gameLegs:[],pool:[],exclusions,gameIds,error:'Select at least one game.'};
  const props=sport==='NFL'
   ?prepareNFLProps(input.propCandidates,{getMainQuote:input.getMainQuote,gameIds,now,exclude})
   :prepareProps(input.propCandidates,{getMainQuote:input.getMainQuote,gameIds,now,exclude});
  // NFL full-game legs stay paused until the calibrated score model is closer
  // to real results. Keep the exclusion visible and keep prop-only slips.
  const gameLegs=sport==='NFL'?[]:prepareGameLegs(input.gameOutcomes,input.gameQuotes,{sport,gameIds,now,exclude});
  if(sport==='NFL')for(const gameId of [...gameIds].sort())exclude({key:'game|'+gameId,name:'Full-game markets',market:'game'},NFL_FULL_GAME_PAUSED_REASON);
  const unique=new Map();
  for(const leg of [...props,...gameLegs])if(!unique.has(leg.key))unique.set(leg.key,leg);
  const pool=[...unique.values()].sort((a,b)=>a.key.localeCompare(b.key));
  return {props,gameLegs,pool,exclusions,gameIds,error:null};
 }
 function displayLeg(p){
  return {key:p.key,legType:p.legType,sport:p.sport||'NBA',gameId:p.gameId,game:p.gameLabel,
   playerId:p.legType==='prop'?p.playerId:null,name:p.displayName,
   market:p.legType==='game'?p.market:(p.marketKey||p.market),marketKey:p.marketKey||p.market,
   marketLabel:p.marketLabel||p.market,side:p.side,line:p.line,selection:p.selectionLabel,
   price:p.quote.american,decimalOdds:p.decimalOdds,modelChance:p.probability,
   moneyChance:finite(p.moneyProbability)?p.moneyProbability:p.probability,
   marketChance:finite(p.marketChance)?p.marketChance:null,
   pushChance:p.settlement.pushFrequency||0,lossChance:p.settlement.lossFrequency||0,
   observedAt:p.quote.observedAt};
 }
 function ticketMetrics(legs){
  const groups=new Map();
  for(const leg of legs){if(!groups.has(leg.gameId))groups.set(leg.gameId,[]);groups.get(leg.gameId).push(leg);}
  const summaries=[];
  for(const [gameId,group] of groups){
   const first=group[0],count=first.win.length;
   if(group.some(leg=>leg.fixture!==first.fixture||leg.source!==first.source||leg.win.length!==count||!leg.set||leg.set!==first.set))
    return {error:'Same-game simulation batches do not align.'};
   let allWin=0,nonLoss=0;
   for(let i=0;i<count;i++){
    let all=true,notLost=true;
    for(const leg of group){if(!leg.win[i])all=false;if(!leg.nonLoss[i])notLost=false;}
    if(all)allWin++;if(notLost)nonLoss++;
   }
   const allWinFrequency=allWin/count,pushOnlyFrequency=(nonLoss-allWin)/count;
   const conservativeScale=group.reduce((value,leg)=>{
    const raw=finite(leg.probability)?leg.probability:0;
    const money=finite(leg.moneyProbability)?leg.moneyProbability:raw;
    return value*(raw>0?money/raw:1);
   },1);
   const conservativeAllWinFrequency=Math.min(1,allWinFrequency*conservativeScale);
   summaries.push({gameId,legs:group.length,count,outcomeSetId:first.set,allWinCount:allWin,nonLossCount:nonLoss,
    pushOnlyCount:nonLoss-allWin,lossCount:count-nonLoss,allWinFrequency,
    conservativeAllWinFrequency,
    nonLossFrequency:nonLoss/count,conservativeNonLossFrequency:Math.min(1,conservativeAllWinFrequency+pushOnlyFrequency),
    pushOnlyFrequency,lossFrequency:1-nonLoss/count,
    keys:group.map(leg=>leg.key)});
  }
  let jointFrequency=1,modelJointFrequency=1,nonLossFrequency=1;
  for(const group of summaries){jointFrequency*=group.conservativeAllWinFrequency;modelJointFrequency*=group.allWinFrequency;nonLossFrequency*=group.conservativeNonLossFrequency;}
  return {gameGroups:summaries,jointFrequency,modelJointFrequency,nonLossFrequency,
   pushFrequency:nonLossFrequency-jointFrequency,lossFrequency:1-nonLossFrequency,
   independentGames:summaries.length>1,sameGameGroups:summaries.filter(group=>group.legs>1).length};
 }
 function finalizeSlip(prepared,requested,stake,best,sport='NBA'){
  const metrics=ticketMetrics(best.group);
  if(metrics.error)return fail(metrics.error,{sport,requested,stake,exclusions:prepared.exclusions});
  const ordered=best.group;
  const totalDecimal=ordered.reduce((value,leg)=>value*leg.decimalOdds,1);
  const americanOdds=americanFromDecimal(totalDecimal);
  const payout=stake*totalDecimal;
  const expectedProfitPerUnit=best.profitProduct-1;
  const expectedProfit=stake*expectedProfitPerUnit;
  const legs=ordered.map(displayLeg);
  const shortfall=requested-ordered.length;
  const complete=shortfall===0;
  const reason=!complete
   ?'Only '+ordered.length+' compatible qualified '+(ordered.length===1?'leg is':'legs are')+' available for '+requested+' requested legs. No filler legs were added and no complete-ticket percentage is supplied.'
   :'Exact search found the maximum model expected profit under the conservative full-game chance rule at fresh Hard Rock main-line prices; ties go to the higher joint all-win chance. Pushes and void legs are not credited.';
  const objective=complete?{expectedProfit:expectedProfitPerUnit,expectedProfitOnStake:expectedProfit,jointWinProbability:metrics.jointFrequency,
   jointFrequency:metrics.jointFrequency,modelJointWinProbability:metrics.modelJointFrequency,score:expectedProfitPerUnit,actualPrices:true,priceSource:'hardrock',
   conservativeFullGameEdgeCredit:MAX_GAME_EDGE_CREDIT,nestedImplicationThreshold:NESTED_IMPLICATION_THRESHOLD,
   definition:'Model expected profit on a 1-unit stake equals the joint all-win probability times the product of actual Hard Rock decimal prices minus 1. Player props use the model chance; full-game legs use a conservative chance: the no-vig market chance plus at most 5 percentage points of the model claimed edge, capped at the model raw chance. Selection is the exact maximum for the qualified pool; ties go to the higher joint all-win probability. Pushes and void legs are not credited.'}:null;
  return {available:complete,status:complete?'READY':'PASS',sport,requested,legs,shortfall,reason,limits:sportLimits(sport),
   exclusions:prepared.exclusions,jointFrequency:complete?metrics.jointFrequency:null,jointWinProbability:complete?metrics.jointFrequency:null,
   modelJointWinProbability:complete?metrics.modelJointFrequency:null,
   nonLossFrequency:complete?metrics.nonLossFrequency:null,pushFrequency:complete?metrics.pushFrequency:null,lossFrequency:complete?metrics.lossFrequency:null,
   totalDecimal:complete?totalDecimal:null,americanOdds:complete?americanOdds:null,stake,payout:complete?payout:null,
   expectedProfit:complete?expectedProfit:null,expectedProfitPerUnit:complete?expectedProfitPerUnit:null,objective,
   gameGroups:complete?metrics.gameGroups:[],independentGames:complete?metrics.independentGames:false,sameGameGroups:complete?metrics.sameGameGroups:0,
   caseCount:complete&&metrics.gameGroups.length?Math.min(...metrics.gameGroups.map(group=>group.count)):null,
   calibrated:false,play:false,researchOnly:true,limits:sportLimits(sport)};
 }
 function generate(input={}){
  const sport=input.sport||'NBA',requested=input.count,stake=Number(input.stake);
  if(!SPORTS.includes(sport))return fail('Cross-market slips are not available for '+sport+'. Supported sports are NBA and NFL.',{sport:String(sport),requested:Number.isInteger(requested)?requested:0,stake:finite(stake)?stake:null});
  if(!Number.isInteger(requested)||requested<2||requested>10)return fail('Choose two to ten legs.',{sport,requested:Number.isInteger(requested)?requested:0,stake:finite(stake)?stake:null});
  if(!finite(stake)||stake<=0||stake>100000)return fail('Enter a stake greater than $0 and no more than $100,000.',{sport,requested,stake:null});
  const prepared=preparePool(input);
  if(prepared.error)return fail(prepared.error,{sport,requested,stake,exclusions:prepared.exclusions});
  if(!prepared.pool.length)return fail('No qualified player props or fresh Hard Rock main full-game markets are available in the selected games.',{sport,requested,stake,exclusions:prepared.exclusions});
  const byGame=new Map();
  for(const leg of prepared.pool){if(!byGame.has(leg.gameId))byGame.set(leg.gameId,[]);byGame.get(leg.gameId).push(leg);}
  const groups=[...byGame.entries()].sort((a,b)=>a[0].localeCompare(b[0]));
  const searchOptions={remaining:parlay.MAX_SUBSET_BUDGET,compatible:sport==='NBA'?((a,b)=>!isNestedPair(a,b)):undefined};
  const best=parlay.exactSearch(groups,'any',requested,searchOptions);
  if(!best||!best.group.length)return fail('No compatible qualified legs can form a supported slip from the selected games. No filler legs were added.',{sport,requested,stake,exclusions:prepared.exclusions});
  return finalizeSlip(prepared,requested,stake,best,sport);
 }
 function generateToday(input={}){
  const sport=input.sport||'NBA',stake=Number(input.stake);
  const prepared=sport&&SPORTS.includes(sport)?preparePool(input):{exclusions:[]};
  const unavailable=(reason,exclusions=prepared.exclusions||[])=>({available:false,status:'PASS',sport,slips:[],stake:finite(stake)?stake:null,reason,
   exclusions,calibrated:false,play:false,researchOnly:true,limits:sportLimits(sport)});
  if(!SPORTS.includes(sport))return unavailable('Cross-market slips are not available for '+sport+'. Supported sports are NBA and NFL.');
  if(!finite(stake)||stake<=0||stake>100000)return unavailable('Enter a stake greater than $0 and no more than $100,000.');
  if(prepared.error)return unavailable(prepared.error);
  if(!prepared.pool.length)return unavailable('No qualified player props or fresh Hard Rock main full-game markets are available in the selected games.');
  const byGame=new Map();
  for(const leg of prepared.pool){if(!byGame.has(leg.gameId))byGame.set(leg.gameId,[]);byGame.get(leg.gameId).push(leg);}
  const groups=[...byGame.entries()].sort((a,b)=>a[0].localeCompare(b[0]));
  const requestedCounts=Array.isArray(input.counts)?input.counts:[2,3,4];
  const counts=[...new Set(requestedCounts.filter(n=>Number.isInteger(n)&&n>=2&&n<=10))].sort((a,b)=>a-b);
  const slips=[],signatures=new Set();
  for(const count of counts){
   const searchOptions={remaining:parlay.MAX_SUBSET_BUDGET,compatible:sport==='NBA'?((a,b)=>!isNestedPair(a,b)):undefined};
   const best=parlay.exactSearch(groups,'any',count,searchOptions);
   if(!best||best.group.length!==count)continue;
   const slip=finalizeSlip(prepared,count,stake,best,sport);
   if(!slip.available)continue;
   const signature=slip.legs.map(leg=>leg.key).sort().join('|');
   if(signatures.has(signature))continue;
   signatures.add(signature);
   slip.label=count===2?'Short slip':count===3?'Medium slip':count===4?'Long slip':count+' legs';
   slips.push(slip);
  }
  if(!slips.length)return unavailable('No compatible qualified legs can form a supported slip from the selected games. No filler legs were added.');
  let topIndex=0;
  for(let i=1;i<slips.length;i++)if(slips[i].expectedProfitPerUnit>slips[topIndex].expectedProfitPerUnit)topIndex=i;
  slips.forEach((slip,index)=>{slip.highestExpectedProfit=index===topIndex;});
  return {available:true,status:'READY',sport,stake,slips,topExpectedProfitIndex:topIndex,
   exclusions:prepared.exclusions,reason:'Best slips today: one exact best slip at each requested leg count from the same qualified pool, using fresh Hard Rock main lines. Different leg counts are shown so the slips are not copies.',
   calibrated:false,play:false,researchOnly:true,limits:sportLimits(sport)};
 }
 return {generate,generateToday,preparePool,freshPropQuote,freshGameSnapshot,noVigChance,conservativeGameChance,isNestedPair,LIMITS,SPORTS,NFL_FULL_GAME_PAUSED_REASON,MAX_GAME_EDGE_CREDIT,NESTED_IMPLICATION_THRESHOLD,SAME_GAME_PRICE_NOTE};
});
