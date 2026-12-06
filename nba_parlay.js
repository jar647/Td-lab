/* NBA research drafts: supported roles, exact lines and shared game outcomes.
 * Optional quoted-price ranking does not change matchup ratings. Model frequencies are not calibrated odds. */
(function(root,factory){
 const api=factory(typeof module==='object'&&module.exports?require('./nba_prop_lines.js'):root.CookNBAPropLines);
 if(typeof module==='object'&&module.exports)module.exports=api;root.PropShopNBAParlay=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(lines){
 'use strict';
 const MIN_SAMPLES=1000,MAX_SAMPLES=100000,BEAM=64;
 const WEIGHTS=Object.freeze({simulation:.40,matchup:.30,stability:.15,consistency:.10,reliability:.05});
 const PRICE_WEIGHTS=Object.freeze({simulation:.25,matchup:.30,value:.20,stability:.10,consistency:.10,reliability:.05});
 const finite=value=>typeof value==='number'&&Number.isFinite(value);
 const id=value=>typeof value==='string'&&value.trim()?value.trim():Number.isSafeInteger(value)&&value>=0?String(value):null;
 const time=value=>typeof value==='string'&&/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)?Date.parse(value):NaN;
 const clamp=value=>Math.max(0,Math.min(1,value)),mean=values=>values.reduce((sum,x)=>sum+x,0)/Math.max(1,values.length);
 const LIMITS=[
  'Experimental shared-outcome frequencies, not calibrated win probabilities or a verified betting edge.',
  'Same-game results are counted from aligned simulated outcomes. Distinct game groups are combined under an explicit independence assumption.',
  'Default lines are research targets until the actual sportsbook line is entered. Prices never influence matchup scores. Quoted-price drafts use individual prices, not an invented combined SGP price.',
  'Draft ranking combines joint simulated outcomes, matchup score, minutes stability, historical line consistency and sample coverage. Generated slips use at most one prop per player.'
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
  return {matchup:clamp(c.score/100),stability:.75*(1-clamp((r.minutesHigh-r.minutesLow)/6))+.25*clamp(r.projectedMinutes/36),
   consistency:observed?.sampleKind==='role_adjusted_history'&&finite(observed.frequency)?clamp(observed.frequency):0,
   reliability:clamp(r.historyGames/12)};
 }
 function prepare(raw,now,report=()=>{}){
  const reject=reason=>{report(reason);return null;};
  const c=raw,g=c?.game,r=c?.roleEvidence,market=lines?.canonical(c?.market);
  if(!c||!g||!r||!lines.selectionMarket(market)||!id(c.key)||!id(c.playerId)||!id(c.gameId)||id(g.id)!==id(c.gameId)||
   typeof c.name!=='string'||!c.name.trim()||!['over','under'].includes(c.side)||c.eligible!==true||c.reviewRequired||c.parlayEligible===false||
   !finite(c.score)||c.score<lines.minimumScore(c.market,c.side)||c.score>100||!finite(c.line)||c.line<.5||c.line>400||
   c.matchupRating?.score!==undefined&&c.matchupRating.score!==c.score||
   c.side==='under'&&(c.matchupRating?.side!=='under'||c.selectedLineEvidence?.side!=='under'))return reject('Unsupported selection, matchup rating, or line.');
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
 function weightedScore(factors,weights=WEIGHTS){
  return Object.keys(weights).reduce((total,key)=>total+weights[key]*(factors[key]??0),0);
 }
 function utility(prepared,result,weights){
  const factors={simulation:Math.pow(result.jointFrequency,1/prepared.length)};
  for(const key of ['matchup','stability','consistency','reliability'])factors[key]=mean(prepared.map(p=>p.components[key]));
  if(Object.hasOwn(weights,'value'))factors.value=mean(prepared.map(p=>p.components.value??0));
  return {score:weightedScore(factors,weights),factors,weights,meanMatchupScore:100*factors.matchup,
   definition:'Weighted ranking with simulated all-legs hit frequency normalized per leg. Same-game dependence is included in the joint simulation.'};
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
 // Match current quotes by exact fixture, player, market and offered line.
 function quotedCandidates(candidates,quotes,now,maxLegPrice=-200){
  const out=[],byIdentity=new Map();
  if(!Number.isInteger(maxLegPrice)||maxLegPrice> -100||maxLegPrice< -1000||!Array.isArray(quotes))return out;
  const identity=(g,p,m)=>JSON.stringify([String(g),String(p),lines.canonical(m)]);
  for(const q of quotes){
   if(!q||q.side!=='over'||!['hardrockbet','manual'].includes(q.bookmaker))continue;
   const age=now-time(q.observed_at);
   if(!Number.isFinite(age)||age<0||age>(q.bookmaker==='manual'?15:60)*60000)continue;
   if(!finite(q.line)||q.line<.5||q.line>400||!Number.isInteger(q.line*2)||!Number.isSafeInteger(q.american_odds)||Math.abs(q.american_odds)<100||Math.abs(q.american_odds)>100000)continue;
   const key=identity(q.game_id,q.player_id,q.market);
   if(!byIdentity.has(key))byIdentity.set(key,[]);
   byIdentity.get(key).push(q);
  }
  for(const c of candidates){
   const market=lines.canonical(c.market);
   if(!lines.recommendationAllowed(market,c.side))continue;
   const newest=new Map(),ambiguous=new Set();
   for(const q of byIdentity.get(identity(c.gameId,c.playerId,market))||[]){
    const prior=newest.get(q.line);
    if(!prior||time(q.observed_at)>time(prior.observed_at)){newest.set(q.line,q);ambiguous.delete(q.line);}
    else if(time(q.observed_at)===time(prior.observed_at)&&q.american_odds!==prior.american_odds)ambiguous.add(q.line);
   }
   for(const q of newest.values()){
    if(ambiguous.has(q.line)||q.american_odds<maxLegPrice)continue;
    const result=lines.evaluateSide(c.samples,q.line,'over');
    if(!result.available||lines.researchLineIssue(market,q.line,result.winFrequency))continue;
    const decimal=q.american_odds>0?1+q.american_odds/100:1+100/(-q.american_odds),implied=1/decimal;
    const edge=result.winFrequency-implied*(1-result.pushFrequency);
    if(!(edge>0))continue;
    const historical=lines.evaluateSide(c.roleEvidence?.selectionSamples?.[market],q.line,'over');
    const historyEvidence=historical.available&&historical.count>=5?{...historical,frequency:historical.winFrequency,sampleKind:'role_adjusted_history',line:q.line}:null;
    out.push({...c,key:c.key+'|quoted|'+q.line,baseKey:c.key,line:q.line,selectedLineEvidence:historyEvidence,
     priceEvidence:{bookmaker:q.bookmaker,observedAt:q.observed_at,americanOdds:q.american_odds,line:q.line,breakEven:implied,modelMargin:edge,modelFrequency:result.winFrequency,calibrated:false}});
   }
  }
  return out;
 }
 function generate(candidates,{count=3,mode='cross_game',gameId,now=Date.now(),weights=WEIGHTS,priceAware=false,quotes=[],maxLegPrice=-200}={}){
  if(priceAware)weights=PRICE_WEIGHTS;
  const requested=Number.isInteger(count)&&count>=2&&count<=10?count:0,selectedGame=id(gameId);
  const fail=reason=>empty(reason,{requested,mode,gameId:selectedGame});
  if(!requested)return fail('Choose two to ten legs.');
  if(!['cross_game','multi_game','sgp'].includes(mode))return fail('Choose distinct games or a selected same-game parlay.');
  if(mode==='sgp'&&!selectedGame)return fail('Choose a verified game for the same-game draft.');
  if(!finite(now)||!Array.isArray(candidates)||typeof lines?.evaluate!=='function')return fail('Current supported NBA outcomes are unavailable.');
  const exclusions=new Map(),prepared=[];
  if(priceAware){candidates=quotedCandidates(candidates,quotes,now,maxLegPrice);if(!candidates.length)return {...fail('No fresh quoted OVER lines meet the price cap and modeled margin requirements. Enter current book quotes or choose unpriced research.'),priceAware:true};}
  const exclude=(c,reason)=>exclusions.set(String(c?.key||''),{key:String(c?.key||''),name:String(c?.name||'Player'),market:String(c?.market||''),score:finite(c?.score)?c.score:null,reason});
  for(const c of candidates){
   if(!lines.recommendationAllowed(c?.market,c?.side)){exclude(c,'Only active OVER player-prop markets are eligible.');continue;}
   const p=prepare(c,now,reason=>exclude(c,reason));
   if(p){if(priceAware)p.components.value=clamp(p.raw.priceEvidence.modelMargin/.15);prepared.push(p);}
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
   const lineIssue=lines.researchLineIssue(p.market,p.raw.line,p.probability);
   if(lineIssue){exclude(p.raw,lineIssue);continue;}
   if(!unique.has(p.key))unique.set(p.key,p);
  }
  const individual=p=>weightedScore({simulation:p.probability,...p.components},weights);
  const compare=(a,b)=>b.objective.score-a.objective.score||b.objective.meanMatchupScore-a.objective.meanMatchupScore||a.key.localeCompare(b.key);
  const pool=[...unique.values()].sort((a,b)=>individual(b)-individual(a)||b.raw.score-a.raw.score||a.key.localeCompare(b.key));
  const cache=new Map();
  const scored=combo=>{
   const result=metrics(combo,cache);
   return result&&result.jointFrequency>0?{combo,result,objective:utility(combo,result,weights),key:JSON.stringify(combo.map(p=>p.key))}:null;
  };
  const validMode=combo=>mode!=='multi_game'||combo.length===1||combo.some(p=>p.gameId!==combo[0].gameId);
  const capacity=rows=>new Set(rows.map(p=>mode==='cross_game'?p.gameId:personKey(p.raw))).size;
  const attainable=Math.min(requested,capacity(pool));
  let beam=[{indices:[],combo:[]}],best=null;
  for(let depth=1;depth<=attainable;depth++){
   const next=[];
   for(const prior of beam)for(let index=(prior.indices.at(-1)??-1)+1;index<pool.length;index++){
    const p=pool[index];if(conflict(prior.combo,p,mode))continue;
    const entry=scored([...prior.combo,p]);if(!entry)continue;
    next.push({...entry,indices:[...prior.indices,index]});
   }
   next.sort(compare);
   const valid=next.find(entry=>validMode(entry.combo));
   if(valid)best=valid;
   beam=next.slice(0,BEAM);
   if(!beam.length)break;
  }
  // The beam optimizes quality. If it misses the requested cardinality, run a
  // feasibility search over the full pool before declaring a shortfall.
  function findCompatible(prefix,remaining,target){
   if(prefix.length===target)return validMode(prefix)?scored(prefix):null;
   if(capacity(remaining)<target-prefix.length)return null;
   if(mode==='multi_game'&&target>1&&new Set([...prefix,...remaining].map(p=>p.gameId)).size<2)return null;
   for(let i=0;i<=remaining.length-(target-prefix.length);i++){
    const p=remaining[i],combo=[...prefix,p];if(!scored(combo))continue;
    const found=findCompatible(combo,remaining.slice(i+1).filter(q=>!conflict(combo,q,mode)),target);
    if(found)return found;
   }
   return null;
  }
  for(let target=attainable;target>(best?.combo.length??0);target--){
   const found=findCompatible([],pool,target);if(found){best=found;break;}
  }
  if(best){
   const selected=new Set(best.combo.map(p=>p.key));
   const lowest=Math.min(...best.combo.map(p=>p.raw.score));
   for(const p of pool){
    if(selected.has(p.key)){exclusions.delete(p.key);continue;}
    if(p.raw.score<lowest)continue;
    let reason=conflict(best.combo,p,mode);
    if(!reason&&best.combo.length<requested&&!validMode([...best.combo,p]))reason='Mixed-games mode requires legs from at least two games.';
    if(!reason&&best.combo.length<requested&&!scored([...best.combo,p]))reason='The combination has no shared winning simulation draws.';
    exclude(p.raw,reason||'Other compatible legs ranked higher or formed a larger draft.');
   }
  }
  const explanations=[...exclusions.values()].sort((a,b)=>(b.score??-1)-(a.score??-1)||a.key.localeCompare(b.key));
  if(!best)return {...fail('No compatible qualifying OVER props are available.'),priceAware,exclusions:explanations};
  const legs=describe(best.combo,best.result),shortfall=requested-legs.length;
  if(shortfall){return {...empty('Only '+legs.length+' compatible qualified '+(legs.length===1?'leg is':'legs are')+' available; no filler was added and no complete-ticket percentage is supplied.',{requested,legs,mode,gameId:selectedGame}),
   priceAware,exclusions:explanations,objective:best.objective,
   legFrequencies:best.combo.map(p=>({key:p.key,winFrequency:p.probability,pushFrequency:p.settlement.pushFrequency,lossFrequency:p.settlement.lossFrequency,count:p.win.length}))};}
  return {...evaluate(legs,{now}),requested,shortfall:0,mode,gameId:selectedGame,priceAware,objective:best.objective,exclusions:explanations,
   reason:'Selected using weighted research and aligned joint outcomes.'};
 }
 return {generate,quotedCandidates,uniqueDraft,components,weightedScore,WEIGHTS,PRICE_WEIGHTS,evaluate,evaluateResearch:(legs,options={})=>evaluate(legs,{...options,research:true}),evaluateLeg,MIN_SAMPLES,LIMITS:[...LIMITS]};
});
