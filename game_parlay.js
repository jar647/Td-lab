/* Game-only parlay research; no automatic bets or claims of calibrated edge. */
(function(root,factory){
 'use strict';
 const api=factory();
 if(typeof module==='object'&&module.exports)module.exports=api;
 root.CookGameParlay=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const types=new Set(['ML','ATS','TOTAL']);
 function validateLeg(l){
  if(!l||typeof l.gameId!=='string'||!l.gameId||!types.has(l.market))throw Error('Invalid game leg');
  if(!(l.market==='TOTAL'?['over','under']:['home','away']).includes(l.side))throw Error('Invalid market side');
  if(l.market!=='ML'&&(!Number.isFinite(l.line)||l.line*2!==Math.round(l.line*2)))throw Error('Explicit integer or half-point line required');
  if(l.market==='TOTAL'&&l.line<=0)throw Error('Invalid total');
 }
 // ATS line is expressed from the selected team's perspective.
 function settle(l,h,a){
  const diff=l.market==='TOTAL'?(h+a-l.line)*(l.side==='over'?1:-1):
   (h-a)*(l.side==='home'?1:-1)+(l.market==='ATS'?l.line:0);
  return Math.sign(diff)||0;
 }
 function distribution(result){
  if(!result||result.runCount!==100000||result.audit?.passed!==true||!result.jointScores)throw Error('Audited 100,000 paired final scores required');
  const rows=Object.entries(result.jointScores).map(([key,n])=>{
   if(!/^\d+,\d+$/.test(key)||!Number.isSafeInteger(n)||n<=0)throw Error('Invalid joint score frequency');
   const [h,a]=key.split(',').map(Number);
   if(!Number.isSafeInteger(h)||!Number.isSafeInteger(a))throw Error('Invalid score');
   return [h,a,n];
  });
  if(rows.reduce((s,r)=>s+r[2],0)!==100000)throw Error('Joint score count mismatch');
  return rows;
 }
 function groupStats(rows,legs){
  let allWin=0,noLoss=0,allPush=0,sideSurvives=0,totalSurvives=0;
  for(const [h,a,n] of rows){
   const outcomes=legs.map(l=>settle(l,h,a));
   if(outcomes.every(v=>v===1))allWin+=n;
   if(outcomes.every(v=>v>=0))noLoss+=n;
   if(outcomes.every(v=>v===0))allPush+=n;
   if(outcomes.length===2&&outcomes.includes(0)&&outcomes.includes(1)){
    if(legs[outcomes.indexOf(1)].market==='TOTAL')totalSurvives+=n;
    else sideSurvives+=n;
   }
  }
  return {allWin:allWin/100000,noLoss:noLoss/100000,allPush:allPush/100000,sideSurvives:sideSurvives/100000,totalSurvives:totalSurvives/100000};
 }
 function decimalOdds(american){
  if(!Number.isSafeInteger(american)||Math.abs(american)<100)throw Error('Enter valid American odds');
  return american>0?1+american/100:1+100/-american;
 }
 function legKey(l){return JSON.stringify([l.gameId,l.market,l.side,l.market==='ML'?null:l.line]);}
 function groupKey(group){return JSON.stringify(group.map(legKey).sort());}
 function fairOdds(p){return p>0?1/p:null;}
 function groupReturn(group,x,quotes){
  if(group.length===1){
   return group[0].odds==null?null:{gross:x.allWin*decimalOdds(group[0].odds)+x.allPush,price:decimalOdds(group[0].odds)};
  }
  const quote=quotes?.[groupKey(group)];
  if(quote==null)return null;
  const terms=typeof quote==='number'?{odds:quote}:quote;
  const price=decimalOdds(terms.odds);
  const sideReturn=survivorReturn(terms,'side');
  const totalReturn=survivorReturn(terms,'total');
  if(x.sideSurvives>0&&sideReturn===null||x.totalSurvives>0&&totalReturn===null)return null;
  return {gross:x.allWin*price+x.allPush+x.sideSurvives*(sideReturn??0)+x.totalSurvives*(totalReturn??0),price,terms};
 }
 function survivorReturn(terms,kind){
  if(terms.pushRule==='refund')return 1;
  if(terms.pushRule==='reprice'&&terms[kind+'Odds']!=null)return decimalOdds(terms[kind+'Odds']);
  return null;
 }
 function prepare(games){
  if(!Array.isArray(games)||!games.length)throw Error('Game simulations required');
  const map=new Map();
  for(const g of games){
   if(!g||typeof g.id!=='string'||!g.id||map.has(g.id))throw Error('Unique game IDs required');
   map.set(g.id,{rows:distribution(g.result),sport:g.result.sport});
  }
  if(new Set([...map.values()].map(g=>g.sport)).size!==1||!['NBA','NFL'].includes(map.values().next().value.sport))throw Error('One sport per slip');
  return map;
 }
 function evaluatePrepared(map,legs){
  if(!Array.isArray(legs)||legs.length<1||legs.length>5)throw Error('One to five legs required');
  const groups=new Map();
  for(const l of legs){
   validateLeg(l);
   if(!map.has(l.gameId))throw Error('Missing game simulation');
   const group=groups.get(l.gameId)||[];
   // ML and ATS on the same matchup are redundant or contradictory by design.
   if(group.some(v=>(v.market==='TOTAL')===(l.market==='TOTAL')))throw Error('One side and one total at most per game');
   group.push(l);groups.set(l.gameId,group);
  }
  let allWin=1,noLoss=1,allPush=1;
  for(const [id,group] of groups){
   const x=groupStats(map.get(id).rows,group);
   allWin*=x.allWin;noLoss*=x.noLoss;allPush*=x.allPush;
  }
  return {allWin,noLoss,allPush,loss:1-noLoss,winWithPush:Math.max(0,noLoss-allWin-allPush),
   gameCount:groups.size,method:groups.size===1?'JOINT_FINAL_SCORES':'JOINT_WITHIN_GAME_INDEPENDENT_BETWEEN_GAMES',
   status:'RESEARCH_ONLY_UNCALIBRATED'};
 }
 function evaluate(games,legs){return evaluatePrepared(prepare(games),legs);}
 // Fixed size, bounded exhaustive search; no short-priced legs inferred from hit rates.
 // All candidates must carry explicit lines, and no value assertion is made without book prices.
 function generate(games,candidates,{size=3,mode='multi',maxCandidates=24,groupQuotes={}}={}){
  const map=prepare(games);
  if(!Number.isInteger(size)||size<2||size>5||!['multi','same','mixed'].includes(mode))throw Error('Invalid generator settings');
  if(!Array.isArray(candidates)||!Number.isInteger(maxCandidates)||maxCandidates<1||maxCandidates>24||candidates.length>maxCandidates)throw Error('Explicit bounded candidate set required');
  const seen=new Set();
  for(const l of candidates){
   validateLeg(l);if(!map.has(l.gameId))throw Error('Missing game simulation');
   if(l.odds!=null)decimalOdds(l.odds);
   const k=legKey(l);
   if(seen.has(k))throw Error('Duplicate candidate');seen.add(k);
  }
  // Cache within-game settlement statistics rather than recomputing for every slip.
  const cache=new Map();
  const stats=group=>{
   const k=JSON.stringify(group.map(l=>[l.gameId,l.market,l.side,l.line]));
   if(!cache.has(k))cache.set(k,groupStats(map.get(group[0].gameId).rows,group));
   return cache.get(k);
  };
  let research=null,value=null,examined=0,pricedCount=0;
  function visit(start,picked,groups){
   if(picked.length===size){
    if(mode==='same'&&groups.size!==1||mode==='multi'&&groups.size!==size)return;
    examined++;
    let allWin=1,noLoss=1,allPush=1,gross=1,bookPrice=1,priced=true;
    const settlementTerms={};
    for(const g of groups.values()){
     const x=stats(g);
     allWin*=x.allWin;noLoss*=x.noLoss;allPush*=x.allPush;
     const offer=groupReturn(g,x,groupQuotes);
     if(offer){gross*=offer.gross;bookPrice*=offer.price;if(offer.terms)settlementTerms[groupKey(g)]={...offer.terms};}
     else priced=false;
    }
    if(priced)pricedCount++;
    if(allWin<=0)return;
    const ticket={legs:picked.slice(),allWin,noLoss,allPush,loss:1-noLoss,winWithPush:Math.max(0,noLoss-allWin-allPush),gameCount:groups.size,
     fairAllWinDecimal:fairOdds(allWin),sportsbookDecimal:priced?bookPrice:null,estimatedEV:priced?gross-1:null,
     settlementTerms:priced?settlementTerms:{},
     status:priced?'PRICED_ESTIMATE_UNCALIBRATED':'UNPRICED_RESEARCH'};
    if(priced&&gross>1+1e-12&&(!value||ticket.estimatedEV>value.estimatedEV))value=ticket;
    if(!priced&&(!research||allWin>research.allWin))research=ticket;
    return;
   }
   for(let i=start;i<=candidates.length-(size-picked.length);i++){
    const l=candidates[i],group=groups.get(l.gameId)||[];
    if(mode==='multi'&&group.length||mode==='same'&&groups.size&&!group.length||group.some(v=>(v.market==='TOTAL')===(l.market==='TOTAL')))continue;
    groups.set(l.gameId,[...group,l]);picked.push(l);
    visit(i+1,picked,groups);picked.pop();
    if(group.length)groups.set(l.gameId,group);else groups.delete(l.gameId);
   }
  }
  visit(0,[],new Map());
  const best=value||(pricedCount===0?research:null);
  if(best)best.legs=best.legs.map(l=>{const x=stats([l]);return {...l,win:x.allWin,push:x.allPush,loss:1-x.noLoss};});
  return {best,examined,pricedCount,objective:pricedCount?'MAXIMUM_EXPECTED_VALUE':'MAXIMUM_RAW_ALL_WIN_PROBABILITY_NOT_VALUE',
   status:best?best.status:pricedCount?'PASS_NO_POSITIVE_ESTIMATED_VALUE':'PASS_NO_VALID_COMBINATION'};
 }
 function generateResearchSlate(games,{size=3,mode='mixed',markets=['ML','ATS','TOTAL']}={}){
  if(!Number.isInteger(size)||size<2||size>5||!['mixed','multi','same'].includes(mode)||
     !Array.isArray(markets)||markets.some(m=>!types.has(m)))throw Error('Invalid generator settings');
  const map=prepare(games);
  const half=x=>Math.floor(x)+.5;
  const selected=new Set(markets);
  let best=null,examined=0;
  const dp=Array(size+1).fill(null);
  dp[0]={legs:[],allWin:1};
  for(const [gameId,{rows}] of map){
   let margin=0,total=0;
   for(const [home,away,count] of rows){
    margin+=(home-away)*count;
    total+=(home+away)*count;
   }
   const spread=half(margin/100000),gameTotal=half(total/100000);
   const sides=[],totals=[];
   for(const side of ['home','away']){
    if(selected.has('ML'))sides.push({gameId,market:'ML',side});
    if(selected.has('ATS'))sides.push({gameId,market:'ATS',side,line:side==='home'?-spread:spread});
   }
   if(selected.has('TOTAL')&&gameTotal>0)
    for(const side of ['over','under'])totals.push({gameId,market:'TOTAL',side,line:gameTotal});
   const groups=[...sides,...totals].map(leg=>[leg]);
   if(mode!=='multi')for(const side of sides)for(const totalLeg of totals)groups.push([side,totalLeg]);
   const options=groups.map(legs=>({legs,allWin:groupStats(rows,legs).allWin}));
   // Each game contributes at most one group. Retaining the best prefix
   // per leg count is exact because later game probabilities multiply it.
   if(mode==='same'){
    for(const x of options)if(x.legs.length===size){
     examined++;if(x.allWin>0&&(!best||x.allWin>best.allWin))best=x;
    }
   }else{
    const previous=dp.slice();
    for(const option of options)for(let n=option.legs.length;n<=size;n++){
     const prefix=previous[n-option.legs.length];
     if(!prefix||option.allWin<=0)continue;
     examined++;
     const allWin=prefix.allWin*option.allWin;
     if(!dp[n]||allWin>dp[n].allWin)dp[n]={legs:[...prefix.legs,...option.legs],allWin};
    }
   }
  }
  if(mode!=='same')best=dp[size];
  if(best){
   const stats=evaluatePrepared(map,best.legs);
   best={...stats,legs:best.legs.map(leg=>{
    const x=groupStats(map.get(leg.gameId).rows,[leg]);
    return {...leg,win:x.allWin,push:x.allPush,loss:1-x.noLoss};
   }),fairAllWinDecimal:fairOdds(stats.allWin),estimatedEV:null,sportsbookDecimal:null,
    settlementTerms:{},status:'UNPRICED_RESEARCH'};
  }
  return {best,examined,objective:'MAXIMUM_SIMULATED_ALL_WIN_PROBABILITY',status:best?'UNPRICED_RESEARCH':'PASS_NO_VALID_COMBINATION'};
 }
 function boardCandidates(board,games,sport,now=Date.now()){
  const maxAge=60*60000;
  const fresh=value=>{
   const time=Date.parse(value);
   return Number.isFinite(time)&&time<=now&&now-time<=maxAge;
  };
  if(!board||board.version!==1||board.sport!==sport||!['NBA','NFL'].includes(sport)||
     typeof board.bookmaker!=='string'||!board.bookmaker.trim()||!fresh(board.generatedAt)||!Array.isArray(board.quotes))return [];
  const schedule=new Map(games.map(g=>[g.id,g]));
  const verified=new Map(),ambiguous=new Set();
  for(const q of board.quotes){
   const game=schedule.get(q?.gameId);
   if(!game||q.active!==true||q.period!=='full_game_including_overtime'||q.bookmaker!==board.bookmaker||
      !fresh(q.observedAt)||Date.parse(q.observedAt)>Date.parse(board.generatedAt)||
      Date.parse(game.date)<=now||Date.parse(game.date)!==Date.parse(q.kickoff)||q.home!==game.home||q.away!==game.away)continue;
   try{validateLeg(q);decimalOdds(q.odds);}catch{continue;}
   const key=legKey(q),old=verified.get(key),time=Date.parse(q.observedAt);
   if(old&&Date.parse(old.observedAt)>time)continue;
   if(old&&Date.parse(old.observedAt)===time){if(old.odds!==q.odds)ambiguous.add(key);continue;}
   ambiguous.delete(key);
   verified.set(key,{gameId:q.gameId,market:q.market,side:q.side,...(q.market==='ML'?{}:{line:q.line}),
    odds:q.odds,bookmaker:q.bookmaker,observedAt:q.observedAt});
  }
  return [...verified].filter(([key])=>!ambiguous.has(key)).map(([,quote])=>quote);
 }
 function gradeLeg(leg,home,away){
  validateLeg(leg);
  if([home,away].some(x=>!Number.isSafeInteger(x)||x<0))throw Error('Invalid final scores');
  return settle(leg,home,away);
 }
 function gradeTicket(ticket,finals){
  const legs=ticket.legs.map(l=>{const final=finals.get(l.gameId);return final?gradeLeg(l,...final):null;});
  if(legs.includes(-1))return {legs,status:'Loss',units:ticket.bookPrice!=null?-1:null};
  if(legs.includes(null))return {legs,status:'Pending',units:null};
  const groups=new Map();
  for(const [i,leg] of ticket.legs.entries()){
   const group=groups.get(leg.gameId)||[];
   group.push({leg,grade:legs[i]});groups.set(leg.gameId,group);
  }
  let anyWin=false, gross=ticket.bookPrice==null?null:1;
  for(const group of groups.values()){
   const winners=group.filter(x=>x.grade===1);
   if(!winners.length)continue;
   const quote=ticket.settlementTerms?.[groupKey(group.map(x=>x.leg))];
   if(group.length===2&&winners.length===1&&quote?.pushRule==='refund')continue;
   anyWin=true;
   if(gross===null)continue;
   if(group.length===1&&group[0].leg.odds!=null)gross*=decimalOdds(group[0].leg.odds);
   else if(quote&&winners.length===2)gross*=decimalOdds(quote.odds);
   else if(quote&&winners.length===1){
    const payout=survivorReturn(quote,winners[0].leg.market==='TOTAL'?'total':'side');
    gross=payout===null?null:gross*payout;
   }else gross=null;
  }
  return {legs,status:!anyWin?'Push':legs.includes(0)?'Win with push':'Win',units:gross===null?null:gross-1};
 }
 return {evaluate,generate,generateResearchSlate,groupKey,gradeLeg,gradeTicket,boardCandidates};
});
