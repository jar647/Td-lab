/* Exact expected-profit NFL ticket search on existing aligned game outcomes. */
(function(root,factory){const common=typeof module==='object'&&module.exports;
 const api=factory(common?require('./nfl_parlay'):root.PropShopNFLParlay,common?require('./nfl_book_review'):root.PropShopNFLBookReview,common?require('./market_odds'):root.CookItUpPricing,common?require('./nfl_goal1'):root.PropVaultGoal1);
 if(common)module.exports=api;root.PropShopNFLParlayOptimizer=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(parlay,book,pricing,goal){
 'use strict';
 const finite=x=>typeof x==='number'&&Number.isFinite(x),clamp=x=>Math.max(0,Math.min(1,x)),mean=a=>a.reduce((s,x)=>s+x,0)/Math.max(1,a.length);
 const game=c=>String(c.fixture?.game_id??c.fixture?.id??''),player=c=>String(c.p?.player_id??''),signedPercent=x=>(x>=0?'+':'')+(100*x).toFixed(1)+'%';
 const personName=c=>[String(c.p?.team||'').trim().toLowerCase(),String(c.p?.player||'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]/g,'')].join('|');
 const limits=['Simulation frequencies are uncalibrated. Historical workload consistency is not confirmation of game-day usage.','Same-game legs use aligned outcomes when every leg has a shared simulation batch. Distinct games are combined under an explicit independence assumption.','Passing-TD legs use the same simulated game draws as other props. Passing-TD legs with missing history are blocked. Anytime-TD legs still use the model single-leg probability; their joint chance is an estimate because the simulator has no Anytime-TD outcomes.','Tickets are selected by exact expected-profit search: joint all-win probability times the product of actual decimal prices minus 1. Ties go to higher joint all-win probability. Pushes and void legs are not credited.','Individual leg odds are not multiplied into an invented SGP price. The actual combined book price must be entered after selection.'];
 function empty(reason,count=0){return {available:false,status:'PASS',legs:[],requested:count,shortfall:count,reason,jointFrequency:null,groups:[],objective:null,exclusions:[],estimated:false,limits:[...limits],calibrated:false,play:false};}
 function gameScope(c){return String(c.fixture?.game_id??c.fixture?.id??'');}
 function dedupeAcrossGames(entries,skipped){
  const identities=new Map();
  for(const p of entries)for(const key of ['id|'+p.player,'name|'+p.name]){if(!identities.has(key))identities.set(key,[]);identities.get(key).push(p);}
  const bad=new Set();
  for(const rows of identities.values()){
   const games=[...new Set(rows.map(p=>p.game))];if(games.length<2)continue;
   const best=games.map(id=>{const inGame=rows.filter(p=>p.game===id);return {id,quality:Math.max(...inGame.map(p=>p.quality))};}).sort((a,b)=>b.quality-a.quality||a.id.localeCompare(b.id))[0].id;
   for(const p of rows)if(p.game!==best&&!bad.has(p.key)){bad.add(p.key);skipped.push({key:p.key,name:p.c.p?.player||'Player',market:p.c.d?.label||p.c.market,score:p.researchScore,reason:'Conflicting fixture or player identity records.'});}
  }
  return entries.filter(p=>!bad.has(p.key));
 }
 function prepare(candidates,offers,simulations,now,research,priceScreen,mainOnly,rankByGap=false){
  if(!Array.isArray(candidates)||!Array.isArray(offers)||typeof simulations?.get!=='function'||!finite(now))return {entries:[],skipped:[]};
  const byKey=new Map(),ambiguous=new Set(),badGames=new Set(),fixtures=new Map(),physical=new Map(),fixtureKey=c=>JSON.stringify([game(c),c.fixture?.home,c.fixture?.away,c.fixture?.kickoff_at]);
  for(const c of candidates){if(!c?.key)continue;const g=game(c),f=fixtureKey(c),p=JSON.stringify([c.fixture?.home,c.fixture?.away,Date.parse(c.fixture?.kickoff_at)]);
   if(fixtures.has(g)&&fixtures.get(g)!==f)badGames.add(g);else fixtures.set(g,f);
   if(physical.has(p)&&physical.get(p)!==g){badGames.add(g);badGames.add(physical.get(p));}else physical.set(p,g);
   if(byKey.has(c.key)&&JSON.stringify([player(c),g,c.market,c.side,c.researchScore,f])!==JSON.stringify([player(byKey.get(c.key)),game(byKey.get(c.key)),byKey.get(c.key).market,byKey.get(c.key).side,byKey.get(c.key).researchScore,fixtureKey(byKey.get(c.key))]))ambiguous.add(c.key);else byKey.set(c.key,c);
  }
  const entries=[],skipped=[],seen=new Set();
  const skip=(c,reason)=>skipped.push({key:String(c?.key||''),name:c?.p?.player||'Player',market:c?.d?.label||c?.market||'',score:finite(c?.researchScore)?c.researchScore:null,reason});
  for(const offer of offers){
   const c=byKey.get(offer?.candidateKey);
   if(!c||ambiguous.has(c.key)||badGames.has(game(c)))continue;
   const kind=c.market==='anytime_td'?'anytime':c.market==='passTDs'?'pass':'yards';
   const ok=kind==='anytime'?parlay.eligibleAnytime(c,now):kind==='pass'?parlay.eligiblePassTds(c,now):parlay.eligible(c,now);
   if(!ok){skip(c,'Eligibility checks failed.');continue;}
   let line=null;
   if(kind==='yards'||kind==='pass'){
    line=book.parseLine(offer?.line);
    if(line===null||line<goal.MIN_ALT[c.market]-.5){skip(c,kind==='pass'?'A whole or half-point passing-TD line is required to settle the simulated outcomes.':'Unsupported book line.');continue;}
    if(kind==='yards'&&research&&line!==(c.side==='under'?c.line:c.line-.5)){skip(c,'Book line is not the exact research line.');continue;}
   }
   let rawOdds=offer?.odds;
   if(research&&(rawOdds===undefined||rawOdds===null||rawOdds===''))rawOdds=[c.priceOdds,c.mainOdds,c.americanOdds].find(v=>v!==undefined&&v!==null&&v!=='');
   const price=rawOdds===undefined||rawOdds===null||rawOdds===''?null:pricing?.quote(rawOdds);
   if(rawOdds!==undefined&&rawOdds!==null&&rawOdds!==''&&!price){skip(c,'Invalid price.');continue;}
   const requireActual=!research||priceScreen||mainOnly;
   if(requireActual&&!price){skip(c,mainOnly?'Fresh Hard Rock main-line price is required.':'Actual price is required.');continue;}
   if(priceScreen&&price.american<-200){skip(c,'Price is below the -200 research screen cap.');continue;}
   const sim=simulations.get(game(c)),rows=sim?.playerOutcomes;
   let simulated=false,winBits=null,nonLossBits=null,count=null,pushes=0,rate=null,nonLossProbability=null,batch=null,winCount=0,nonLossCount=0;
   if(kind==='yards'||kind==='pass'){
    if(kind==='pass'){
     const blocked=sim?.unavailableMarkets?.find(m=>m.id===player(c)&&m.market==='passTDs');
     if(blocked){skip(c,blocked.reason);continue;}
    }
    if(!sim?.outcomeSetId||!Number.isSafeInteger(sim.count)||sim.count<1000||sim.count>100000||!Array.isArray(rows)){skip(c,kind==='pass'?'Shared passing-TD simulation outcomes are unavailable. No passing-TD percentage was guessed.':'Aligned simulation outcomes are unavailable.');continue;}
    const matching=rows.filter(r=>r.id===player(c)&&r.market===c.market),row=matching[0];
    if(matching.length!==1||row.outcomeSetId!==sim.outcomeSetId||!Array.isArray(row.values)||row.values.length!==sim.count){skip(c,kind==='pass'?'Shared passing-TD simulation outcomes are unavailable. No passing-TD percentage was guessed.':'Aligned simulation outcomes are unavailable.');continue;}
    let validValues=true;for(let i=0;i<row.values.length;i++){const value=row.values[i];if(!Number.isSafeInteger(value)||value<0){validValues=false;break;}}
    if(!validValues){skip(c,kind==='pass'?'Shared passing-TD simulation outcomes are unavailable. No passing-TD percentage was guessed.':'Aligned simulation outcomes are unavailable.');continue;}
    count=sim.count;batch=sim.outcomeSetId;winBits=new Uint32Array(Math.ceil(count/32));nonLossBits=new Uint32Array(winBits.length);
    let wins=0,nonLossWins=0;
    for(let i=0;i<count;i++){const value=row.values[i],bit=1<<(i%32);
     if(c.side==='under'?value<=line:value>=line){nonLossBits[i>>>5]|=bit;nonLossWins++;}
     if(c.side==='under'?value<line:value>line){winBits[i>>>5]|=bit;wins++;}else if(value===line)pushes++;
    }
    rate=wins/count;nonLossProbability=nonLossWins/count;simulated=true;winCount=wins;nonLossCount=nonLossWins;
    if(rate<parlay.MIN_DRAFT_FREQUENCY||rate>parlay.MAX_DRAFT_FREQUENCY){skip(c,'The 50–75% simulated hit band failed.');continue;}
   }else{
    const p=parlay.modelProbability(c);
    if(!(p>0)){skip(c,'Model single-leg probability is unavailable; no probability was invented.');continue;}
    rate=p;nonLossProbability=p;simulated=false;
   }
   const pushRate=simulated?pushes/count:(finite(c.pushRate)?clamp(c.pushRate):0);
   if(research&&price){
    const need=price.implied*(1-pushRate);
    if(!(rate>need)){skip(c,mainOnly?'Model chance is not above the Hard Rock main-line price chance.':'Model chance is not above the price chance.');continue;}
    const ev=rate*(price.decimal-1)-(1-rate-pushRate);
    if(!(ev>0)){skip(c,'Model estimated value is not positive.');continue;}
   }
   const identity=JSON.stringify([c.key,line]);if(seen.has(identity))continue;seen.add(identity);
   const volume=c.market==='passYards'||c.market==='passTDs'?'passAttempts':c.market==='rushYards'?'rushAttempts':c.market==='rushRecYards'?'rushRecOpportunities':'targets';
   const history=(c.p.last5GameStats||[]).map(r=>r?.[volume]).filter(finite),avg=mean(history),spread=avg>0?Math.sqrt(mean(history.map(v=>(v-avg)**2)))/avg:1;
   const stability=(1-clamp(spread))*.75+clamp(history.length/5)*.25;
   const decimalOdds=price?price.decimal:1/rate;
   entries.push({c,raw:c,offer,line,price,rate,probability:rate,nonLossProbability,pushRate,pushes,winBits,nonLossBits,count,batch,winCount,nonLossCount,
    simulated,actualPrice:!!price,decimalOdds,game:game(c),player:player(c),playerId:player(c),name:personName(c),fixtureKey:fixtureKey(c),
    stability,volume,workload:avg,historyGames:history.length,kind,
    quality:(finite(c.researchScore)?c.researchScore/100:0)+(finite(c.score)?c.score/10000:0)+(rankByGap&&finite(c.valueGap)?c.valueGap:0),
    researchScore:c.researchScore,score:c.score,weatherRank:c.weatherRank,key:JSON.stringify([c.key,line]),identity});
  }
  return {entries,skipped};
 }
 function correlationsFor(rows,gameId){
  const result=[];
  for(let a=0;a<rows.length;a++)for(let b=a+1;b<rows.length;b++){
   const x=rows[a],y=rows[b];if(!x.simulated||!y.simulated||x.count!==y.count||x.batch!==y.batch)continue;
   let both=0;
   // Count the pair directly from the stored bit vectors.
   for(let i=0;i<x.winBits.length;i++){
    let bits=x.winBits[i]&y.winBits[i];
    bits-=(bits>>>1)&0x55555555;bits=(bits&0x33333333)+((bits>>>2)&0x33333333);
    both+=Math.imul((bits+(bits>>>4))&0x0f0f0f0f,0x01010101)>>>24;
   }
   const joint=both/x.count,independent=x.rate*y.rate,den=Math.sqrt(x.rate*(1-x.rate)*y.rate*(1-y.rate));
   result.push({a:x.offer?.id||x.key,b:y.offer?.id||y.key,gameId,jointFrequency:joint,ratio:independent?joint/independent:null,coefficient:den?(joint-independent)/den:null});
  }
  return result;
 }
 function metrics(legs,detail=false){
  const groupsMap=new Map();for(const leg of legs){if(!groupsMap.has(leg.game))groupsMap.set(leg.game,[]);groupsMap.get(leg.game).push(leg);}
  const result=[],correlations=[];
  for(const [id,rows] of groupsMap){
   const evaluation=parlay.groupEvaluation(rows);if(!evaluation)return null;
   const summary=parlay.groupSummary(rows,id);if(!summary)return null;
   result.push(summary);
   if(detail)correlations.push(...correlationsFor(rows,id));
  }
  const jointFrequency=result.reduce((n,g)=>n*g.parlay.allWinRate,1),nonLossFrequency=result.reduce((n,g)=>n*g.parlay.nonLossRate,1);
  return {groups:result,correlations,jointFrequency,nonLossFrequency,pushFrequency:nonLossFrequency-jointFrequency,
   independentGames:result.length>1,estimated:result.some(g=>g.estimated===true)};
 }
 function optimize(candidates,offers,simulations,{count=3,mode='across',gameId,gameIds,now=Date.now(),research=false,onePlayer=false,priceScreen=false,rankByGap=false,mainOnly=false}={}){
  if(!Number.isInteger(count)||count<2||count>10||!['same','across','custom'].includes(mode)||mode==='same'&&!gameId)return empty('Choose two to ten legs and a supported ticket type.',count);
  const selectedGames=new Set(Array.isArray(gameIds)?gameIds.filter(x=>x!==null&&x!==undefined&&String(x).trim()).map(String):[]);
  if(mode==='custom'&&!selectedGames.size)return empty('Select at least one matchup for a custom ticket.',count);
  const prepared=prepare(candidates,offers,simulations,now,research,priceScreen,mainOnly,rankByGap);
  let pool=prepared.entries.filter(r=>(mode!=='same'||r.game===String(gameId))&&(mode!=='custom'||selectedGames.has(r.game)));
  pool=dedupeAcrossGames(pool,prepared.skipped);
  if(!pool.length)return {...empty((mode==='same'||mode==='custom')?'No eligible lines are available in the selected games.':'Not enough eligible lines meet the current score, history, price and 50–75% simulated hit requirements. No filler legs were added.',count),exclusions:prepared.skipped.filter(r=>r.score===null||r.score>=70)};
  pool.sort((a,b)=>a.key.localeCompare(b.key));
  const byGame=new Map();for(const p of pool){if(!byGame.has(p.game))byGame.set(p.game,[]);byGame.get(p.game).push(p);}
  const groups=[...byGame.entries()].sort((a,b)=>a[0].localeCompare(b[0]));
  const best=parlay.exactSearch(groups,mode,count,{remaining:parlay.MAX_SUBSET_BUDGET});
  if(!best||(best.legs<count&&!(research&&best.legs>=2))){
   return {...empty('Available lines cannot form a complete supported ticket with distinct players and compatible shared outcomes. No filler legs were added.',count),exclusions:prepared.skipped};
  }
  const ordered=[...best.group].sort((a,b)=>b.quality-a.quality||a.key.localeCompare(b.key)||((b.weatherRank??-Infinity)-(a.weatherRank??-Infinity)));
  const final=metrics(ordered,true);
  if(!final)return empty('Selected ticket outcomes are unavailable.',count);
  const expectedProfit=best.contribution-1,actualPrices=ordered.every(r=>r.actualPrice),fair=ordered.every(r=>!r.actualPrice);
  const objective={expectedProfit,jointWinProbability:best.jointWin,jointFrequency:best.jointWin,score:expectedProfit,
   actualPrices,priceSource:actualPrices?'hardrock':fair?'fair_model':'mixed',estimate:best.estimated,
   definition:'Model expected profit for a 1-unit stake equals joint all-win probability times the product of actual decimal odds minus 1. Selection is the exact maximum for the qualified pool; ties go to the higher joint all-win probability. Pushes and void legs are not credited.'};
  const exclusions=parlay.buildExclusions(pool,{...best,group:ordered},mode,count,prepared.skipped);
  const shortfall=count-ordered.length;
  const reason=research&&shortfall>0
   ?'Found '+ordered.length+' compatible qualifying legs of '+count+' requested. No filler legs added. Pushes and void legs are not credited.'
   :research&&actualPrices?'Selected by exact search for the maximum model expected profit at actual prices; ties go to the higher joint all-win chance. Pushes and void legs are not credited.'
   :research?'Research draft selected by exact expected-profit search using fair model prices; ties go to the higher joint all-win chance. Pushes and void legs are not credited.'
   :'Selected by exact search for the maximum model expected profit at the entered prices; ties go to the higher joint all-win chance. Pushes and void legs are not credited.';
  const legs=ordered.map(r=>({...r.c,offerId:r.offer.id,bookLine:r.line,bookOdds:r.price?.american??r.c.mainOdds??r.c.priceOdds??null,offered:!research,
   scenarioRate:r.rate,pushRate:r.pushRate,
   selectionReason:r.researchScore+'/100 matchup; '+(100*r.rate).toFixed(1)+'% '+(r.simulated?'exact-line simulated':'model single-leg')+' chance at '+(r.c.side==='under'?'UNDER':'OVER')+' '+r.line+'. '+(r.actualPrice?'Actual quoted price '+r.price.american+'.':'Fair model price; no actual price supplied.')+' '+(final.groups.find(g=>g.gameId===r.game)?.legs>1?'Counted jointly with this game’s other legs.':'Adds a distinct game.')}));
  return {available:true,status:'READY',requested:count,shortfall,algorithm:'nfl-exact-profit-v1',objective,expectedProfit,
   jointFrequency:best.jointWin,estimate:best.estimated,estimated:best.estimated,groups:final.groups,correlations:final.correlations,
   independentGames:final.independentGames,shorter:best.shorter,legs,exclusions,
   reason,limits:[...limits],calibrated:false,play:false};
 }
 return {optimize,prepare};
});
