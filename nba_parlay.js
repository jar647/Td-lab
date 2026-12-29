/* NBA research drafts: supported roles, exact lines and shared game outcomes.
 * Priced research uses actual individual quote EV. Model frequencies are not calibrated odds. */
(function(root,factory){
 const api=factory(typeof module==='object'&&module.exports?require('./nba_prop_lines.js'):root.CookNBAPropLines);
 if(typeof module==='object'&&module.exports)module.exports=api;root.PropShopNBAParlay=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(lines){
 'use strict';
 const MIN_SAMPLES=1000,MAX_SAMPLES=100000,MAX_DRAFT_FREQUENCY=.60;
 const MAX_SUBSET_BUDGET=500000;
 const finite=value=>typeof value==='number'&&Number.isFinite(value);
 const id=value=>typeof value==='string'&&value.trim()?value.trim():Number.isSafeInteger(value)&&value>=0?String(value):null;
 const time=value=>typeof value==='string'&&/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)?Date.parse(value):NaN;
 const clamp=value=>Math.max(0,Math.min(1,value)),mean=values=>values.reduce((sum,x)=>sum+x,0)/Math.max(1,values.length);
 const LIMITS=[
  'Experimental shared-outcome frequencies, not calibrated win probabilities or a verified betting edge.',
  'Same-game results are counted from aligned simulated outcomes. Distinct game groups are combined under an explicit independence assumption.',
  'Actual Hard Rock prices can affect draft selection through model expected profit; they never change matchup scores or simulated outcomes. Model quantities are uncalibrated.',
  'Draft selection runs an exact search for maximum model expected profit on a 1-unit stake: joint all-win probability times the product of actual Hard Rock decimal odds minus 1. Ties go to the higher joint all-win probability. Generated slips use one prop per player, at most one leg per game in Different games mode, 50–60% simulated individual hit frequency and no filler legs. Pushes and void legs are not credited.'
 ];
 function sensitivity(prepared){
  const players=[...new Set(prepared.flatMap(p=>p.raw.availabilitySensitivity?.type==='equal_weight_in_out'
   ?(p.raw.availabilitySensitivity.players||[]).filter(x=>typeof x==='string'&&x.trim()):[]))];
  const used=prepared.some(p=>p.raw.availabilitySensitivity?.type==='equal_weight_in_out');
  return {used,players,type:used?'equal_weight_in_out':null,probabilityValidated:false};
 }
 function disclosures(prepared){
  const availabilitySensitivity=sensitivity(prepared),limits=[...LIMITS];
  if(availabilitySensitivity.used)limits.push('Game outcomes include equally weighted in/out sensitivity'+
   (availabilitySensitivity.players.length?' for '+availabilitySensitivity.players.join(', '):' for uncertain teammates')+
   '. These weights are not estimated real-world participation probabilities.');
  return {availabilitySensitivity,limits};
 }
 function empty(reason,{requested=0,legs=[],mode=null,gameId=null}={}){
  return {available:false,status:'PASS',legs,requested,shortfall:Math.max(0,requested-legs.length),mode,gameId,
   jointFrequency:null,nonLossFrequency:null,pushFrequency:null,lossFrequency:null,
   gameGroups:[],correlations:[],legFrequencies:[],independentGames:false,calibrated:false,play:false,reason,...disclosures(legs.map(raw=>({raw})))};
 }
 function components(c){
  const r=c.roleEvidence||{},observed=c.selectedLineEvidence;
  const exactHistory=c.mainResearch?lines.evaluateSide(r.selectionSamples?.[lines.canonical(c.market)],c.line,c.side):null;
  return {matchup:clamp(c.score/100),stability:.75*(1-clamp((r.minutesHigh-r.minutesLow)/6))+.25*clamp(r.projectedMinutes/36),
   consistency:exactHistory?.available?clamp(exactHistory.winFrequency):observed?.sampleKind==='role_adjusted_history'&&finite(observed.frequency)?clamp(observed.frequency):0,
   reliability:clamp(r.historyGames/12)};
 }
 function prepare(raw,now,report=()=>{}){
  const reject=reason=>{report(reason);return null;};
  const c=raw,g=c?.game,r=c?.roleEvidence,market=lines?.canonical(c?.market);
  if(!c||!g||!r||!lines.selectionMarket(market)||!id(c.key)||!id(c.playerId)||!id(c.gameId)||id(g.id)!==id(c.gameId)||
   typeof c.name!=='string'||!c.name.trim()||!['over','under'].includes(c.side)||c.eligible!==true||c.reviewRequired||c.parlayEligible===false||
   !finite(c.score)||c.score<lines.minimumScore(c.market,c.side)||c.score>100||!finite(c.line)||c.line<.5||c.line>400||
   c.matchupRating?.score!==undefined&&c.matchupRating.score!==c.score||
   c.side==='under'&&!lines.underEvidence(c)&&!lines.mainResearchSupported(c))return reject('Unsupported selection, matchup rating, or line.');
  if(g.status!=='STATUS_SCHEDULED'||typeof g.home!=='string'||!g.home.trim()||typeof g.away!=='string'||!g.away.trim()||g.home===g.away||
   ![g.home,g.away].includes(c.team)||c.opponent!==undefined&&c.opponent!==(c.team===g.home?g.away:g.home))return reject('Fixture or team identity could not be verified.');
  const tip=time(g.date);if(!Number.isFinite(tip)||tip<=now||tip-now>7*86400000)return reject('Fixture is outside the upcoming window.');
  const supported=new Set(['NOT LISTED','ACTIVE','AVAILABLE','PROBABLE']);
  if(id(r.playerId)!==id(c.playerId)||r.team!==c.team||r.eligible!==true||r.roleStatus!=='SUPPORTED'||!supported.has(String(r.status||'').toUpperCase())||
   c.status!==undefined&&!supported.has(String(c.status).toUpperCase())||
   !finite(r.projectedMinutes)||!finite(r.minutesLow)||!finite(r.minutesHigh)||r.minutesLow<20||r.minutesHigh>48||
   r.minutesHigh<r.minutesLow||r.minutesHigh-r.minutesLow>6||r.projectedMinutes<r.minutesLow-.01||r.projectedMinutes>r.minutesHigh+.01||
   !Number.isInteger(r.historyGames)||r.historyGames<5||!Array.isArray(r.holdReasons)||r.holdReasons.length)return reject('Availability, minutes or prior role evidence failed verification.');
  const inputs=c.inputTimes;if(!inputs||typeof inputs!=='object')return reject('Missing input timestamps.');
  const stamps={};for(const [key,hours]of [['games',12],['injuries',tip-now<=90*60000?.25:12],['rosters',72]]){
   const stamp=time(inputs[key]);if(!Number.isFinite(stamp)||stamp>now+300000||now-stamp>hours*3600000)return reject('Missing or stale '+key+' snapshot.');stamps[key]=stamp;
  }
  // A current candidate cannot rehabilitate roles built from different feeds.
  if(r.inputTimes!==undefined&&(!r.inputTimes||typeof r.inputTimes!=='object'||
   Object.keys(stamps).some(key=>time(r.inputTimes[key])!==stamps[key])))return reject('Role and candidate snapshots disagree.');
  if(!Array.isArray(c.samples)||c.samples.length<MIN_SAMPLES||c.samples.length>MAX_SAMPLES||c.samples.some(x=>!finite(x)||x<0))return reject('Insufficient valid simulation draws.');
  const settlement=lines.evaluateSide(c.samples,c.line,c.side);if(!settlement.available)return reject(settlement.reason);
  const win=new Uint8Array(c.samples.length),nonLoss=new Uint8Array(c.samples.length);
  const winBits=new Uint32Array(Math.ceil(c.samples.length/32));
  for(let i=0;i<c.samples.length;i++){win[i]=Number(c.side==='under'?c.samples[i]<c.line:c.samples[i]>c.line);nonLoss[i]=Number(c.side==='under'?c.samples[i]<=c.line:c.samples[i]>=c.line);if(win[i])winBits[i>>>5]|=1<<(i&31)}
  return {raw:c,key:id(c.key),playerId:id(c.playerId),gameId:id(c.gameId),market,
   tip,fixture:JSON.stringify([g.home,g.away,tip]),source:JSON.stringify(stamps),set:id(c.outcomeSetId),
   win,winBits,nonLoss,settlement,probability:settlement.winFrequency,
   components:components(c)};
 }
 function ambiguousGames(pool){
  const fixtures=new Map(),physical=new Map(),bad=new Set();
  for(const p of pool){
   if(fixtures.has(p.gameId)&&fixtures.get(p.gameId)!==p.fixture)bad.add(p.gameId);else fixtures.set(p.gameId,p.fixture);
   if(physical.has(p.fixture)&&physical.get(p.fixture)!==p.gameId){bad.add(p.gameId);bad.add(physical.get(p.fixture))}else physical.set(p.fixture,p.gameId);
  }
  return bad;
 }
 function bitCount(bits){
  bits-= (bits>>>1)&0x55555555;
  bits=(bits&0x33333333)+((bits>>>2)&0x33333333);
  return (((bits+(bits>>>4))&0x0f0f0f0f)*0x01010101)>>>24;
 }
 function groupMetrics(group,details=true){
  const first=group[0],count=first.win.length;
  if(group.some(p=>p.fixture!==first.fixture||p.source!==first.source||p.win.length!==count)||
   group.length>1&&(!first.set||group.some(p=>p.set!==first.set)))return null;
  if(group.length===1){const s=first.settlement;return {gameId:first.gameId,legs:1,sampleCount:count,outcomeSetId:first.set,
   allWinCount:s.wins,nonLossCount:s.wins+s.pushes,pushCount:s.pushes,lossCount:s.losses,
   allWinFrequency:s.winFrequency,nonLossFrequency:s.winFrequency+s.pushFrequency,
   pushFrequency:s.pushFrequency,lossFrequency:s.lossFrequency,correlations:[]};}
  if(!details){
   let wins=0;
   for(let i=0;i<first.winBits.length;i++){
    let bits=first.winBits[i];
    for(let j=1;j<group.length&&bits;j++)bits&=group[j].winBits[i];
    wins+=bitCount(bits);
   }
   return {gameId:first.gameId,legs:group.length,allWinFrequency:wins/count,nonLossFrequency:wins/count,correlations:[]};
  }
  let allWinCount=0,nonLossCount=0;const correlations=[];
  for(let i=0;i<count;i++){
   let won=true,notLost=true;for(const p of group){won=won&&!!p.win[i];notLost=notLost&&!!p.nonLoss[i]}
   allWinCount+=Number(won);nonLossCount+=Number(notLost);
  }
  for(let a=0;a<group.length;a++)for(let b=a+1;b<group.length;b++){
   const x=group[a],y=group[b];let wins=0;for(let i=0;i<count;i++)wins+=Number(x.win[i]&&y.win[i]);
   const shared=wins/count,independent=x.probability*y.probability;
   const denominator=Math.sqrt(x.probability*(1-x.probability)*y.probability*(1-y.probability));
   correlations.push({a:x.key,b:y.key,gameId:first.gameId,sharedHitFrequency:shared,
    independentHitFrequency:independent,ratio:independent?shared/independent:null,
    coefficient:denominator?(shared-independent)/denominator:null});
  }
  return {gameId:first.gameId,legs:group.length,sampleCount:count,outcomeSetId:first.set,
   allWinCount,nonLossCount,pushCount:nonLossCount-allWinCount,lossCount:count-nonLossCount,
   allWinFrequency:allWinCount/count,nonLossFrequency:nonLossCount/count,
   pushFrequency:(nonLossCount-allWinCount)/count,lossFrequency:1-nonLossCount/count,correlations};
 }
 function metrics(prepared,cache){
  const byGame=new Map();for(const p of prepared){if(!byGame.has(p.gameId))byGame.set(p.gameId,[]);byGame.get(p.gameId).push(p)}
  const groups=[];for(const group of byGame.values()){const key=cache?JSON.stringify(group.map(p=>p.key)):null;
   const result=cache?.has(key)?cache.get(key):groupMetrics(group,!cache);if(cache&&!cache.has(key)){if(cache.size>=4096)cache.clear();cache.set(key,result);}
   if(!result)return null;groups.push(result)}
  const jointFrequency=groups.reduce((n,g)=>n*g.allWinFrequency,1),nonLossFrequency=groups.reduce((n,g)=>n*g.nonLossFrequency,1);
  return {jointFrequency,nonLossFrequency,pushFrequency:nonLossFrequency-jointFrequency,
   lossFrequency:1-nonLossFrequency,gameGroups:groups,correlations:groups.flatMap(g=>g.correlations),independentGames:groups.length>1};
 }
 function describe(prepared,result){
  return prepared.map(p=>({...p.raw,probability:p.probability,pushProbability:p.settlement.pushFrequency,
   lossProbability:p.settlement.lossFrequency,
   parlayReason:p.raw.score+'/100 matchup; '+p.raw.roleEvidence.minutesLow.toFixed(1)+'–'+p.raw.roleEvidence.minutesHigh.toFixed(1)+
    ' supported minutes; '+(100*p.probability).toFixed(1)+'% of the exact-line simulation sample. '+
    (result.gameGroups.find(g=>g.gameId===p.gameId).legs>1?'Evaluated jointly with the other legs in this game.':'Adds a distinct game exposure.') }));
 }
 function evaluate(legs,{now=Date.now(),research=false}={}){
  if(!finite(now)||!Array.isArray(legs)||legs.length<(research?1:2)||legs.length>10)return empty('A parlay requires two to ten supported exact-line legs.',{requested:Array.isArray(legs)?legs.length:0});
  const prepared=legs.map(c=>prepare(c,now));
  if(prepared.some(p=>!p))return empty('A selected player, line, role, source timestamp or upcoming fixture is no longer supported.',{requested:legs.length});
  if(new Set(prepared.map(p=>p.key)).size!==prepared.length)return empty('Selected legs must have distinct, unambiguous identities.',{requested:legs.length});
  if(prepared.some((p,i)=>prepared.slice(0,i).some(q=>p.playerId===q.playerId&&(p.gameId!==q.gameId||p.market===q.market))))return empty('Use one line per player market and one verified fixture per player.',{requested:legs.length});
  if(ambiguousGames(prepared).size)return empty('The game identities or kickoff records are ambiguous.',{requested:legs.length});
  const result=metrics(prepared);if(!result)return empty('Same-game legs require the same aligned outcome batch and source records.',{requested:legs.length});
  return {available:true,status:'READY',legs:describe(prepared,result),requested:legs.length,shortfall:0,...result,
   legFrequencies:prepared.map(p=>({key:p.key,winFrequency:p.probability,pushFrequency:p.settlement.pushFrequency,lossFrequency:p.settlement.lossFrequency,count:p.win.length})),
   calibrated:false,play:false,reason:result.independentGames?'Exact-line game groups evaluated; separate games are assumed independent.':'All legs counted from the same aligned game simulations.',...disclosures(prepared)};
 }
 function evaluateLeg(leg,{now=Date.now()}={}){
  const p=finite(now)?prepare(leg,now):null;
  if(!p)return {available:false,reason:'The exact line or current player/source evidence is unsupported.',winFrequency:null,pushFrequency:null,lossFrequency:null};
  return {...p.settlement,leg:{...p.raw,probability:p.probability,pushProbability:p.settlement.pushFrequency,
   lossProbability:p.settlement.lossFrequency},calibrated:false};
 }
 function americanDecimal(raw){
  if(!Number.isSafeInteger(raw)||Math.abs(raw)<100||Math.abs(raw)>100000)return null;
  return raw>0?1+raw/100:1+100/-raw;
 }
 function legDecimal(p,requireActual){
  const raw=[p.raw?.mainOdds,p.raw?.americanOdds,p.raw?.priceOdds].find(value=>americanDecimal(value)!==null);
  const decimal=raw===undefined?null:americanDecimal(raw);
  if(decimal!==null)return decimal;
  return requireActual?null:1/p.probability;
 }
 function signedPercent(value){return (value>=0?'+':'')+(100*value).toFixed(1)+'%';}
 function optionKey(group){return group.map(p=>p.key).join('\u0001');}
 function tieQuality(group){
  return group.reduce((total,p)=>total+p.probability+p.components.matchup+p.components.stability+p.components.consistency+p.components.reliability,0);
 }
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
 // Find the best subset of each leg count inside one game. Same-game
 // probabilities come from the shared bit vectors; cross-game subsets use
 // one leg per game. Normal pools are searched exactly; a deterministic
 // subset budget caps pathological pools without changing normal answers.
 function gameOptions(rows,maxLegs,budget){
  const sorted=[...rows].sort((a,b)=>b.probability*b.decimalOdds-a.probability*b.decimalOdds||a.key.localeCompare(b.key));
  if(maxLegs===1){
   let best=null;
   for(const p of sorted){const chance=Number.isFinite(p.moneyProbability)?p.moneyProbability:p.probability;
    const option={legs:1,group:[p],jointWin:chance,oddsProduct:p.decimalOdds,
     contribution:chance*p.decimalOdds,quality:tieQuality([p]),key:p.key};if(betterOption(option,best))best=option;}
   return best?new Map([[1,best]]):new Map();
  }
  const candidates=sorted,options=new Map();
  function visit(start,group,bits,odds,usedPlayers,usedNames){
   if(group.length>=maxLegs)return;
   for(let i=start;i<candidates.length;i++){
    if(budget.remaining<=0)return;
    const p=candidates[i],name=personKey(p.raw);
    if(usedPlayers.has(p.playerId)||usedNames.has(name))continue;
    if(group.length){
     const first=group[0];
     if(p.fixture!==first.fixture||p.source!==first.source||p.win.length!==first.win.length||!p.set||p.set!==first.set)continue;
     if(typeof budget.compatible==='function'&&group.some(q=>!budget.compatible(q,p)))continue;
    }
    budget.remaining--;
    const count=p.win.length;
    let nextBits,nextWins;
    if(!group.length){nextBits=p.winBits;nextWins=p.settlement.wins;}
    else{
     nextBits=new Uint32Array(bits.length);nextWins=0;
     for(let j=0;j<bits.length;j++){const word=bits[j]&p.winBits[j];nextBits[j]=word;nextWins+=bitCount(word);}
    }
    if(nextWins>0){
     const nextGroup=[...group,p],nextJoint=nextWins/count,nextOdds=odds*p.decimalOdds;
     const conservativeScale=nextGroup.reduce((value,leg)=>{
      const raw=leg.probability,money=Number.isFinite(leg.moneyProbability)?leg.moneyProbability:raw;
      return value*(raw>0?money/raw:1);
     },1);
     const pricedJoint=Math.min(1,nextJoint*conservativeScale);
     const option={legs:nextGroup.length,group:nextGroup,jointWin:pricedJoint,rawJointWin:nextJoint,oddsProduct:nextOdds,
      contribution:pricedJoint*nextOdds,quality:tieQuality(nextGroup),key:optionKey(nextGroup)};
     if(betterOption(option,options.get(option.legs)))options.set(option.legs,option);
     if(nextGroup.length<maxLegs&&budget.remaining>0){
      usedPlayers.add(p.playerId);usedNames.add(name);
      visit(i+1,nextGroup,nextBits,nextOdds,usedPlayers,usedNames);
      usedPlayers.delete(p.playerId);usedNames.delete(name);
     }
    }
   }
  }
  visit(0,[],null,1,new Set(),new Set());
  return options;
 }
 function exactSearch(groups,mode,target,budget){
  if(mode==='sgp'){
   const options=gameOptions(groups[0]?.[1]||[],target,budget);
   for(let size=target;size>=1;size--){
    const option=options.get(size);
    if(option)return {legs:size,group:option.group,jointProduct:option.jointWin,
     profitProduct:option.contribution,quality:option.quality,key:option.key};
   }
   return null;
  }
  let states=new Map([['0|0',{legs:0,games:0,profitProduct:1,jointProduct:1,quality:0,group:[],key:''}]]);
  for(const [game,rows] of groups){
   const options=gameOptions(rows,mode==='cross_game'?1:target,budget);
   const choices=[{empty:true,legs:0,group:[],jointWin:1,contribution:1,quality:0},...options.values()];
   const next=new Map();
   for(const state of states.values())for(const choice of choices){
    const legs=state.legs+choice.legs;
    if(legs>target)continue;
    const games=Math.min(2,state.games+(choice.legs>0?1:0));
    const group=choice.empty?state.group:state.group.concat(choice.group);
    const candidate={legs,games,profitProduct:state.profitProduct*choice.contribution,
     jointProduct:state.jointProduct*choice.jointWin,quality:state.quality+choice.quality,group,key:optionKey(group)};
    const stateKey=legs+'|'+games;
    if(betterState(candidate,next.get(stateKey)))next.set(stateKey,candidate);
   }
   states=next;
  }
  for(let size=target;size>=1;size--){
   let best=null;
   for(const state of states.values()){
    if(state.legs!==size)continue;
    if(mode==='multi_game'&&size>1&&state.games<2)continue;
    if(betterState(state,best))best=state;
   }
   if(best)return best;
  }
  return null;
 }
 // A defensive name/team identity also catches inconsistent provider IDs.
 const personKey=c=>[String(c.team||'').trim().toLowerCase(),String(c.name||'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]/g,'')].join('|');
 function uniqueDraft(legs){const ids=new Set(),names=new Set();return Array.isArray(legs)&&legs.every(c=>{const key=id(c?.playerId),name=c&&personKey(c);if(!key||!name||ids.has(key)||names.has(name))return false;ids.add(key);names.add(name);return true;});}
 function conflict(combo,p,mode){
  for(const q of combo){
   if(q.playerId===p.playerId||personKey(q.raw)===personKey(p.raw))return 'One prop per player in a generated parlay; another market for this player fits the draft better.';
   if(q.gameId!==p.gameId)continue;
   if(mode==='cross_game')return 'Different-games mode allows one leg per game.';
   if(p.source!==q.source||p.win.length!==q.win.length||!p.set||p.set!==q.set)return 'Same-game simulation batches do not align.';
  }
  return '';
 }
 function draftLineIssue(market,line,frequency){return lines.researchLineIssue(market,line,frequency)||(frequency>MAX_DRAFT_FREQUENCY?'Simulated hit frequency exceeds the 60% generator ceiling.':null);}
 function generate(candidates,{count=3,mode='cross_game',gameId,now=Date.now(),priceAware=false,mainOnly=false}={}){
  const requested=Number.isInteger(count)&&count>=2&&count<=10?count:0,selectedGame=id(gameId);
  const fail=reason=>empty(reason,{requested,mode,gameId:selectedGame});
  if(!requested)return fail('Choose two to ten legs.');
  if(!['cross_game','multi_game','sgp'].includes(mode))return fail('Choose distinct games or a selected same-game parlay.');
  if(mode==='sgp'&&!selectedGame)return fail('Choose a verified game for the same-game draft.');
  if(!finite(now)||!Array.isArray(candidates)||typeof lines?.evaluate!=='function')return fail('Current supported NBA outcomes are unavailable.');
  const requireActualPrice=priceAware||mainOnly;
  const exclusions=new Map(),prepared=[];
  const exclude=(c,reason)=>exclusions.set(String(c?.key||''),{key:String(c?.key||''),name:String(c?.name||'Player'),market:String(c?.market||''),score:finite(c?.score)?c.score:null,reason});
  for(const raw of candidates){
   let c=raw;
   if(c?.mainResearch&&!requireActualPrice){exclude(c,"Exact main quote required for price-free matchup research.");continue;}
   if(priceAware&&(!finite(c?.priceEv)||c.priceEv<=0))continue;
   // An UNDER alternate may be easier than the intended draft band. Choose
   // a competitive strict line from the same draws, never change its rating.
   if(!mainOnly&&!priceAware&&lines.underEvidence(c)){
    const exact=lines.evaluateSide(c.samples,c.line,c.side);
    if(exact.available&&exact.winFrequency>MAX_DRAFT_FREQUENCY){
     const target=lines.competitive(c);
     if(target&&target.line>=lines.minimum(c.market)-.5)c={...c,line:target.line,probability:target.frequency,linePolicy:target.policy,selectedLineEvidence:{...target,available:true,offered:false}};
    }
   }
   if(!lines.recommendationAllowed(c?.market,c?.side)){exclude(c,'Only active player-prop markets and supported directions are eligible.');continue;}
   const p=prepare(c,now,reason=>exclude(c,reason));
   if(p)prepared.push(p);
  }
  const bad=ambiguousGames(prepared),unique=new Map(),keys=new Map(),ambiguousKeys=new Set();
  // Only compare simulation arrays when a key actually repeats. Exact
  // element comparisons preserve ambiguity detection without serializing
  // large outcome arrays for every unique candidate.
  const signature=p=>JSON.stringify([p.playerId,p.gameId,p.raw.team,p.market,p.raw.side,p.raw.line,p.raw.score,p.fixture,p.source,p.set,
    p.raw.roleEvidence.projectedMinutes,p.raw.roleEvidence.minutesLow,p.raw.roleEvidence.minutesHigh,p.raw.roleEvidence.historyGames,p.components]);
  const sameSamples=(a,b)=>a===b||a.length===b.length&&a.every((x,i)=>x===b[i]);
  for(const p of prepared){
   const prior=keys.get(p.key);
   if(!prior){keys.set(p.key,p);continue;}
   if(signature(prior)!==signature(p)||!sameSamples(prior.raw.samples,p.raw.samples))ambiguousKeys.add(p.key);
  }
  for(const p of prepared){
   if(bad.has(p.gameId)||ambiguousKeys.has(p.key)){exclude(p.raw,'Conflicting fixture or candidate records.');continue;}
   if(mode==='sgp'&&p.gameId!==selectedGame){exclude(p.raw,'Outside the selected same-game matchup.');continue;}
   const lineIssue=draftLineIssue(p.market,p.raw.line,p.probability);
   if(lineIssue){exclude(p.raw,lineIssue);continue;}
   const actualDecimal=legDecimal(p,true),decimal=actualDecimal??(requireActualPrice?null:1/p.probability);
   if(decimal===null){exclude(p.raw,'Fresh Hard Rock price is required for model expected profit.');continue;}
   if(requireActualPrice){
    const need=(1-(p.settlement.pushFrequency||0))/decimal;
    if(!(p.probability>need)){exclude(p.raw,mainOnly?'Model chance is not above the Hard Rock main-line price chance.':'Model chance is not above the price chance.');continue;}
   }
   p.decimalOdds=decimal;p.actualPrice=actualDecimal!==null;
   if(!unique.has(p.key))unique.set(p.key,p);
  }
  // One prop per player cannot span two different fixtures.
  const identityGames=new Map();
  for(const p of unique.values())for(const key of ['id|'+p.playerId,'name|'+personKey(p.raw)]){
   if(!identityGames.has(key))identityGames.set(key,new Set());
   identityGames.get(key).add(p.gameId);
  }
  const pool=[];
  for(const p of unique.values()){
   if(['id|'+p.playerId,'name|'+personKey(p.raw)].some(key=>identityGames.get(key).size>1)){
    exclude(p.raw,'Conflicting fixture or player identity records.');continue;
   }
   pool.push(p);
  }
  pool.sort((a,b)=>a.key.localeCompare(b.key));
  const byGame=new Map();
  for(const p of pool){if(!byGame.has(p.gameId))byGame.set(p.gameId,[]);byGame.get(p.gameId).push(p);}
  const groups=[...byGame.entries()].sort((a,b)=>a[0].localeCompare(b[0]));
  const best=exactSearch(groups,mode,requested,{remaining:MAX_SUBSET_BUDGET});
  if(best){
   const ordered=[...best.group].sort((a,b)=>b.probability*b.decimalOdds-a.probability*a.decimalOdds||
    (finite(b.raw.valueGap)?b.raw.valueGap:-Infinity)-(finite(a.raw.valueGap)?a.raw.valueGap:-Infinity)||a.key.localeCompare(b.key));
   const actualPrices=ordered.every(p=>p.actualPrice),expectedProfit=best.profitProduct-1;
   const objective={expectedProfit,jointWinProbability:best.jointProduct,jointFrequency:best.jointProduct,
    score:expectedProfit,actualPrices,priceSource:actualPrices?'hardrock':'fair_model',
    definition:'Model expected profit for a 1-unit stake equals joint all-win probability times the product of actual Hard Rock decimal odds minus 1. Selection is the exact maximum for the qualified pool; ties go to the higher joint all-win probability. Pushes and void legs are not credited.'};
   const selected=new Set(ordered.map(p=>p.key)),lowest=Math.min(...ordered.map(p=>p.raw.score)),cache=new Map();
   const ticketSummary=combo=>{
    const result=metrics(combo,cache);
    if(!result||!(result.jointFrequency>0))return null;
    const oddsProduct=combo.reduce((total,p)=>total*p.decimalOdds,1);
    return {expectedProfit:result.jointFrequency*oddsProduct-1,joint:result.jointFrequency};
   };
   const completeTicket=ordered.length===requested;
   for(const p of pool){
    if(selected.has(p.key)){exclusions.delete(p.key);continue;}
    if(p.raw.score<lowest)continue;
    let reason=conflict(ordered,p,mode);
    if(!reason&&completeTicket){
     let bestAlternative=null;
     for(let drop=0;drop<ordered.length;drop++){
      const nextCombo=ordered.filter((_,i)=>i!==drop).concat(p);
      let compatible=true;
      for(let i=0;i<nextCombo.length&&compatible;i++)for(let j=i+1;j<nextCombo.length&&compatible;j++){
       if(conflict([nextCombo[i]],nextCombo[j],mode))compatible=false;
      }
      if(!compatible)continue;
      const summary=ticketSummary(nextCombo);
      if(summary&&(!bestAlternative||summary.expectedProfit>bestAlternative.expectedProfit||
       summary.expectedProfit===bestAlternative.expectedProfit&&summary.joint>bestAlternative.joint))bestAlternative=summary;
     }
     if(bestAlternative){
      if(bestAlternative.expectedProfit<expectedProfit-1e-12)
       reason='Adding this prop lowers the ticket\'s model expected profit (best ticket with it: '+signedPercent(bestAlternative.expectedProfit)+' vs '+signedPercent(expectedProfit)+').';
      else if(bestAlternative.joint<best.jointProduct-1e-12)
       reason='Adding this prop ties the ticket\'s model expected profit but lowers the joint all-win chance ('+(100*bestAlternative.joint).toFixed(1)+'% vs '+(100*best.jointProduct).toFixed(1)+'%).';
      else reason='Other compatible legs form the same exact best ticket under the deterministic tie-break.';
     }else reason='Adding this prop has no shared winning simulation draws or cannot improve the ticket\'s model expected profit.';
    }else if(!reason&&ordered.length<requested){
     const added=[...ordered,p];
     if(!conflict(ordered,p,mode)&&!ticketSummary(added))reason='The combination has no shared winning simulation draws.';
    }
    exclude(p.raw,reason||'Other compatible legs form a larger draft.');
   }
   const explanations=[...exclusions.values()].sort((a,b)=>(b.score??-1)-(a.score??-1)||a.key.localeCompare(b.key));
   const ticketMetrics=metrics(ordered),legs=describe(ordered,ticketMetrics),shortfall=requested-legs.length;
   const reason=actualPrices
    ?'Selected by exact search for the maximum model expected profit at actual Hard Rock prices; ties go to the higher joint all-win chance. Pushes and void legs are not credited.'
    :'No actual Hard Rock prices were supplied; exact search used fair model prices and maximized joint all-win chance. Pushes and void legs are not credited.';
   if(shortfall)return {...empty('Only '+legs.length+' compatible qualified '+(legs.length===1?'leg is':'legs are')+' available; no filler was added and no complete-ticket percentage is supplied. Pushes and void legs are not credited.',{requested,legs,mode,gameId:selectedGame}),
    exclusions:explanations,objective,
    legFrequencies:ordered.map(p=>({key:p.key,winFrequency:p.probability,pushFrequency:p.settlement.pushFrequency,lossFrequency:p.settlement.lossFrequency,count:p.win.length}))};
   return {...evaluate(legs,{now}),requested,shortfall:0,mode,gameId:selectedGame,objective,exclusions:explanations,reason};
  }
  const explanations=[...exclusions.values()].sort((a,b)=>(b.score??-1)-(a.score??-1)||a.key.localeCompare(b.key));
  return {...fail('No compatible qualifying player props are available.'),exclusions:explanations};
 }
 return {generate,draftLineIssue,MAX_DRAFT_FREQUENCY,uniqueDraft,components,evaluate,evaluateResearch:(legs,options={})=>evaluate(legs,{...options,research:true}),evaluateLeg,prepare,exactSearch,MAX_SUBSET_BUDGET,MIN_SAMPLES,LIMITS:[...LIMITS]};
});

