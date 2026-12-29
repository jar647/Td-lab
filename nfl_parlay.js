/* NFL research drafts and exact expected-profit ticket search. No invented book price,
   independent player-leg multiplication, calibrated edge or betting approval. */
(function(root,factory){
 const common=typeof module==='object'&&module.exports;
 const api=factory(common?require('./nfl_goal1.js'):root.PropVaultGoal1,common?require('./market_odds.js'):root.CookItUpPricing,common?require('./nfl_top_plays.js'):root.PropShopNFLTopPlays,common?require('./nfl_player_board.js'):root.PropShopNFLBoard);
 if(common)module.exports=api;
 root.PropShopNFLParlay=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(goal,pricing,top,board){
 'use strict';
 const MIN_RESEARCH_SCORE=70;
 const MIN_DRAFT_FREQUENCY=.50,MAX_DRAFT_FREQUENCY=.75;
 const MAX_SUBSET_BUDGET=500000;
 const markets=new Set(['passYards','rushYards','rushRecYards','recYards','receptions']);
 const positions={passYards:['QB'],rushYards:['QB','RB','WR'],rushRecYards:['RB'],recYards:['RB','WR','TE'],receptions:['RB','WR','TE']};
 const finite=value=>typeof value==='number'&&Number.isFinite(value);
 const id=value=>typeof value==='string'&&value.trim()?value.trim():Number.isSafeInteger(value)&&value>=0?String(value):null;
 const fixtureId=fixture=>id(fixture?.game_id??fixture?.id);
 const time=value=>typeof value==='string'&&/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)?Date.parse(value):NaN;
 const clamp=value=>Math.max(0,Math.min(1,value));
 const signedPercent=value=>(value>=0?'+':'')+(100*value).toFixed(1)+'%';
 const personName=c=>[String(c?.p?.team||'').trim().toLowerCase(),String(c?.p?.player||'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]/g,'')].join('|');
 const entryName=p=>[String(p?.c?.p?.team||'').trim().toLowerCase(),String(p?.c?.p?.player||'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]/g,'')].join('|');
 const actualQuote=c=>{
  for(const value of [c?.mainOdds,c?.priceOdds,c?.americanOdds,c?.bookOdds,c?.odds]){
   if(value===null||value===undefined||value==='')continue;
   if(typeof value==='string'&&!value.trim())continue;
   const quote=pricing?.quote?.(value);
   if(quote)return quote;
  }
  return null;
 };
 function modelProbability(c){
  const values=[c?.scenarioRate,c?.winProbability,c?.modelProbability,c?.probability,c?.estimatedProbability,
   c?.p?.winProbability,c?.p?.touchdownProbability,c?.p?.anytimeTdProbability,c?.p?.passTdProbability];
  for(const value of values)if(finite(value)&&value>0&&value<=1)return value;
  return null;
 }
 function eligibleContext(candidate,now){
  const c=candidate,p=c?.p,g=c?.fixture,market=c?.market;
  if(!p||!g||!markets.has(market)||!['at_least','under'].includes(c.side)||c.side==='under'&&(c.rating?.side!=='under'||c.rating?.score!==c.researchScore)||!id(p.player_id)||p.playerAppearancesVerified!==true||
   !finite(c.researchScore)||c.researchScore<MIN_RESEARCH_SCORE||c.researchScore>100||!finite(c.score)||
   !positions[market].includes(p.pos)||String(p.availability).toUpperCase()!=='ROSTER_ACTIVE'||String(p.qbRole).toUpperCase()==='BACKUP')return false;
  const injury=[p.injuryReportStatus,p.injuryPracticeStatus].map(s=>String(s||'').toUpperCase()).join(' ');
  if(/(?:^|[^A-Z])(?:OUT|DOUBTFUL|QUESTIONABLE|Q|IR|PUP|INACTIVE|SUSPENDED|DNP)(?:$|[^A-Z])|INJURED_RESERVE|DID[\s_]+NOT[\s_]+PARTICIPATE/.test(injury))return false;
  if(p.pos==='QB'&&String(p.depthChart?.unit).toLowerCase()==='reserve')return false;
  if(!finite(p.last5GamesPlayed)||p.last5GamesPlayed<3)return false;
  const history=Array.isArray(p.last5GameStats)&&p.last5GameStats.length?p.last5GameStats:p.seasonGameStats;
  if(!Array.isArray(history)||history.filter(row=>row&&row.didNotPlay!==true&&row.played!==false&&finite(row[market])&&row[market]>=0).length<3)return false;
  const kickoff=time(g.kickoff_at);
  return !!fixtureId(g)&&typeof g.home==='string'&&!!g.home.trim()&&typeof g.away==='string'&&!!g.away.trim()&&g.home!==g.away&&
   ((p.team===g.home&&p.opp===g.away)||(p.team===g.away&&p.opp===g.home))&&Number.isFinite(kickoff)&&kickoff>now&&kickoff-now<=7*86400000;
 }
 function eligible(c,now){
  return eligibleContext(c,now)&&finite(c.line)&&c.line>=(goal?.MIN_ALT?.[c.market]??Infinity)-(c.side==='under'?.5:0)&&finite(c.scenarioRate)&&c.scenarioRate>=0&&c.scenarioRate<=1;
 }
 function eligibleMainResearch(c,now){
  return c?.mainResearch===true?eligibleContext(c,now):eligible(c,now);
 }
 function draftCandidate(c,now){
  if(!eligible(c,now))return null;
  const valid=a=>(c.side==='under'?finite(a?.line)&&Number.isSafeInteger(a.line*2):Number.isSafeInteger(a?.line))&&a.line>=goal.MIN_ALT[c.market]-(c.side==='under'?.5:0)&&finite(a.scenarioRate)&&a.scenarioRate>=MIN_DRAFT_FREQUENCY&&a.scenarioRate<=MAX_DRAFT_FREQUENCY;
  const options=[c,...(Array.isArray(c.alternatives)?c.alternatives:[])].filter(valid).sort((a,b)=>b.scenarioRate-a.scenarioRate||(c.side==='under'?a.line-b.line:b.line-a.line));
  const best=options[0];if(!best)return null;if(best===c)return c;
  return {...c,line:best.line,scenarioRate:best.scenarioRate,hits:best.hits??c.hits,sample:best.sample??c.sample,modeledMean:best.modeledMean??c.modeledMean};
 }
 const blockedTD=/^(OUT|INACTIVE|SUSPENDED|IR|PUP|RES|DEV|CUT|RET|EXE|TRD|TRT|DOUBTFUL)$/;
 function eligibleAnytime(c,now){
  const p=c?.p,g=c?.fixture;
  if(!p||!g||c.market!=='anytime_td'||c.category!=='TD'||c.side!=='winner'||!id(p.player_id)||
   !finite(c.researchScore)||c.researchScore<60||c.researchScore>100||!finite(c.score)||p.playerAppearancesVerified!==true||
   !['QB','RB','WR','TE'].includes(p.pos)||p.qbRole==='BACKUP'||board.isReserveQuarterback(p)||!['ROSTER_ACTIVE','QUESTIONABLE'].includes(String(p.availability).toUpperCase())||
   blockedTD.test(String(p.availability).toUpperCase())||blockedTD.test(String(p.injuryReportStatus||'').toUpperCase()))return false;
  const sample=p.seasonGamesPlayed??p.games;
  if(!['number','string'].includes(typeof sample)||typeof sample==='string'&&!sample.trim()||!Number.isFinite(Number(sample))||Number(sample)<2)return false;
  const kickoff=time(g.kickoff_at),key=fixtureId(g);
  return !!key&&typeof g.home==='string'&&!!g.home.trim()&&typeof g.away==='string'&&!!g.away.trim()&&g.home!==g.away&&
   ((p.team===g.home&&p.opp===g.away)||(p.team===g.away&&p.opp===g.home))&&Number.isFinite(kickoff)&&kickoff>now&&kickoff-now<=7*86400000;
 }
 function eligiblePassTds(c,now){
  const p=c?.p,g=c?.fixture;
  if(!p||!g||c.market!=='passTDs'||c.category!=='PTD'||c.side!=='at_least'||!id(p.player_id)||
   !finite(c.researchScore)||c.researchScore<60||c.researchScore>100||!finite(c.score)||!finite(c.projection)||c.projection<0||p.playerAppearancesVerified!==true||
   p.pos!=='QB'||p.qbRole==='BACKUP'||board.isReserveQuarterback(p)||!['ROSTER_ACTIVE','QUESTIONABLE'].includes(String(p.availability).toUpperCase())||
   blockedTD.test(String(p.availability).toUpperCase())||blockedTD.test(String(p.injuryReportStatus||'').toUpperCase()))return false;
  const sample=p.seasonGamesPlayed??p.games;
  if(!['number','string'].includes(typeof sample)||typeof sample==='string'&&!sample.trim()||!Number.isFinite(Number(sample))||Number(sample)<2)return false;
  const kickoff=time(g.kickoff_at),key=fixtureId(g);
  return !!key&&typeof g.home==='string'&&!!g.home.trim()&&typeof g.away==='string'&&!!g.away.trim()&&g.home!==g.away&&
   ((p.team===g.home&&p.opp===g.away)||(p.team===g.away&&p.opp===g.home))&&Number.isFinite(kickoff)&&kickoff>now&&kickoff-now<=7*86400000;
 }
 function bitCount(bits){
  bits-=(bits>>>1)&0x55555555;
  bits=(bits&0x33333333)+((bits>>>2)&0x33333333);
  return Math.imul((bits+(bits>>>4))&0x0f0f0f0f,0x01010101)>>>24;
 }
 function groupEvaluation(group){
  if(!Array.isArray(group)||!group.length)return null;
  const simulated=group.filter(p=>p.simulated),unsimulated=group.filter(p=>!p.simulated);
  if(simulated.length){
   const first=simulated[0];
   if(simulated.some(p=>p.batch!==first.batch||p.count!==first.count||p.fixtureKey!==first.fixtureKey))return null;
   let wins,nonLoss;
   if(simulated.length===1){
    wins=Number.isSafeInteger(first.winCount)?first.winCount:Math.round(first.probability*first.count);
    nonLoss=Number.isSafeInteger(first.nonLossCount)?first.nonLossCount:wins+(first.pushes||0);
   }else{
    wins=0;nonLoss=0;
    for(let i=0;i<first.winBits.length;i++){
     let bits=first.winBits[i],notLost=first.nonLossBits[i];
     for(let j=1;j<simulated.length&&(bits||notLost);j++){bits&=simulated[j].winBits[i];notLost&=simulated[j].nonLossBits[i];}
     wins+=bitCount(bits);nonLoss+=bitCount(notLost);
    }
   }
   const unsimulatedProduct=unsimulated.reduce((product,p)=>product*p.probability,1);
   const jointWin=(wins/first.count)*unsimulatedProduct,nonLossWin=(nonLoss/first.count)*unsimulatedProduct;
   if(!(jointWin>0))return null;
   return {jointWin,nonLossWin,allWinCount:wins,nonLossCount:nonLoss,count:first.count,
    outcomeSetId:first.batch,simulated:true,estimated:unsimulated.length>0,hasSimulated:true,hasUnsimulated:unsimulated.length>0};
  }
  const jointWin=group.reduce((product,p)=>product*p.probability,1);
  if(!(jointWin>0))return null;
  return {jointWin,nonLossWin:jointWin,allWinCount:null,nonLossCount:null,count:null,outcomeSetId:null,
   simulated:false,estimated:true,hasSimulated:false,hasUnsimulated:true};
 }
 function groupSummary(group,gameId){
  const result=groupEvaluation(group);if(!result)return null;
  if(result.simulated&&!result.estimated&&result.count!==null){
   return {gameId,outcomeSetId:result.outcomeSetId,estimated:false,simulated:true,legs:group.length,
    parlay:{count:result.count,legs:group.length,allWinCount:result.allWinCount,nonLossCount:result.nonLossCount,
     pushOnlyCount:result.nonLossCount-result.allWinCount,lossCount:result.count-result.nonLossCount,
     allWinRate:result.jointWin,nonLossRate:result.nonLossWin,pushOnlyRate:result.nonLossWin-result.jointWin,
     lossRate:1-result.nonLossWin}};
  }
  return {gameId,outcomeSetId:null,estimated:true,simulated:false,legs:group.length,
   parlay:{count:null,legs:group.length,allWinCount:null,nonLossCount:null,pushOnlyCount:0,lossCount:null,
    allWinRate:result.jointWin,nonLossRate:result.nonLossWin,pushOnlyRate:Math.max(0,result.nonLossWin-result.jointWin),
    lossRate:1-result.nonLossWin,estimated:true}};
 }
 function summarizeTicket(entries){
  if(!Array.isArray(entries)||!entries.length)return null;
  const byGame=new Map();
  for(const p of entries){if(!byGame.has(p.game))byGame.set(p.game,[]);byGame.get(p.game).push(p);}
  let jointWin=1,nonLossWin=1,oddsProduct=1,quality=0,estimated=false;
  const groups=[];
  for(const [game,rows] of byGame){
   const evaluation=groupEvaluation(rows);if(!evaluation)return null;
   jointWin*=evaluation.jointWin;nonLossWin*=evaluation.nonLossWin;
   estimated=estimated||evaluation.estimated||!evaluation.simulated;
   for(const p of rows){oddsProduct*=p.decimalOdds;quality+=p.quality;}
   groups.push(groupSummary(rows,game));
  }
  if(!(jointWin>0))return null;
  return {legs:entries.length,group:entries,jointWin,nonLossWin,oddsProduct,contribution:jointWin*oddsProduct,
   quality,estimated,independentGames:byGame.size>1,groups};
 }
 function optionKey(group){return group.map(p=>p.key).join('\u0001');}
 function betterOption(a,b){
  if(!b)return true;
  return a.contribution>b.contribution||(a.contribution===b.contribution&&(a.jointWin>b.jointWin||
   (a.jointWin===b.jointWin&&(a.quality>b.quality||(a.quality===b.quality&&a.key<b.key)))));
 }
 function betterState(a,b){
  if(!b)return true;
  return a.profitProduct>b.profitProduct||(a.profitProduct===b.profitProduct&&(a.jointProduct>b.jointProduct||
   (a.jointProduct===b.jointProduct&&(a.quality>b.quality||(a.quality===b.quality&&a.key<b.key)))));
 }
 // Find the best subset of each leg count inside one game. Simulated legs use
 // the shared aligned win bit vectors; unsimulated legs use their model
 // single-leg probability and assume independence inside a mixed game.
 function gameOptions(rows,maxLegs,budget){
  const sorted=[...rows].sort((a,b)=>b.probability*b.decimalOdds-a.probability*b.decimalOdds||b.quality-a.quality||a.key.localeCompare(b.key));
  if(maxLegs===1){
   let best=null;
   for(const p of sorted){
    const option={legs:1,group:[p],jointWin:p.probability,nonLossWin:p.nonLossProbability,
     oddsProduct:p.decimalOdds,contribution:p.probability*p.decimalOdds,quality:p.quality,
     estimated:!p.simulated,key:p.key};
    if(betterOption(option,best))best=option;
   }
   return best?new Map([[1,best]]):new Map();
  }
  const candidates=sorted,options=new Map();
  function visit(start,group,usedPlayers,usedNames,simBits,simNonLoss,simCount,simWins,simNonLossWins,unsimProduct,odds,quality,hasSim,hasUnsim,simBatch,simFixture,key){
   if(group.length>=maxLegs)return;
   for(let i=start;i<candidates.length;i++){
    if(budget.remaining<=0)return;
    const p=candidates[i],name=p.name;
    if(usedPlayers.has(p.playerId)||usedNames.has(name))continue;
    if(p.simulated&&hasSim&&(p.batch!==simBatch||p.count!==simCount||p.fixtureKey!==simFixture))continue;
    budget.remaining--;
    let nextBits=simBits,nextNonLossBits=simNonLoss,nextSimCount=simCount,nextWins=simWins,nextNonLossWins=simNonLossWins;
    let nextUnsim=unsimProduct,nextHasSim=hasSim,nextHasUnsim=hasUnsim,nextBatch=simBatch,nextFixture=simFixture;
    if(p.simulated){
     if(!hasSim){
      nextBits=p.winBits;nextNonLossBits=p.nonLossBits;nextSimCount=p.count;nextWins=p.winCount;
      nextNonLossWins=p.nonLossCount;nextBatch=p.batch;nextFixture=p.fixtureKey;nextHasSim=true;
     }else{
      nextBits=new Uint32Array(simBits.length);nextNonLossBits=new Uint32Array(simNonLoss.length);
      nextWins=0;nextNonLossWins=0;
      for(let j=0;j<simBits.length;j++){
       const winWord=simBits[j]&p.winBits[j],nonLossWord=simNonLoss[j]&p.nonLossBits[j];
       nextBits[j]=winWord;nextNonLossBits[j]=nonLossWord;
       nextWins+=bitCount(winWord);nextNonLossWins+=bitCount(nonLossWord);
      }
      nextSimCount=simCount;
     }
    }else{
     nextUnsim=unsimProduct*p.probability;nextHasUnsim=true;
    }
    const joint=(nextHasSim?nextWins/nextSimCount:1)*(nextHasUnsim?nextUnsim:1);
    if(!(joint>0))continue;
    const nonLoss=(nextHasSim?nextNonLossWins/nextSimCount:1)*(nextHasUnsim?nextUnsim:1);
    const nextGroup=[...group,p],nextOdds=odds*p.decimalOdds;
    const option={legs:nextGroup.length,group:nextGroup,jointWin:joint,nonLossWin:nonLoss,
     oddsProduct:nextOdds,contribution:joint*nextOdds,quality:quality+p.quality,
     estimated:nextHasUnsim,key:key?key+'\u0001'+p.key:p.key};
    if(betterOption(option,options.get(option.legs)))options.set(option.legs,option);
    if(nextGroup.length<maxLegs&&budget.remaining>0){
     usedPlayers.add(p.playerId);usedNames.add(name);
     visit(i+1,nextGroup,usedPlayers,usedNames,nextBits,nextNonLossBits,nextSimCount,nextWins,nextNonLossWins,
      nextUnsim,nextOdds,quality+p.quality,nextHasSim,nextHasUnsim,nextBatch,nextFixture,option.key);
     usedPlayers.delete(p.playerId);usedNames.delete(name);
    }
   }
  }
  visit(0,[],new Set(),new Set(),null,null,0,0,0,1,1,0,false,false,null,null,'');
  return options;
 }
 function exactSearch(groups,mode,target,budget={remaining:MAX_SUBSET_BUDGET}){
  if(mode==='same'){
   const options=gameOptions(groups[0]?.[1]||[],target,budget);
   for(let size=target;size>=1;size--){
    const option=options.get(size);
    if(option)return {...option,shorter:size>2&&options.get(size-1)?{count:size-1,jointFrequency:options.get(size-1).jointWin,expectedProfit:options.get(size-1).contribution-1}:null};
   }
   return null;
  }
  let states=new Map([[0,{legs:0,profitProduct:1,jointProduct:1,quality:0,estimated:false,group:[],key:''}]]);
  for(const [game,rows] of groups){
   const options=gameOptions(rows,mode==='across'?1:target,budget);
   const choices=[{empty:true,legs:0,group:[],jointWin:1,contribution:1,quality:0,estimated:false},...options.values()];
   const next=new Map();
   for(const state of states.values())for(const choice of choices){
    const legs=state.legs+choice.legs;
    if(legs>target)continue;
    const group=choice.empty?state.group:state.group.concat(choice.group);
    const candidate={legs,profitProduct:state.profitProduct*choice.contribution,jointProduct:state.jointProduct*choice.jointWin,
     quality:state.quality+choice.quality,estimated:state.estimated||choice.estimated,group,key:optionKey(group)};
    if(betterState(candidate,next.get(legs)))next.set(legs,candidate);
   }
   states=next;
  }
  for(let size=target;size>=1;size--){
   const state=states.get(size);
   if(state){
    const shorter=states.get(size-1);
    return {legs:state.legs,group:state.group,jointWin:state.jointProduct,contribution:state.profitProduct,
     oddsProduct:state.group.reduce((product,p)=>product*p.decimalOdds,1),quality:state.quality,estimated:state.estimated,key:state.key,
     shorter:size>2&&shorter?{count:size-1,jointFrequency:shorter.jointProduct,expectedProfit:shorter.profitProduct-1}:null};
   }
  }
  return null;
 }
 function orderEntries(entries){
  return [...entries].sort((a,b)=>b.quality-a.quality||a.key.localeCompare(b.key)||((b.weatherRank??-Infinity)-(a.weatherRank??-Infinity)));
 }
 function directEntry(c,now,{kind='yards',mainOnly=false,priceAware=false}={}){
  let candidate=c;
  if(kind==='anytime'){
   if(!eligibleAnytime(c,now)||c.researchScore<60)return {reason:'Anytime TD eligibility checks failed.'};
  }else if(kind==='pass'){
   if(!eligiblePassTds(c,now)||c.researchScore<60)return {reason:'Passing TD eligibility checks failed.'};
   return {reason:'Passing-TD legs are settled from shared game simulation outcomes in the ticket builder; no estimated single-leg probability is used.'};
  }else{
   if(!eligible(c,now))return {reason:'Eligibility checks failed.'};
   const actual=actualQuote(c);
   candidate=(mainOnly||priceAware)&&actual?c:draftCandidate(c,now);
   if(!candidate)return {reason:'The 50–75% simulated hit band or supported line checks failed.'};
   if(!finite(candidate.scenarioRate)||candidate.scenarioRate<MIN_DRAFT_FREQUENCY||candidate.scenarioRate>MAX_DRAFT_FREQUENCY)
    return {reason:'The 50–75% simulated hit band failed.'};
  }
  const probability=modelProbability(candidate);
  if(!(probability>0))return {reason:'Model single-leg probability is unavailable; no probability was invented.'};
  const quote=actualQuote(candidate);
  if((mainOnly||priceAware)&&!quote)return {reason:'Fresh Hard Rock main-line price is required.'};
  if(quote){
   if(priceAware&&quote.american<-200)return {reason:'Price is below the -200 research screen cap.'};
   const push=finite(candidate.pushRate)?clamp(candidate.pushRate):0;
   const need=quote.implied*(1-push);
   if(!(probability>need))return {reason:mainOnly?'Model chance is not above the Hard Rock main-line price chance.':'Model chance is not above the price chance.'};
   const ev=probability*(quote.decimal-1)-(1-probability-push);
   if(!(ev>0))return {reason:'Model estimated value is not positive.'};
  }
  const game=fixtureId(candidate.fixture),player=id(candidate.p?.player_id);
  if(!game||!player)return {reason:'Fixture or player identity failed verification.'};
  return {entry:{raw:candidate,key:String(candidate.key||[game,player,candidate.market].join('|')),
   game,playerId:player,name:personName(candidate),market:candidate.market,side:candidate.side,line:candidate.line,
   researchScore:candidate.researchScore,score:candidate.score,weatherRank:candidate.weatherRank,
   probability,nonLossProbability:probability,simulated:false,decimalOdds:quote?quote.decimal:1/probability,
   actualPrice:!!quote,price:quote,pushProbability:finite(candidate.pushRate)?clamp(candidate.pushRate):0,
   quality:(finite(candidate.researchScore)?candidate.researchScore/100:0)+(finite(candidate.score)?candidate.score/10000:0)}};
 }
 function scopedCandidates(candidates,{mode,gameId,gameIds,now}){
  const selectedGames=new Set(Array.isArray(gameIds)?gameIds.map(id).filter(Boolean):[]);
  const selectedGame=id(gameId);
  const signatures=new Map(),ambiguous=new Set();
  for(const c of candidates){const key=fixtureId(c?.fixture);if(!key)continue;const signature=JSON.stringify([c.fixture.home,c.fixture.away,c.fixture.kickoff_at]);if(signatures.has(key)&&signatures.get(key)!==signature)ambiguous.add(key);else signatures.set(key,signature)}
  const out=[];
  for(const c of candidates){
   const game=fixtureId(c?.fixture);
   if(!game||ambiguous.has(game))continue;
   if(mode==='same'&&game!==selectedGame)continue;
   if(mode==='custom'&&!selectedGames.has(game))continue;
   out.push(c);
  }
  return out;
 }
 function resolvePlayerGames(entries,exclusions){
  const identities=new Map();
  for(const p of entries)for(const key of ['id|'+p.playerId,'name|'+p.name]){
   if(!identities.has(key))identities.set(key,[]);identities.get(key).push(p);
  }
  const bad=new Set();
  for(const rows of identities.values()){
   const games=[...new Set(rows.map(p=>p.game))];
   if(games.length<2)continue;
   const best=games.map(game=>{
    const inGame=rows.filter(p=>p.game===game);
    return {game,quality:Math.max(...inGame.map(p=>p.quality))};
   }).sort((a,b)=>b.quality-a.quality||a.game.localeCompare(b.game))[0].game;
   for(const p of rows)if(p.game!==best&&!bad.has(p.key)){bad.add(p.key);if(exclusions)exclusions.set(p.key,{key:p.key,name:p.raw.p?.player||'Player',market:p.raw.d?.label||p.market,score:p.researchScore,reason:'Conflicting fixture or player identity records.'});}
  }
  return entries.filter(p=>!bad.has(p.key));
 }
 function buildExclusions(entries,best,mode,target,extra=[]){
  const exclusions=new Map();
  const selected=new Set((best?.group||[]).map(p=>p.key));
  const lowest=best?.group?.length?Math.min(...best.group.map(p=>finite(p.researchScore)?p.researchScore:0)):0;
  for(const row of extra)if(row&&row.key&&!selected.has(row.key)&&(row.score===null||row.score===undefined||row.score>=lowest))exclusions.set(row.key,row);
  for(const p of entries){
   const displayKey=String(p.raw?.key??p.key);
   if(selected.has(p.key)||exclusions.has(displayKey))continue;
   if((finite(p.researchScore)?p.researchScore:0)<lowest)continue;
   let reason='';
   for(const q of best?.group||[]){
    if(q.playerId===p.playerId||q.name===p.name){reason='One prop per player in a generated parlay; another market for this player fits the ticket better.';break;}
    if(mode==='across'&&q.game===p.game){reason='Different-games mode allows one leg per game.';break;}
   }
   if(!reason&&best&&best.legs===target){
    let alternative=null;
    for(let drop=0;drop<best.group.length;drop++){
     const combo=best.group.filter((_,index)=>index!==drop).concat(p);
     const names=new Set(),players=new Set(),games=new Set();let compatible=true;
     for(const row of combo){
      if(players.has(row.playerId)||names.has(row.name)){compatible=false;break;}
      if(mode==='across'&&games.has(row.game)){compatible=false;break;}
      players.add(row.playerId);names.add(row.name);games.add(row.game);
     }
     if(!compatible)continue;
     const summary=summarizeTicket(combo);
     if(summary&&(!alternative||summary.contribution>alternative.contribution||summary.contribution===alternative.contribution&&summary.jointWin>alternative.jointWin))alternative=summary;
    }
    if(alternative){
     const expected=best.contribution-1,other=alternative.contribution-1;
     if(other<expected-1e-12)reason='Adding this prop lowers the ticket\'s model expected profit (best ticket with it: '+signedPercent(other)+' vs '+signedPercent(expected)+').';
     else if(alternative.jointWin<best.jointWin-1e-12)reason='Adding this prop ties the ticket\'s model expected profit but lowers the joint all-win chance ('+(100*alternative.jointWin).toFixed(1)+'% vs '+(100*best.jointWin).toFixed(1)+'%).';
     else reason='Other compatible legs form the same exact best ticket under the deterministic tie-break.';
    }else reason='Adding this prop has no shared winning simulation draws or cannot improve the ticket\'s model expected profit.';
   }
   if(!reason)reason=best&&best.legs<target?'Other compatible legs form a larger draft.':'Other compatible legs form the exact best ticket under the deterministic tie-break.';
   exclusions.set(displayKey,{key:displayKey,name:p.raw?.p?.player||'Player',market:p.raw?.d?.label||p.market,score:finite(p.researchScore)?p.researchScore:null,reason});
  }
  return [...exclusions.values()].sort((a,b)=>(b.score??-1)-(a.score??-1)||a.key.localeCompare(b.key));
 }
 function objectiveOf(best,ordered){
  const actualPrices=ordered.every(p=>p.actualPrice),fair=ordered.every(p=>!p.actualPrice);
  return {expectedProfit:best.contribution-1,jointWinProbability:best.jointWin,jointFrequency:best.jointWin,
   score:best.contribution-1,actualPrices,priceSource:actualPrices?'hardrock':fair?'fair_model':'mixed',estimate:best.estimated,
   definition:'Model expected profit for a 1-unit stake equals joint all-win probability times the product of actual Hard Rock decimal odds minus 1. Selection is the exact maximum for the qualified pool; ties go to the higher joint all-win probability. Pushes and void legs are not credited.'};
 }
 function selectionReason(entry,kind){
  const line=entry.line,side=entry.side==='under'?'UNDER':kind==='anytime'?'ANYTIME TD':kind==='pass'?'PASSING TD':'OVER';
  const parts=[entry.researchScore+'/100 matchup'];
  if(kind==='anytime'||kind==='pass')parts.push((100*entry.probability).toFixed(1)+'% model single-leg chance (uncalibrated)');
  else parts.push((100*entry.probability).toFixed(1)+'% exact-line model chance at '+(side==='UNDER'?'UNDER':'OVER')+' '+line);
  parts.push(entry.actualPrice?'Actual quoted price '+entry.price.american+'.':'Fair model price; no actual price supplied.');
  return parts.join('; ')+'.';
 }
 function generate(candidates,{count=3,mode='across',gameId,gameIds,now=Date.now(),onePlayer=false,mainOnly=false,priceAware=false,priceScreen=false}={}){
  const requested=Number.isInteger(count)&&count>=2&&count<=10?count:0;
  const empty=reason=>({legs:[],requested,shortfall:requested,reason,objective:null,jointFrequency:null,estimate:false,exclusions:[]});
  if(!requested)return empty('Choose 2 to 10 legs.');
  if(!['across','same','custom'].includes(mode))return empty('Choose a supported ticket type.');
  if(!finite(now)||!Array.isArray(candidates))return empty('Current supported NFL candidates are unavailable.');
  const selectedGames=new Set(Array.isArray(gameIds)?gameIds.map(id).filter(Boolean):[]);if(mode==='custom'&&!selectedGames.size)return empty('Select at least one matchup for a custom draft.');
  const selectedGame=id(gameId);if(mode==='same'&&!selectedGame)return empty('Choose a verified game for a same-game draft.');
  const requireActual=mainOnly||priceAware||priceScreen;
  const exclusions=new Map(),entries=[];
  for(const c of scopedCandidates(candidates,{mode,gameId,gameIds,now})){
   const kind=c?.market==='anytime_td'?'anytime':c?.market==='passTDs'?'pass':'yards';
   if(kind==='anytime'&&finite(c.researchScore)&&c.researchScore<MIN_RESEARCH_SCORE){
    exclusions.set(String(c.key||''),{key:String(c.key||''),name:c.p?.player||'Player',market:c.d?.label||c.market,score:c.researchScore,reason:'Anytime TD research score is below the 70/100 mixed-draft floor.'});continue;
   }
   if(kind==='anytime'&&(String(c.p?.availability).toUpperCase()!=='ROSTER_ACTIVE'||/QUESTIONABLE|DOUBTFUL|DNP|\bQ\b/.test([c.p?.injuryReportStatus,c.p?.injuryPracticeStatus].join(' ').trim().toUpperCase()))){exclusions.set(String(c.key||''),{key:String(c.key||''),name:c.p?.player||'Player',market:c.d?.label||c.market,score:finite(c.researchScore)?c.researchScore:null,reason:'Anytime TD injury or availability checks failed.'});continue;}
   const result=directEntry(c,now,{kind,mainOnly:mainOnly||requireActual,priceAware:priceAware||priceScreen});
   if(!result.entry){
    if(!requireActual&&kind!=='yards'&&!modelProbability(c)&&eligibleAnytime(c,now)&&c&&finite(c.researchScore)&&c.researchScore>=MIN_RESEARCH_SCORE){
     // Legacy ranked display target when no TD model probability exists.
     entries.push({raw:c,legacy:true,game:fixtureId(c.fixture)});
    }else exclusions.set(String(c?.key||''),{key:String(c?.key||''),name:c?.p?.player||'Player',market:c?.d?.label||c?.market,score:finite(c?.researchScore)?c.researchScore:null,reason:result.reason});
    continue;
   }
   entries.push(result.entry);
  }
  const legacy=entries.filter(p=>p.legacy);
  let pool=resolvePlayerGames(entries.filter(p=>!p.legacy),exclusions);
  if(legacy.length&&!requireActual){
   const ordered=[...pool.map(p=>p.raw),...legacy.map(p=>p.raw)].sort((a,b)=>(b.weatherRank??b.researchScore)-(a.weatherRank??a.researchScore)||b.score-a.score||String(a.key).localeCompare(String(b.key)));
   const players=new Set(),names=new Set(),games=new Set(),legs=[];
   for(const c of ordered){const pid=id(c.p?.player_id),name=personName(c),game=fixtureId(c.fixture);if(players.has(pid)||names.has(name)||mode==='across'&&games.has(game))continue;players.add(pid);names.add(name);games.add(game);legs.push(c);if(legs.length===requested)break;}
   const shortfall=requested-legs.length;
   return {legs,requested,shortfall,reason:shortfall?'Only '+legs.length+' supported '+(mode==='across'?'plays from different games':mode==='custom'?'player markets in selected games':'player markets in this game')+' available; no filler legs added. Pushes and void legs are not credited.':'Mixed research draft selected by matchup rank because one or more TD legs lack a model single-leg probability; no TD probability was invented. Pushes and void legs are not credited.',objective:null,jointFrequency:null,estimate:false,exclusions:[...exclusions.values()]};
  }
  if(!pool.length)return {...empty('No compatible qualifying player props are available.'),exclusions:[...exclusions.values()]};
  const byGame=new Map();for(const p of pool){if(!byGame.has(p.game))byGame.set(p.game,[]);byGame.get(p.game).push(p);}
  const groups=[...byGame.entries()].sort((a,b)=>a[0].localeCompare(b[0]));
  const budget={remaining:MAX_SUBSET_BUDGET};
  const best=exactSearch(groups,mode,requested,budget);
  if(!best)return {...empty('No compatible qualifying player props are available.'),exclusions:[...exclusions.values()]};
  const ordered=orderEntries(best.group);
  const selectedKeys=new Set(ordered.map(p=>p.key));
  const explanations=buildExclusions(pool,{...best,group:ordered},mode,requested,[...exclusions.values()].map(row=>row));
  const objective=objectiveOf(best,ordered);
  const shortfall=requested-ordered.length;
  const reason=shortfall?'Only '+ordered.length+' supported '+(mode==='across'?'plays from different games':mode==='custom'?'player markets in selected games':'player markets in this game')+' available; simulated yardage/reception legs must meet the '+MIN_RESEARCH_SCORE+'/100 research minimum and 50–75% hit band; no filler legs added. Pushes and void legs are not credited.'
   :'Research draft generated by exact expected-profit search. Pushes and void legs are not credited.';
  const legs=ordered.map(p=>p.raw);
  return {legs,requested,shortfall,reason,objective,jointFrequency:best.jointWin,estimate:best.estimated,expectedProfit:best.contribution-1,
   exclusions:explanations,legFrequencies:legs.map((c,index)=>({key:c.key||ordered[index].key,winFrequency:ordered[index].probability,count:null}))};
 }
 function rankedLegacy(candidates,now,requested,kind,base){
  const empty=reason=>({legs:[],requested,shortfall:requested,reason,objective:null,jointFrequency:null,estimate:false,exclusions:[]});
  const signatures=new Map(),ambiguous=new Set();
  for(const c of candidates){const key=fixtureId(c?.fixture);if(!key)continue;const signature=JSON.stringify([c.fixture.home,c.fixture.away,c.fixture.kickoff_at]);if(signatures.has(key)&&signatures.get(key)!==signature)ambiguous.add(key);else signatures.set(key,signature)}
  const pool=candidates.filter(c=>!ambiguous.has(fixtureId(c?.fixture))&&(kind==='anytime'?eligibleAnytime(c,now):eligiblePassTds(c,now)));
  const legs=top.select({candidates:pool},kind==='anytime'?'TD':'PTD',requested),shortfall=requested-legs.length;
  return {legs,requested,shortfall,reason:(shortfall?'Only '+legs.length+' qualifying '+(kind==='anytime'?'anytime-TD':'passing-TD')+' plays; no filler legs added. ':'')+base,objective:null,jointFrequency:null,estimate:false,exclusions:[]};
 }
 function tdGenerate(candidates,options,kind){
  const {now=Date.now(),count=kind==='anytime'?5:5,mode='free',gameId,gameIds,mainOnly=false,priceAware=false,priceScreen=false}=options||{};
  const requested=Number.isInteger(count)&&count>=2&&count<=10?count:5;
  const empty=reason=>({legs:[],requested,shortfall:requested,reason,objective:null,jointFrequency:null,estimate:false,exclusions:[]});
  const baseReason=kind==='anytime'?'Scores are research rankings, not touchdown probabilities.':'Passing-TD legs use shared game simulation outcomes in the ticket builder. This ranked list shows passing-TD research projections only; no estimated joint chance is invented.';
  if(!finite(now)||!Array.isArray(candidates)||typeof top?.select!=='function'||typeof board?.isReserveQuarterback!=='function')return empty(kind==='anytime'?'Current anytime-TD research rankings are unavailable. Scores are not touchdown probabilities.':'Current passing-TD research rankings are unavailable. Projections are not probabilities.');
  if(!['free','across','same','custom'].includes(mode))return empty('Choose a supported ticket type.');
  const selectedGames=new Set(Array.isArray(gameIds)?gameIds.map(id).filter(Boolean):[]);if(mode==='custom'&&!selectedGames.size)return empty('Select at least one matchup for a custom draft.');
  const selectedGame=id(gameId);if(mode==='same'&&!selectedGame)return empty('Choose a verified game for a same-game draft.');
  const scored=[];const exclusions=new Map();
  for(const c of scopedCandidates(candidates,{mode,gameId,gameIds,now})){
   const result=directEntry(c,now,{kind,mainOnly,priceAware:priceAware||priceScreen,priceScreen});
   if(!result.entry){exclusions.set(String(c?.key||''),{key:String(c?.key||''),name:c?.p?.player||'Player',market:c?.d?.label||c?.market,score:finite(c?.researchScore)?c.researchScore:null,reason:result.reason});continue;}
   scored.push(result.entry);
  }
  if(scored.length<2&&!mainOnly&&!priceAware&&!priceScreen)return rankedLegacy(candidates,now,requested,kind,baseReason);
  if(!scored.length)return {...empty(baseReason),exclusions:[...exclusions.values()]};
  const pool=resolvePlayerGames(scored,exclusions);
  const byGame=new Map();for(const p of pool){if(!byGame.has(p.game))byGame.set(p.game,[]);byGame.get(p.game).push(p);}
  const groups=[...byGame.entries()].sort((a,b)=>a[0].localeCompare(b[0]));
  const best=exactSearch(groups,mode,requested,{remaining:MAX_SUBSET_BUDGET});
  if(!best)return {...empty(baseReason),exclusions:[...exclusions.values()]};
  const ordered=orderEntries(best.group),objective=objectiveOf(best,ordered),shortfall=requested-ordered.length;
  const explanations=buildExclusions(pool,{...best,group:ordered},mode,requested,[...exclusions.values()]);
  const reason=shortfall?'Only '+ordered.length+' qualifying '+(kind==='anytime'?'anytime-TD':'passing-TD')+' plays; no filler legs added. '+(best.estimated?'Joint chance is estimated for Anytime TD legs from model single-leg probabilities; no simulated Anytime TD outcomes exist. ':baseReason)+' Pushes and void legs are not credited.'
   :(best.estimated?'Joint chance is estimated for Anytime TD legs from model single-leg probabilities; no simulated Anytime TD outcomes exist. ':'')+'Selected by exact expected-profit search. Pushes and void legs are not credited. Uncalibrated research only.';
  return {legs:ordered.map(p=>p.raw),requested,shortfall,reason,objective,jointFrequency:best.jointWin,estimate:best.estimated,expectedProfit:best.contribution-1,exclusions:explanations};
 }
 function generateAnytime(candidates,options={}){
  return tdGenerate(candidates,options,'anytime');
 }
 function generatePassTds(candidates,options={}){
  return tdGenerate(candidates,options,'pass');
 }
 function validGroup(group){
  const p=group?.parlay;if(!id(group?.gameId)||!p||!Number.isInteger(p.legs)||p.legs<1||p.legs>10)return false;
  if(group.estimated===true||p.estimated===true)return finite(p.allWinRate)&&p.allWinRate>=0&&p.allWinRate<=1&&finite(p.nonLossRate)&&p.nonLossRate>=p.allWinRate&&p.nonLossRate<=1&&
   finite(p.pushOnlyRate)&&Math.abs(p.pushOnlyRate-(p.nonLossRate-p.allWinRate))<=1e-12&&finite(p.lossRate)&&Math.abs(p.lossRate-(1-p.nonLossRate))<=1e-12;
  if(!Number.isSafeInteger(p.count)||p.count<1000)return false;
  const fields=['allWin','nonLoss','pushOnly','loss'];
  if(fields.some(name=>!Number.isSafeInteger(p[name+'Count'])||p[name+'Count']<0||p[name+'Count']>p.count||
   !finite(p[name+'Rate'])||p[name+'Rate']<0||p[name+'Rate']>1||Math.abs(p[name+'Rate']-p[name+'Count']/p.count)>1e-10))return false;
  return p.allWinCount<=p.nonLossCount&&p.allWinRate<=p.nonLossRate&&p.pushOnlyCount===p.nonLossCount-p.allWinCount&&p.lossCount===p.count-p.nonLossCount;
 }
 function combine(groups,{combinedOdds}={}){
  const empty=status=>({status,allWinRate:null,pushOnlyRate:null,lossRate:null,groups:[],independentGames:false,estimated:false,price:null,modelDifference:null,play:false,verifiedValue:false});
  if(!Array.isArray(groups)||!groups.length||groups.length>10||groups.some(group=>!validGroup(group))||new Set(groups.map(group=>id(group.gameId))).size!==groups.length)return empty('unavailable');
  const legs=groups.reduce((total,group)=>total+group.parlay.legs,0);if(legs<2||legs>10)return empty('unavailable');
  const entered=combinedOdds!==null&&combinedOdds!==undefined&&(typeof combinedOdds!=='string'||!!combinedOdds.trim());
  const price=entered&&(typeof combinedOdds==='number'||typeof combinedOdds==='string')?pricing?.quote(combinedOdds):null;
  if(entered&&!price)return empty('invalid-odds');
  // Dependence within each simulated game comes from its actual joint
  // outcomes. Distinct game groups are multiplied under an explicit
  // independence assumption; estimated groups are labeled as estimates.
  const allWinRate=groups.reduce((rate,group)=>rate*group.parlay.allWinRate,1);
  const nonLossRate=groups.reduce((rate,group)=>rate*group.parlay.nonLossRate,1);
  const pushOnlyRate=nonLossRate-allWinRate,lossRate=1-nonLossRate;
  const hasPushPath=pushOnlyRate>0;
  const estimated=groups.some(group=>group.estimated===true||group.parlay?.estimated===true);
  return {status:'ready',allWinRate,pushOnlyRate,lossRate,groups:[...groups],independentGames:groups.length>1,estimated,price,
   modelDifference:price&&!hasPushPath?allWinRate-price.implied:null,play:false,verifiedValue:false};
 }
 return {generate,generateAnytime,generatePassTds,combine,eligible,eligibleMainResearch,eligibleAnytime,eligiblePassTds,draftCandidate,exactSearch,groupSummary,groupEvaluation,summarizeTicket,
  modelProbability,actualQuote,buildExclusions,MAX_SUBSET_BUDGET,MIN_RESEARCH_SCORE,MIN_DRAFT_FREQUENCY,MAX_DRAFT_FREQUENCY};
});
