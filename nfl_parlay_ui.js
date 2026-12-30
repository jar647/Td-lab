/* NFL parlay drafts use existing matchup research and user-entered book quotes. */
(function(root,factory){
 const common=typeof module==='object'&&module.exports;
 const api=factory(common?require('./nfl_parlay.js'):root.PropShopNFLParlay,common?require('./nfl_book_review.js'):root.PropShopNFLBookReview,common?require('./nfl_parlay_optimizer.js'):root.PropShopNFLParlayOptimizer,common?require('./prop_value'):root.PropShopValue,common?require('./market_odds.js'):root.CookItUpPricing);
 if(common)module.exports=api;root.PropShopNFLParlayUI=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(parlay,book,optimizer,value,pricing){
 'use strict';
 const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const percent=value=>(100*value).toFixed(1)+'%';
 const signedPercent=value=>(value>=0?'+':'')+percent(value);
 const americanText=american=>american===null||american===undefined?'unavailable':american>0?'+'+american:String(american);
 const validStake=raw=>{const text=String(raw??'').trim(),n=Number(text);return text!==''&&Number.isFinite(n)&&n>0&&n<=100000?n:null;};
 function priceMath(win,push,price){
  if(!Number.isFinite(win)||win<=0||!price)return null;
  const fair=value.fairPrice?.({probability:win,pushProbability:push||0});
  if(!fair||!Number.isFinite(fair.fairDecimal))return null;
  const need=price.implied*(1-(push||0)),gap=win-need;
  return {win,push:push||0,price,fair,need,gap};
 }
 const gapText=gap=>gap>=0?'Model is '+(100*gap).toFixed(1)+' points above the price chance.':'Model is '+Math.abs(100*gap).toFixed(1)+' points below the price chance.';
 const payoutGapText=(payout,fairPayout)=>{const d=payout-fairPayout;return Math.abs(d)<.005?'The price is level with fair.':d>0?'The price pays $'+d.toFixed(2)+' more than fair.':'The price is $'+(-d).toFixed(2)+' short of fair.';};
 const kickoffFormatter=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hour:'numeric',minute:'2-digit',hour12:true});
 const kickoffLabel=g=>{const t=Date.parse(g.kickoff_at);return Number.isFinite(t)?kickoffFormatter.format(t)+' ET':'Time TBD'};
 const gameId=c=>String(c.fixture?.game_id??c.fixture?.id??'');
 const playerId=c=>String(c.p.player_id);
 const personName=c=>[String(c.p?.team||'').trim().toLowerCase(),String(c.p?.player||'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]/g,'')].join('|');
 const uniquePlayers=legs=>Array.isArray(legs)&&new Set(legs.map(playerId)).size===legs.length&&new Set(legs.map(personName)).size===legs.length;
 function create(options){
  const host=options.root,now=options.now||Date.now;
  const setTimer=options.setTimeout||setTimeout,clearTimer=options.clearTimeout||clearTimeout;
  let count=3,mode='across',game='',signature=null,lastReady=null,lastQuotes='',draft=[],message='',combinedOdds='',stake='10',simulation=null,running=null,token=0,destroyed=false;
  let exclusions=[],objective=null,estimated=false;
  const clearSelectionInfo=()=>{exclusions=[];objective=null;estimated=false;};
  const quotes=new Map(),excludedLegs=new Set(),selectedGames=new Set();
  const inScope=c=>mode==='same'?gameId(c)===game:mode==='custom'?selectedGames.has(gameId(c)):true;
  const noSelection=()=>mode==='custom'&&!selectedGames.size;
  let standardResearch=false;
  let offers=[],offerSerial=0,optimized=false,offerChoice='',offerLine='',offerOdds='',offeredOutcomes=new Map();
  const researchPool=s=>s.offeredCandidates||s.candidates||[];
  const draftPool=s=>researchPool(s).map(c=>parlay.draftCandidate(c,now())).filter(Boolean);
  const allKeys=s=>new Set([...(s.candidates||[]),...researchPool(s)].map(c=>c.key));
  const state=()=>options.getState();
  const mainOnly=typeof options.getMainQuote==='function';
  const eligibleC=c=>c.market==='passTDs'?parlay.eligiblePassTds(c,now()):parlay.eligible(c,now());
  function currentMain(c){const q=options.getMainQuote?.(c,c.fixture);return q?.line_type==='main'&&book.parseLine(q.line)!==null&&typeof q.line==='number'&&Number.isSafeInteger(q.american_odds)&&Math.abs(q.american_odds)>=100?q:null;}
  function sameMain(c){const q=currentMain(c);return !!q&&q.line===c.mainLine&&q.american_odds===c.mainOdds&&(!options.marketStressSport||Number.isSafeInteger(q.opposite_american_odds)&&q.opposite_american_odds===c.mainOppositeOdds);}
  const eligibleBeforeQuote=c=>c.market==='passTDs'?eligibleC(c):parlay.eligibleMainResearch(c,now());
  function mainCandidate(c,s,counts,priceScreen){
   if(!eligibleBeforeQuote(c))return null;
   const q=currentMain(c);if(!q||c.market==='passTDs'&&q.line<.5)return null;
   counts.matched++;
   const rows=s.simulations?.get(gameId(c))?.settlements?.filter(r=>r.id===playerId(c)&&r.market===c.market);
   const exact=rows?.length===1?book.settleLine(rows[0],q.line,direction(c)):null;
   if(!exact||exact.winRate<parlay.MIN_DRAFT_FREQUENCY||exact.winRate>parlay.MAX_DRAFT_FREQUENCY){counts.line++;return null;}
   const candidate={...c,line:direction(c)==='under'?q.line:q.line+.5,mainLine:q.line,mainOdds:q.american_odds,scenarioRate:exact.winRate,pushRate:exact.pushRate,alternatives:[]};
   if(!eligibleC(candidate)){counts.line++;return null;}
   const signature=[gameId(candidate),playerId(candidate),candidate.market,candidate.side,candidate.line].join('|');
   const val=value.evaluate({matchupScore:candidate.researchScore,minScore:60,
    forecast:{signature,winProbability:candidate.scenarioRate,pushProbability:candidate.pushRate||0},
    quote:{...q,signature},now:now(),marketStressSport:options.marketStressSport});
   if(!val||!Number.isFinite(val.estimatedEv)||val.estimatedEv<=0||!(val.probabilityEdge>0)||val.marketStressRequired&&!val.marketStressPass){counts.value++;return null;}
   candidate.valueGap=val.marketStressRequired?(1-val.pushProbability)*(val.marketStressProbability-val.breakEven):val.probabilityEdge;candidate.valueEv=val.marketStressRequired?val.marketStressEv:val.estimatedEv;
   if(val.marketStressRequired){candidate.mainOppositeOdds=q.opposite_american_odds;candidate.marketStressEv=val.marketStressEv;}
   if(priceScreen){
    if(q.american_odds<-200){counts.price++;return null;}
    candidate.priceOdds=q.american_odds;candidate.priceEv=val.marketStressRequired?val.marketStressEv:val.estimatedEv;
   }
   return candidate;
  }
  function liveReview(c){
   if(mainOnly){const q=currentMain(c);if(!q||q.line!==c.mainLine)return null;return {q,v:options.reviewLiveQuote?.(c,c,c.fixture,q)};}
   const actual=c.offered?{...c,line:c.side==='under'?c.bookLine:Number.isInteger(c.bookLine+.5)?c.bookLine+.5:NaN}:c;
   const q=options.getLiveQuote?.(c,actual,c.fixture);if(!q)return null;
   const v=options.reviewLiveQuote?.(c,actual,c.fixture,q);return {q,v};
  }
  function pricedCandidate(c,counts){
   if(!eligibleC(c))return null;
   const best=value.bestOffer([c,...(c.alternatives||[])],a=>{
    const review=liveReview({...c,...a});
    if(!review)return null;
    counts.matched++;
    if(!(a.scenarioRate>=parlay.MIN_DRAFT_FREQUENCY&&a.scenarioRate<=parlay.MAX_DRAFT_FREQUENCY)){counts.line++;return null}
    const odds=review.q.american_odds,ev=review.v?.estimatedEv;
    if(!Number.isSafeInteger(odds)||Math.abs(odds)<100||Math.abs(odds)>100000||odds<-200){counts.price++;return null}
    if(!Number.isFinite(ev)||ev<=0){counts.value++;return null}
    return review;
   },{minOdds:-200});
   return best?{...c,...best.line,priceOdds:best.q.american_odds,priceEv:best.v.estimatedEv}:null;
  }
  function priceText(c){
   const x=liveReview(c);
   if(!x)return 'Hard Rock: no fresh exact price for this draft line.';
   const {q,v}=x;
   return 'Hard Rock: '+q.display_selection+' '+(q.american_odds>0?'+':'')+q.american_odds+
    (Number.isFinite(v?.estimatedEv)?' · model EV '+(v.estimatedEv>0?'+':'')+percent(v.estimatedEv)+' (uncalibrated; individual leg only).':'');
  }
  const canUseLiveOdds=()=>options.canUseLiveOdds?.()===true;
  function refreshPrices(){
   if(mainOnly&&draft.some(c=>!sameMain(c))){cancel();draft=[];simulation=null;quotes.clear();combinedOdds='';message='Hard Rock main line or price changed. Generate again.';render();return;}
   const control=host.querySelector?.("[data-live-odds-controls]");
   if(control)control.hidden=!canUseLiveOdds();
   for(const n of host.querySelectorAll?.('[data-parlay-live-price]')||[]){
    const c=draft.find(c=>c.key===n.dataset.parlayLivePrice);if(c)n.textContent=priceText(c);
   }
  }
  function primeDraftPrices(){
   if(options.prepareLiveOdds&&draft.length)Promise.resolve(options.prepareLiveOdds(draft)).then(refreshPrices).catch(()=>{});
  }
  function cancel(){
   token++;
   if(running){for(const job of running.active){job.worker.terminate();clearTimer(job.timer)}running.resolve(null);running=null}
  }
  function quote(c,s){return quotes.get(c.key)||s.quotes?.[c.key]||{line:'',odds:''}}
  function review(c,s){
   const q=quote(c,s),settlement=(optimized?offeredOutcomes.get(gameId(c)):null)?.settlements?.find(row=>row.id===playerId(c)&&row.market===c.market)||s.simulations?.get(gameId(c))?.settlements?.find(row=>row.id===playerId(c)&&row.market===c.market);
   return book.evaluate({settlement,line:q.line,odds:q.odds,side:direction(c)});
  }
  function fingerprint(s){return JSON.stringify(draft.map(c=>[c.key,quote(c,s).line]))}
  function quoteFingerprint(s){return JSON.stringify(draft.map(c=>[c.key,quote(c,s).line,quote(c,s).odds]))}
  function current(){
   const s=state(),keys=allKeys(s);
   return s.ready&&s.signature===signature&&draft.every(c=>inScope(c)&&keys.has(c.key)&&Date.parse(c.fixture?.kickoff_at)>now())?s:null;
  }
  const isTD=c=>c.market==='anytime_td';
  const direction=c=>c?.side==='under'?'under':'over';
  const bookLine=c=>mainOnly?c.mainLine:direction(c)==='under'?c.line:c.line-.5;
  const researchLabel=c=>mainOnly?direction(c).toUpperCase()+' '+c.mainLine:direction(c)==='under'?'UNDER '+c.line:c.line+'+';
  const hasTD=()=>draft.some(isTD);
  function objectiveHTML(joint,totalDecimal){
   if(!Number.isFinite(joint))return '';
   const profit=Number.isFinite(totalDecimal)&&totalDecimal>0?joint*totalDecimal-1:objective&&Number.isFinite(objective.expectedProfit)?objective.expectedProfit:null;
   if(profit===null)return '';
   const estimate=estimated||objective?.estimate===true||simulation?.rates?.estimated===true;
       return '<p class="statsline"><strong>Model expected profit on $1: '+(profit>=0?'+$':'-$')+Math.abs(profit).toFixed(2)+' ('+esc(signedPercent(profit))+' of stake). Joint '+(estimate?'estimated ':'')+'all-win chance '+percent(joint)+'.</strong> Uncalibrated research only. Pushes and void legs are not credited.'+(estimate?' Joint chance is an estimate for Anytime TD legs from model single-leg probabilities; no simulated Anytime TD outcomes exist.':'')+'</p>';
  }
  function totalMathHTML(s,rates){
   if(!mainOnly||draft.length<2||hasTD())return '';
   const legs=draft.map(c=>{const q=quote(c,s),r=review(c,s),price=pricing.quote(q.odds);return r.status==='ready'&&price?{r,price,model:r.winRate,push:r.pushRate||0}:null;});
   if(legs.some(x=>!x))return '';
   const totalDecimal=legs.reduce((d,x)=>d*x.price.decimal,1),totalAmerican=value.decimalToAmerican(totalDecimal);
   const amount=validStake(stake)??10,payout=amount*totalDecimal;
   let joint=Number.isFinite(rates?.allWinRate)?rates.allWinRate:Number.isFinite(objective?.jointWinProbability)?objective.jointWinProbability:null;
   const push=Number.isFinite(rates?.pushOnlyRate)?rates.pushOnlyRate:Number.isFinite(rates?.pushFrequency)?rates.pushFrequency:0;
   let note='';
   if(joint===null){
    if(new Set(draft.map(gameId)).size!==draft.length)return '<p class="statsline"><strong>Total odds '+esc(americanText(totalAmerican))+' ('+totalDecimal.toFixed(2)+'x). $'+amount.toFixed(2)+' stake pays $'+payout.toFixed(2)+'.</strong> Simulate the ticket for the joint fair price.</p>';
    joint=legs.reduce((p,x)=>p*x.model,1);note=' (treats separate games as independent)';
   }
   const fair=value.fairPrice({probability:joint,pushProbability:push});
   const fairPayout=fair?.fairDecimal?amount*fair.fairDecimal:null;
   return '<p class="statsline"><strong>Total odds '+esc(americanText(totalAmerican))+' ('+totalDecimal.toFixed(2)+'x). $'+amount.toFixed(2)+' stake pays $'+payout.toFixed(2)+'.</strong> Fair price for the model\'s '+percent(joint)+' chance would pay '+(fairPayout===null?'unavailable':'$'+fairPayout.toFixed(2))+note+'.'+(fairPayout===null?'':' '+payoutGapText(payout,fairPayout))+'</p>'+objectiveHTML(joint,totalDecimal)+'<p class="statsline muted">Total odds multiply the confirmed Hard Rock main-line prices. The book\'s combined price may differ.</p>';
  }
  function resultHTML(s){
   if(hasTD()){
    if(objective&&Number.isFinite(objective.expectedProfit)&&Number.isFinite(objective.jointWinProbability)){
     const total=draft.reduce((d,c)=>{const q=quote(c,s),price=pricing.quote(q.odds);return price?d*price.decimal:NaN;},1);
     return objectiveHTML(objective.jointWinProbability,total)+'<p class="muted">Full-ticket simulation is unavailable for drafts with Anytime TD legs; the joint chance is an estimate from model single-leg probabilities. Pushes and void legs are not credited. Uncalibrated research only.</p>';
    }
    return 'Full-ticket simulation is unavailable for drafts with Anytime TD legs. You can save the complete research draft.';
   }
   const total=totalMathHTML(s,simulation&&simulation.fingerprint===fingerprint(s)?simulation.rates:null);
   if(running)return total+(running.kind==='optimize'?(mainOnly?'Comparing confirmed main lines together within each game…':'Comparing your offered alternatives together within each game…'):'Simulating this ticket’s players together within each game…');
   if(!simulation||simulation.fingerprint!==fingerprint(s))return total+'Enter each leg’s actual book line and odds, then simulate the ticket.';
   const result=parlay.combine(simulation.groups,{combinedOdds});
   if(result.status==='unavailable')return 'Ticket simulation unavailable. Generate a new draft.';
   const rates=simulation.rates;
   const rateLabel=rates.estimated?'estimated':'simulated';
   let text=total+'<strong>All legs win: '+percent(rates.allWinRate)+' '+rateLabel+'</strong><br>At least one losing leg: '+percent(rates.lossRate);
   if(rates.pushOnlyRate>0)text+='<br>No losing leg, at least one push: '+percent(rates.pushOnlyRate)+' · the book must reprice or settle the reduced ticket.';
   text+='<br><span class="muted">'+(rates.estimated?'The joint chance is an estimate for Anytime TD legs from model single-leg probabilities; no simulated Anytime TD outcomes exist. ':'')+(rates.independentGames?'Same-game dependencies were simulated; separate games are assumed independent.':'All legs were evaluated in the same simulated games.')+' Uncalibrated model frequency. Research only. Pushes and void legs are not credited.</span>';
   if(objective&&Number.isFinite(objective.expectedProfit))text+=objectiveHTML(rates.allWinRate,draft.reduce((d,c)=>{const q=quote(c,s),price=pricing.quote(q.odds);return price?d*price.decimal:NaN;},1));
   if(result.status==='invalid-odds')return text+'<p>Enter valid combined American odds, such as +500.</p>';
   if(result.price){
    text+='<p>Book’s combined price: '+esc(result.price.american>0?'+'+result.price.american:result.price.american);
    const amount=Number(stake);
    if(String(stake).trim()&&Number.isFinite(amount)&&amount>0&&amount<=100000)text+=' · $'+amount.toFixed(2)+' stake returns $'+(amount*result.price.decimal).toFixed(2)+' on a full win';
    text+='.</p>';
    if(result.modelDifference!==null)text+='<p>Price requires '+percent(result.price.implied)+' wins. Model is '+Math.abs(100*result.modelDifference).toFixed(1)+' percentage points '+(result.modelDifference>=0?'above':'below')+' that requirement. This does not establish a betting edge.</p>';
    else text+='<p>Push outcomes need the book’s reduced-ticket rules before a price comparison is possible.</p>';
   }else text+='<p>Enter the book’s actual combined price to review the payout. Individual prices are not multiplied.</p>';
   return text;
  }
  function legReviewHTML(c,s){
   if(mainOnly){
    const r=review(c,s),q=quote(c,s);
    if(r.status!=='ready')return 'Hard Rock main-line price unavailable.';
    const math=priceMath(r.winRate,r.pushRate||0,{decimal:r.decimal,implied:r.implied,american:r.american});
    if(!math)return 'Hard Rock main-line price unavailable.';
    const amount=validStake(stake)??10;
    return 'Hard Rock main line '+direction(c).toUpperCase()+' '+esc(q.line)+' at '+esc(americanText(r.american))+': model '+percent(math.win)+' chance; price needs '+percent(math.need)+'. '+gapText(math.gap)+(Number.isFinite(c.marketStressEv)?' Market-stressed individual EV '+(100*c.marketStressEv).toFixed(1)+'% (research only).':'')+' $'+amount.toFixed(2)+' pays $'+(amount*r.decimal).toFixed(2)+'; fair price would pay $'+(amount*math.fair.fairDecimal).toFixed(2)+'.';
   }
   const r=review(c,s),q=quote(c,s);
   if(!String(q.line??'').trim()&&!String(q.odds??'').trim())return 'Book line and price not entered.';
   if(r.status==='invalid-line')return 'Enter a whole or half-point book '+direction(c).toUpperCase()+' line.';
   if(r.status==='invalid-odds')return 'Enter American odds such as -110 or +150.';
   if(r.status!=='ready')return 'No supported simulation for this line.';
   return 'Book '+direction(c).toUpperCase()+' '+esc(q.line)+': '+percent(r.winRate)+' simulated wins'+(r.pushRate>0?' · '+percent(r.pushRate)+' pushes':'')+'.';
  }
  function render(){
   if(destroyed)return;
   const s=state(),fixtures=s.fixtures||[];
   if(!game||!fixtures.some(g=>String(g.game_id??g.id)===game))game=String(fixtures[0]?.game_id??fixtures[0]?.id??'');
   const selectable=fixtures.filter(g=>Date.parse(g.kickoff_at)>now()).sort((a,b)=>Date.parse(a.kickoff_at)-Date.parse(b.kickoff_at));
   const liveIds=new Set(selectable.map(g=>String(g.game_id??g.id)));
   for(const id of selectedGames)if(!liveIds.has(id))selectedGames.delete(id);
   const pool=researchPool(s).filter(c=>c.market!=='anytime_td'&&inScope(c));
   if(!pool.some(c=>c.key===offerChoice))offerChoice=pool[0]?.key||'';
       host.innerHTML='<p class="muted">Automatic yardage, reception and passing-TD legs must have a simulated hit frequency between 50% and 75%; Anytime TD research uses 60/100. Passing-TD legs use shared game draws with other same-game props. When actual prices are available, exact search maximizes model expected profit on $1: joint all-win chance × product of decimal prices − 1. Ties go to higher joint all-win chance. Weather rank is only a last display tie-break. Model numbers are uncalibrated and research only. Pushes and void legs are not credited.</p>'+
    '<div class="grid"><label>Legs<select data-parlay-count aria-label="Parlay leg count">'+[2,3,4,5,6,7,8,9,10].map(n=>'<option value="'+n+'"'+(n===count?' selected':'')+'>'+n+' legs</option>').join('')+'</select></label>'+
    '<label>Ticket type<select data-parlay-mode aria-label="Parlay ticket type"><option value="across"'+(mode==='across'?' selected':'')+'>Different games</option><option value="same"'+(mode==='same'?' selected':'')+'>Same game</option><option value="custom"'+(mode==='custom'?' selected':'')+'>Custom games</option></select></label></div>'+ 
    (mode==='same'?'<label>Matchup<select data-parlay-game aria-label="Parlay matchup">'+fixtures.map(g=>{const id=String(g.game_id??g.id);return '<option value="'+esc(id)+'"'+(id===game?' selected':'')+'>'+esc(g.away+' @ '+g.home)+'</option>'}).join('')+'</select></label>':'')+
    (mode==='custom'?'<fieldset style="margin:8px 0;padding:10px;border:1px solid currentColor;border-radius:9px"><legend>Choose games · '+selectedGames.size+' selected</legend><div style="display:flex;gap:8px;flex-wrap:wrap"><button type="button" class="smallbtn" data-parlay-select-all>Select all</button><button type="button" class="smallbtn" data-parlay-clear-games>Clear</button></div>'+selectable.map(g=>{const id=String(g.game_id??g.id);return '<label style="display:flex;align-items:center;gap:8px;padding:6px 0"><input style="width:auto" type="checkbox" data-parlay-custom-game value="'+esc(id)+'"'+(selectedGames.has(id)?' checked':'')+'>'+'<span style="flex:1;min-width:0">'+esc(g.away+' @ '+g.home)+'</span><span class="muted" style="white-space:nowrap;font-variant-numeric:tabular-nums">'+esc(kickoffLabel(g))+'</span></label>'}).join('')+'<p class="statsline">Only selected matchups are eligible. Multiple legs per game are allowed. Use the board’s All games filter to see the full slate.</p></fieldset>':'')+
    (mainOnly?'':'<details class="nfl-offered-options" open><summary>Book options · '+offers.length+' entered</summary><p class="statsline">Add multiple players or alternative lines for the same player. Same-game tickets can include different markets for one player. Each market can use one line. Enter strict OVER lines: 3+ catches corresponds to OVER 2.5.</p>'+
    '<label>Player and market<select data-parlay-offer-player aria-label="Offered player and market">'+pool.map(c=>'<option value="'+esc(c.key)+'"'+(c.key===offerChoice?' selected':'')+'>'+esc(c.fixture.away+' @ '+c.fixture.home+' · '+c.p.player+' · '+c.d.label+' · '+c.researchScore+'/100')+'</option>').join('')+'</select></label>'+
    '<div class="grid"><label>Actual book OVER line<input type="number" min="0.5" step="0.5" data-parlay-offer-line value="'+esc(offerLine)+'" aria-label="New offered OVER line" placeholder="Exact book line"></label><label>American odds<input type="text" data-parlay-offer-odds value="'+esc(offerOdds)+'" aria-label="New offered American odds" placeholder="-110 or +150"></label></div>'+
    '<button type="button" class="smallbtn" data-parlay-offer-add>Add offered alternative</button><button type="button" class="smallbtn" data-parlay-offer-import>Use book lines entered on the board</button>'+
    '<div data-parlay-offer-list>'+offers.map(o=>{const c=researchPool(s).find(c=>c.key===o.candidateKey);return '<p class="statsline">'+esc(c?.p.player||'Unavailable player')+' · '+direction(c).toUpperCase()+' '+esc(o.line)+' '+esc(c?.d.label||'')+' · '+esc(Number(o.odds)>0?'+'+Number(o.odds):o.odds)+' <button type="button" class="smallbtn" data-parlay-offer-remove="'+esc(o.id)+'">Remove option</button></p>'}).join('')+'</div></details>'+
    '<button type="button" class="primary" data-parlay-optimize'+(!s.ready||running||noSelection()?' disabled':'')+'>Compare my options · '+count+' legs</button>')+
    '<button type="button" class="smallbtn" data-parlay-generate'+(!s.ready||noSelection()?' disabled':'')+'>Generate '+count+' research legs</button>'+
    (options.enablePriceScreen===true&&options.prepareLiveOdds?'<div data-live-odds-controls'+(canUseLiveOdds()?'':' hidden')+'><button type="button" class="smallbtn" data-parlay-price-screen'+(!s.ready||noSelection()||running?' disabled':'')+'>Generate price-screened research draft</button><p class="muted">Requires fresh exact Hard Rock prices and positive uncalibrated individual EV. Combined ticket value requires the actual book price.</p></div>':'')+
    (!mainOnly&&(s.candidates||[]).some(isTD)?'<button type="button" class="smallbtn" data-parlay-mixed-research'+(!s.ready||noSelection()?' disabled':'')+'>Explore mixed research with Anytime TDs</button>':'')+
    '<button type="button" class="primary" data-parlay-add-research'+(!draft.length||optimized||!s.ready?' disabled':'')+'>＋ Add all '+draft.length+' picks to Quick Slip</button>'+ 
    '<p class="statsline" data-parlay-status role="status">'+esc(message||(!s.ready?s.reason:'Research drafts include supported yardage, reception and passing-TD props within the 50–75% simulated hit band, plus unchanged Anytime TD research.'))+'</p>'+
    '<div data-parlay-legs>'+draft.map((c,i)=>{
     const q=quote(c,s);
     return '<section class="nfl-parlay-leg" data-parlay-key="'+esc(c.key)+'"><div class="row"><strong>Leg '+(i+1)+' · '+esc(c.p.player)+'</strong><span class="pill">'+c.researchScore+'/100</span></div>'+
      '<p class="statsline">'+esc(c.fixture.away+' @ '+c.fixture.home)+' · '+esc(c.d.label)+'</p><p class="statsline opponent-defense-rank"><strong>'+esc(c.opponentContext?.defensiveRankLabel||'Defensive rank unavailable')+'</strong></p>'+
      (isTD(c)?'<p class="statsline">Anytime TD research pick · matchup score only.</p>':(
      (optimized?'<p class="statsline"><strong>Selected book '+direction(c).toUpperCase()+' '+esc(c.bookLine)+' '+esc(c.d.label)+'</strong> · '+percent(c.scenarioRate)+' simulated.</p><p class="statsline">'+esc(c.selectionReason)+'</p>':'<p class="statsline">'+(mainOnly?'Hard Rock main line: ':'Research target: ')+researchLabel(c)+' · '+percent(c.scenarioRate)+' simulated.'+(mainOnly?'':' Availability at your book is unconfirmed.')+'</p>')+
      '<div class="grid"><label>Book '+direction(c).toUpperCase()+' line<input type="number" min="0" max="10000" step="0.5" inputmode="decimal" data-parlay-line="'+esc(c.key)+'" value="'+esc(q.line)+'"'+((optimized||mainOnly)?' readonly':'')+' aria-label="Parlay book '+direction(c).toUpperCase()+' line for '+esc(c.p.player)+'"></label>'+
      '<label>American odds<input type="text" data-parlay-odds="'+esc(c.key)+'" '+(mainOnly?'readonly ':'')+'value="'+esc(q.odds)+'" placeholder="-110 or +150" aria-label="Parlay American odds for '+esc(c.p.player)+'"></label></div>'+
      (options.getLiveQuote?'<p class="statsline" data-parlay-live-price="'+esc(c.key)+'">'+esc(priceText(c))+'</p>':'')+
      '<p class="statsline" data-parlay-review="'+esc(c.key)+'">'+legReviewHTML(c,s)+'</p>'))+
      '<button type="button" class="smallbtn" data-parlay-replace="'+esc(c.key)+'">Replace leg</button></section>';
    }).join('')+'</div>'+
    (draft.length&&!hasTD()?'<label>Book’s combined American odds<input type="text" data-parlay-combined value="'+esc(combinedOdds)+'" placeholder="Enter the book’s full-ticket price" aria-label="Combined parlay American odds"></label>'+
     '<label>Stake ($)<input type="number" min="0.01" max="100000" step="0.01" data-parlay-stake value="'+esc(stake)+'" aria-label="Parlay stake"></label>'+
     '<button type="button" class="primary" data-parlay-simulate'+(running?' disabled':'')+'>Simulate exact book lines</button>'+
     '<div class="statsline" data-parlay-result aria-live="polite">'+resultHTML(s)+'</div>'+
     '<button type="button" class="smallbtn" data-parlay-add>Add these book legs to Quick Slip</button>':hasTD()?'<p class="statsline" role="status">'+resultHTML(s)+'</p>':'')+
    (exclusions.length?'<details><summary>Why props were left out</summary><ul>'+exclusions.map(row=>'<li>'+esc(row.name||'Player')+' · '+esc(row.market||'')+(row.score===null||row.score===undefined?'':' · '+row.score+'/100')+' — '+esc(row.reason||'')+'</li>').join('')+'</ul></details>':'')+
    '<p class="muted">A draft is not a placed bet. Model expected profit and joint win chance are uncalibrated research only. Pushes and void legs are not credited. Exact-line comparison supports yardage, receptions and passing TDs. Passing-TD legs with missing history are blocked. Anytime TDs remain research drafts with estimated joint chances. Confirm injuries and the book’s parlay rules.</p>';
   lastQuotes=quoteFingerprint(s);
  }
  function refresh(){
   const s=state(),keys=allKeys(s);
   const changed=signature!==s.signature;
   const expired=draft.some(c=>!keys.has(c.key)||Date.parse(c.fixture?.kickoff_at)<=now());
   if(changed||expired){const hadDraft=draft.length;cancel();simulation=null;draft=[];quotes.clear();excludedLegs.clear();offers=[];optimized=false;offeredOutcomes.clear();combinedOdds='';signature=s.signature;message=hadDraft?'The board changed. Generate a fresh draft and recheck book lines.':'';render()}
   else if(running&&running.kind!=='optimize'&&running.fingerprint!==fingerprint(s)){cancel();simulation=null;combinedOdds='';message='A book line changed. Simulate the updated ticket.';render()}
   else if(simulation&&simulation.fingerprint!==fingerprint(s)){simulation=null;combinedOdds='';message='A book line changed. Simulate the updated ticket.';render()}
   else if(draft.length&&lastQuotes!==quoteFingerprint(s)){combinedOdds='';render()}
   else if(lastReady!==s.ready)render();
   lastReady=s.ready;
  }
  function generate(replaceKey=null,mixedResearch=false){
   if(mainOnly){if(mixedResearch)return [];return generateMain(false,replaceKey);}
   if(optimized&&replaceKey)return optimize(replaceKey);
   refresh();const s=state();
   if(!s.ready||noSelection()){message=noSelection()?'Select at least one matchup.':s.reason;render();return []}
   if(replaceKey){const old=draft.find(c=>c.key===replaceKey);if(old){excludedLegs.add(old.key);for(const c of [...draftPool(s),...(s.candidates||[]).filter(isTD)])if(playerId(c)===playerId(old)||personName(c)===personName(old))excludedLegs.add(c.key);}}else excludedLegs.clear();
   cancel();simulation=null;optimized=false;combinedOdds='';clearSelectionInfo();
   standardResearch=options.uniqueResearch===true&&!mixedResearch;
   const result=parlay.generate([...draftPool(s),...(standardResearch?[]:(s.candidates||[]).filter(isTD))].filter(c=>!excludedLegs.has(c.key)&&inScope(c)),{count,mode,gameId:game,gameIds:[...selectedGames],now:now(),onePlayer:standardResearch});
   exclusions=result.exclusions||[];objective=result.objective||null;estimated=result.estimate===true;
   if(!mixedResearch&&typeof options.optimizerWorkerFactory==='function')return optimize(null,true,true);
   draft=standardResearch?result.legs.filter(c=>!isTD(c)).filter((c,i,a)=>a.findIndex(x=>playerId(x)===playerId(c)||personName(x)===personName(c))===i):result.legs;
   if(draft.length<2){draft=[];message='Pass. Fewer than two compatible legs meet the '+parlay.MIN_RESEARCH_SCORE+'/100 research minimum and evidence checks.';render();return draft;}
   message=draft.length<count?'Found '+draft.length+' compatible qualifying legs of '+count+' requested. No filler legs added.':hasTD()?'Mixed research draft selected by estimated model single-leg probabilities or matchup rank for Anytime TD legs; no Anytime TD probability was invented.':'Draft ready. Enter each leg’s actual book line and price.';
   render();primeDraftPrices();return draft;
  }
  function addOffer(candidateKey,values={}){
   if(mainOnly)return false;
   refresh();const s=state(),c=researchPool(s).find(c=>c.key===candidateKey);
   const line=book.parseLine(values.line),check=book.evaluate({line:values.line,odds:values.odds});
   if(!s.ready||!c||!inScope(c)||!eligibleC(c)||line===null||['invalid-line','invalid-odds'].includes(check.status)){
    message='Choose a supported player and enter the actual whole/half-point OVER line and valid American odds.';render();return false;
   }
   if(offers.length>=120&&!offers.some(o=>o.candidateKey===candidateKey&&o.line===line)){message='Review or remove existing book options before adding more.';render();return false}
   cancel();simulation=null;draft=[];optimized=false;combinedOdds='';offeredOutcomes.clear();
   const previous=offers.find(o=>o.candidateKey===candidateKey&&o.line===line),offer={id:previous?.id||'offer-'+(++offerSerial),candidateKey,line,odds:String(values.odds)};
   offers=offers.filter(o=>o.id!==offer.id);offers.push(offer);offerLine='';offerOdds='';message=offers.length+' book options ready for comparison.';render();return true;
  }
  function removeOffer(id){
   if(!offers.some(o=>o.id===id))return false;
   cancel();offers=offers.filter(o=>o.id!==id);draft=[];simulation=null;optimized=false;combinedOdds='';offeredOutcomes.clear();message='Book options changed. Compare again.';render();return true;
  }
  async function generateMain(priceScreen=false,replaceKey=null){
   if(!canUseLiveOdds()){cancel();draft=[];simulation=null;quotes.clear();message='Sign in to generate a draft at Hard Rock main lines.';render();return null;}
   refresh();const s=state();if(!s.ready||noSelection()||!options.prepareLiveOdds){message='Current matchup data or private odds unavailable.';render();return null;}
   if(replaceKey)excludedLegs.add(replaceKey);else excludedLegs.clear();
   cancel();const begin=token,source=s.signature;draft=[];simulation=null;quotes.clear();combinedOdds='';message='Reading current Hard Rock main lines…';render();
   try{await options.prepareLiveOdds(researchPool(s).filter(inScope));}catch(_){if(begin===token){message='Private main lines unavailable.';render()}return null;}
   if(destroyed||!canUseLiveOdds()||begin!==token||state().signature!==source)return null;
   return optimize(null,true,true,priceScreen,true);
  }
  async function generatePriceScreened(){
   if(mainOnly)return generateMain(true);
   if(options.enablePriceScreen!==true)return null;
   if(!canUseLiveOdds()){cancel();draft=[];simulation=null;combinedOdds="";message="Sign in to generate a price-screened draft.";render();return null;}
   refresh();const s=state();
   if(!s.ready||noSelection()||!options.prepareLiveOdds){message='Private odds or current matchup research unavailable.';render();return null}
   cancel();const begin=token,source=s.signature;draft=[];simulation=null;combinedOdds='';message='Reading fresh private Hard Rock prices…';render();
   try{await options.prepareLiveOdds(researchPool(s).filter(inScope));}
   catch(_){if(begin===token){message='Private quotes could not be loaded. No price-screened ticket.';render()}return null}
   if(destroyed||!canUseLiveOdds()||begin!==token||state().signature!==source)return null;
   return optimize(null,true,false,true);
  }
  function optimize(replaceKey=null,research=false,keepExclusions=false,priceScreen=false,mainPrepared=false){
   if(mainOnly&&!mainPrepared)return generateMain(priceScreen,replaceKey);
   if(priceScreen&&!canUseLiveOdds())return Promise.resolve(null);
   refresh();const s=state();
   if(noSelection()){message='Select at least one matchup.';render();return Promise.resolve(null)}
   if(!s.ready||!optimizer){message=s.reason||'Offered-line comparison is unavailable. Refresh and retry.';render();return Promise.resolve(null)}
   if(replaceKey){const old=draft.find(c=>c.key===replaceKey);if(old)excludedLegs.add(old.key)}else if(!keepExclusions)excludedLegs.clear();
   standardResearch=research&&options.uniqueResearch===true;
   const basePool=(research&&!priceScreen&&!mainOnly?draftPool(s):researchPool(s)).filter(c=>!excludedLegs.has(c.key)&&inScope(c)&&(!research||(mainOnly?eligibleBeforeQuote(c):eligibleC(c))));
   const counts={matched:0,line:0,price:0,value:0};
   const pool=mainOnly?basePool.map(c=>mainCandidate(c,s,counts,priceScreen)).filter(Boolean):priceScreen?basePool.map(c=>pricedCandidate(c,counts)).filter(Boolean):basePool;
   const byKey=new Map(pool.map(c=>[c.key,c]));
   const selected=research?[...pool].sort((a,b)=>(mainOnly?b.valueGap-a.valueGap:priceScreen?b.priceEv-a.priceEv:0)||b.scenarioRate-a.scenarioRate||b.researchScore-a.researchScore)
    .map(c=>({id:c.key,candidateKey:c.key,line:bookLine(c),...(priceScreen?{odds:c.priceOdds}:{})})):offers.filter(o=>byKey.has(o.candidateKey));
   if(selected.length<(research?2:count)){cancel();draft=[];simulation=null;optimized=false;combinedOdds='';offeredOutcomes.clear();clearSelectionInfo();message=mainOnly?'No value legs. '+counts.matched+' fresh Hard Rock main-line quotes matched. '+counts.line+' failed the simulation rules, '+counts.price+' failed the price rules, and '+counts.value+' lacked positive model value. At least two compatible players must have a model chance above the price chance.'+(options.marketStressSport?' The independent edge must also survive the locked no-vig market stress test; missing opposite main quotes are held.':''):priceScreen?'No price-screened ticket. '+counts.matched+' fresh exact quotes matched eligible research. '+counts.line+' failed the simulation rules, '+counts.price+' failed the price rules, and '+counts.value+' lacked positive model-estimated value. At least two compatible legs must qualify.':research?'Pass. Fewer than two legs meet the 70/100 research minimum and 50–75% simulated hit band.':'Add at least '+count+' offered alternatives before comparing a complete ticket.';render();return Promise.resolve(null)}
   cancel();draft=[];simulation=null;optimized=false;combinedOdds='';offeredOutcomes.clear();clearSelectionInfo();const runToken=token,source=s.signature,groups=new Map();
   for(const o of selected){const c=byKey.get(o.candidateKey),id=gameId(c);if(!groups.has(id))groups.set(id,{id,fixture:c.fixture,markets:new Map()});groups.get(id).markets.set(playerId(c)+'|'+c.market,{id:playerId(c),market:c.market})}
   const queue=[...groups.values()],results=new Map();let resolve;const promise=new Promise(r=>{resolve=r});
   const task={kind:'optimize',active:new Set(),resolve};running=task;message=research?'Comparing complete tickets at the research lines…':'Comparing your book’s alternatives in shared game outcomes…';render();
   const stop=reason=>{if(running!==task)return;cancel();message=reason;render()};
   function applyResult(result){
    if(destroyed||running!==task||token!==runToken)return;
    const fresh=state();if(!fresh.ready||fresh.signature!==source){stop('The player or game sources changed. Recheck your book options.');return}
    if(!result||typeof result.available!=='boolean'||!Array.isArray(result.legs)||result.available&&(research?(result.legs.length<2||result.legs.length>count):result.legs.length!==count)||!result.available&&result.legs.length){stop('A complete option comparison is unavailable.');return}
    const provisional=!mainOnly&&!priceScreen&&research&&options.provisional===true&&result.algorithm==='nfl-beam-provisional-v1';
    if((provisional||standardResearch)&&!uniquePlayers(result.legs)){stop('Automatic draft rejected: one prop per player is required. Choose fewer legs.');return;}
    const rates=parlay.combine(result.groups||[]);
    exclusions=result.exclusions||[];objective=result.objective||null;estimated=result.estimate===true;
    const shorter=result.shorter;
    const shorterNote=shorter?.count===count-1&&shorter.count>=2&&Number.isFinite(shorter.jointFrequency)&&shorter.jointFrequency>=0&&shorter.jointFrequency<=1
     ?' Best '+shorter.count+'-leg result in this search: '+percent(shorter.jointFrequency)+' simulated.':'';
    if(result.available&&(rates.status!=='ready'||result.groups.some(g=>!g.estimated&&(g.outcomeSetId!==results.get(g.gameId)?.outcomeSetId||g.parlay.count!==10000)||g.parlay.legs!==result.legs.filter(c=>gameId(byKey.get(c.key)||{})===g.gameId).length))){stop('The ticket outcomes do not match the current game batches.');return}
    if(result.available&&result.legs.some(c=>{
     const tdLeg=c.market==='anytime_td';
     if(!tdLeg&&(!Number.isFinite(c.scenarioRate)||c.scenarioRate<parlay.MIN_DRAFT_FREQUENCY||c.scenarioRate>parlay.MAX_DRAFT_FREQUENCY))return true;
     const base=byKey.get(c.key),offer=selected.find(o=>o.id===c.offerId&&o.candidateKey===c.key&&o.line===c.bookLine);
     const settlement=base?results.get(gameId(base))?.settlements?.find(r=>r.id===playerId(base)&&r.market===base.market):null;
     if(provisional){
      const alt=[base,...(base?.alternatives||[])].find(a=>a&&(base.side==='under'?a.line:a.line-.5)===c.bookLine&&Math.abs(a.scenarioRate-c.scenarioRate)<=.000051),sim=base?results.get(gameId(base)):null;
      const rows=sim?.playerOutcomes?.filter(r=>String(r.id)===playerId(base)&&r.market===base.market&&r.outcomeSetId===sim.outcomeSetId);
      return !base||!selected.some(o=>o.candidateKey===c.key)||!alt||rows?.length!==1||rows[0].values.length!==sim.count||Math.abs(rows[0].values.filter(v=>v>=alt.line).length/sim.count-c.scenarioRate)>1e-10;
     }
     if(research)return !base||!offer||bookLine(base)!==offer.line||(base.market==='anytime_td'?false:!Number.isFinite(c.scenarioRate)||Math.abs(base.scenarioRate-c.scenarioRate)>0.000051);
     const checked=offer?book.evaluate({settlement,line:offer.line,odds:offer.odds,side:direction(base)}):null;
     return !base||checked?.status!=='ready'||!Number.isFinite(c.scenarioRate)||Math.abs(checked.winRate-c.scenarioRate)>1e-10||checked.american!==c.bookOdds;
    })){stop('The selected options do not match the current exact book lines.');return}
    if(mainOnly&&result.available&&result.legs.some(c=>!sameMain(byKey.get(c.key)||{}))){stop('Hard Rock main lines changed. No ticket saved.');return;}
    if(priceScreen&&result.available&&!result.legs.every(c=>{const base=byKey.get(c.key);const current=base&&liveReview(base);return !!current&&current.q.american_odds===base.priceOdds&&current.v?.estimatedEv>0})){stop('Fresh exact individual prices changed. Recheck the price-screened draft. No unpriced fallback.');return}
    if(research){
     running=null;
     draft=result.legs.map(c=>{const base=byKey.get(c.key);return provisional?{...base,line:c.bookLine+.5,scenarioRate:c.scenarioRate}:base;});
     if(mainOnly){for(const c of draft)quotes.set(c.key,{line:String(c.mainLine),odds:String(c.mainOdds)});if(result.available&&rates.status==='ready')simulation={groups:result.groups,rates,fingerprint:fingerprint(fresh)};}
     const jointLabel=result.estimate?'Joint estimated all-win chance':'Joint research hit frequency';
     const profitText=result.objective&&Number.isFinite(result.objective.expectedProfit)?' Model expected profit on $1: '+(result.objective.expectedProfit>=0?'+$':'-$')+Math.abs(result.objective.expectedProfit).toFixed(2)+' ('+signedPercent(result.objective.expectedProfit)+' of stake). Uncalibrated research only.':'';
     message=result.available?(priceScreen?'Price-screened research: positive estimated individual EV, not verified parlay value. ':'Exact expected-profit search. ')+jointLabel+' '+percent(rates.allWinRate)+(mainOnly?' at confirmed main lines.':' at the suggested lines.')+(result.estimate?' Joint chance is estimated for Anytime TD legs; no simulated Anytime TD outcomes exist.':'')+profitText+' Pushes and void legs are not credited.'+(draft.length<count?' Found '+draft.length+' compatible qualifying legs of '+count+' requested. No filler legs added.':'')+shorterNote:[result.fallbackReason,result.reason].filter(Boolean).join(' ');
     render();if(!mainOnly&&!priceScreen)primeDraftPrices();resolve(result);return;
    }
    running=null;optimized=result.available===true;draft=result.legs.map(c=>({...byKey.get(c.key),offered:true,offerId:c.offerId,bookLine:c.bookLine,bookOdds:c.bookOdds,scenarioRate:c.scenarioRate,selectionReason:c.selectionReason}));offeredOutcomes=results;exclusions=result.exclusions||[];objective=result.objective||null;estimated=result.estimate===true;
    for(const c of draft)quotes.set(c.key,{line:String(c.bookLine),odds:String(c.bookOdds)});
    if(optimized&&rates.status==='ready')simulation={groups:result.groups,rates,fingerprint:fingerprint(fresh)};
    else if(optimized){draft=[];optimized=false}
    message=result.reason+shorterNote;render();resolve(result);
   }
   function pump(){
    if(destroyed||running!==task||token!==runToken)return;
    while(task.active.size<2&&queue.length){
     const group=queue.shift();let worker;try{worker=options.workerFactory()}catch{stop('Simulation worker unavailable; no ticket was selected.');return}
     const job={worker,timer:null};task.active.add(job);job.timer=setTimer(()=>stop('Option comparison timed out. Retry with current sources.'),45000);
     worker.onerror=()=>stop('Option simulation failed; no partial ticket percentage is supplied.');
     worker.onmessage=event=>{
      if(running!==task||token!==runToken)return;
      worker.terminate();clearTimer(job.timer);task.active.delete(job);
      const r=event.data?.result,expected=s.simulations?.get(group.id);
      if(event.data?.requestId!==runToken||r?.count!==10000||r.seed!==982451653||!r.outcomeSetId||!Array.isArray(r.playerOutcomes)||expected?.modelVersion&&r.modelVersion!==expected.modelVersion){stop('Complete aligned outcomes are unavailable. Refresh before selecting a ticket.');return}
      results.set(group.id,r);pump();
     };
     const players=s.records.filter(p=>p.market==='ATD'&&((p.team===group.fixture.home&&p.opp===group.fixture.away)||(p.team===group.fixture.away&&p.opp===group.fixture.home)));
     try{worker.postMessage({players,count:10000,seed:982451653,selected:[],options:{weatherFixture:group.fixture,weatherNow:now(),collectSettlements:true,collectPlayerOutcomes:[...group.markets.values()]},requestId:runToken})}catch{stop('Offered options could not be simulated.');return}
    }
    if(!queue.length&&!task.active.size){
     const currentState=state();if(!currentState.ready||currentState.signature!==source){stop('The player or game sources changed. Recheck your book options.');return}
     const config={count,mode,gameId:game,gameIds:[...selectedGames],now:now(),research,priceScreen,rankByGap:mainOnly,mainOnly,provisional:!mainOnly&&!priceScreen&&options.provisional===true&&!pool.some(c=>c.side==='under'),onePlayer:standardResearch};
     if(typeof options.optimizerWorkerFactory==='function'){
      let worker;try{worker=options.optimizerWorkerFactory()}catch{stop('The option comparison worker could not start.');return}
      const job={worker,timer:null};task.active.add(job);job.timer=setTimer(()=>stop('Option search timed out. Review fewer alternatives and retry.'),45000);
      worker.onerror=()=>stop('The option comparison failed. No ticket was selected.');
      worker.onmessage=e=>{if(running!==task||token!==runToken)return;worker.terminate();clearTimer(job.timer);task.active.delete(job);if(e.data?.requestId!==runToken||e.data?.error){stop('The option comparison returned incomplete data.');return}applyResult(e.data.result)};
      const compact=pool.map(c=>({...c,fixture:{game_id:gameId(c),home:c.fixture.home,away:c.fixture.away,kickoff_at:c.fixture.kickoff_at}}));
      try{worker.postMessage({requestId:runToken,candidates:compact,offers:selected,simulations:[...results].map(([id,r])=>[id,{count:r.count,seed:r.seed,modelVersion:r.modelVersion,outcomeSetId:r.outcomeSetId,playerOutcomes:r.playerOutcomes}]),options:config})}catch{stop('The offered alternatives could not be compared.')}
     }else applyResult(optimizer.optimize(pool,selected,results,config));
    }
   }
   pump();return promise;
  }
  function updateResults(){
   const s=current();if(!s){refresh();return}
   for(const target of host.querySelectorAll?.('[data-parlay-review]')||[]){const c=draft.find(c=>c.key===target.dataset.parlayReview);if(c)target.innerHTML=legReviewHTML(c,s)}
   const target=host.querySelector?.('[data-parlay-result]');if(target)target.innerHTML=resultHTML(s);else render();
   lastQuotes=quoteFingerprint(s);
  }
  function setQuote(key,values){
   if(mainOnly)return false;
   const s=current(),c=draft.find(c=>c.key===key);if(!s||!c){refresh();return false}
   const old=quote(c,s),q={...old};
   if(optimized&&Object.hasOwn(values||{},'line')&&String(values.line)!==String(old.line)){message='Add the revised line as a book option above, then compare again to rerank the ticket.';updateResults();return false}
   for(const field of ['line','odds'])if(Object.hasOwn(values||{},field))q[field]=typeof values[field]==='string'||typeof values[field]==='number'?String(values[field]):'';
   quotes.set(key,q);
   if(optimized&&q.odds!==old.odds){const offer=offers.find(o=>o.id===c.offerId);if(offer)offer.odds=q.odds;}
   for(const node of host.querySelectorAll?.('[data-parlay-line],[data-parlay-odds]')||[]){const value=node.dataset.parlayLine===key?q.line:node.dataset.parlayOdds===key?q.odds:null;if(value!==null&&node.value!==value)node.value=value}
   if(q.line!==old.line){cancel();simulation=null}
   if(q.line!==old.line||q.odds!==old.odds){combinedOdds='';const input=host.querySelector?.('[data-parlay-combined]');if(input)input.value=''}
   updateResults();return true;
  }
  function simulate(){
   if(mainOnly&&draft.some(c=>!sameMain(c))){refreshPrices();return Promise.resolve(null);}
   if(hasTD()){message=resultHTML(state());render();return null}
   const s=current();if(!s||draft.length<2){message='Generate a complete, current draft before simulating.';render();return Promise.resolve(null)}
   const checked=draft.map(c=>({c,r:review(c,s),q:quote(c,s)}));
   if(checked.some(x=>x.r.status!=='ready')){message='Enter a valid book OVER line and American odds for every leg.';render();return Promise.resolve(null)}
   cancel();simulation=null;const runToken=token,runFingerprint=fingerprint(s),groups=new Map();
   for(const x of checked){const id=gameId(x.c);if(!groups.has(id))groups.set(id,{gameId:id,fixture:x.c.fixture,legs:[]});groups.get(id).legs.push({id:playerId(x.c),market:x.c.market,line:x.r.line,side:direction(x.c)})}
   const queue=[...groups.values()],results=[];
   let resolve;const promise=new Promise(r=>{resolve=r});running={active:new Set(),resolve,fingerprint:runFingerprint};const task=running;
   message='Running exact book lines in the shared game model.';render();
   function stop(reason){if(running!==task)return;cancel();message=reason;render()}
   function pump(){
    if(destroyed||token!==runToken||running!==task)return;
    while(task.active.size<2&&queue.length){
     const group=queue.shift();let worker;
     try{worker=options.workerFactory()}catch{stop('Simulation unavailable. Try again with current data.');return}
     const job={worker,timer:null};task.active.add(job);
     job.timer=setTimer(()=>stop('Ticket simulation timed out. Try again.'),45000);
     worker.onmessage=event=>{
      if(running!==task||token!==runToken)return;
      worker.terminate();clearTimer(job.timer);task.active.delete(job);
      const result=event.data?.result,p=result?.parlay;
      if(event.data?.requestId!==runToken||!p||p.legs!==group.legs.length||p.count!==10000||result.count!==10000){stop('Ticket simulation unavailable; no partial ticket percentage is shown.');return}
      results.push({gameId:group.gameId,parlay:p});pump();
     };
     worker.onerror=()=>stop('Ticket simulation failed; no partial ticket percentage is shown.');
     const players=s.records.filter(p=>p.market==='ATD'&&((p.team===group.fixture.home&&p.opp===group.fixture.away)||(p.team===group.fixture.away&&p.opp===group.fixture.home)));
     try{worker.postMessage({players,count:10000,seed:982451653,selected:[],options:{weatherFixture:group.fixture,weatherNow:now(),parlayLegs:group.legs},requestId:runToken})}
     catch{stop('Ticket simulation unavailable.');return}
    }
    if(!queue.length&&!task.active.size){
     const fresh=current();if(!fresh){stop('The board changed. Generate a fresh ticket.');return}
     if(fingerprint(fresh)!==runFingerprint){stop('A book line changed. Simulate the updated ticket.');return}
     const rates=parlay.combine(results,{});
     if(rates.status!=='ready'){stop('Ticket simulation returned incomplete outcomes.');return}
     running=null;simulation={groups:results,rates,fingerprint:runFingerprint};message='Ticket simulation complete. Review the book’s full-ticket price.';render();resolve(rates);
    }
   }
   pump();return promise;
  }
  function addResearch(){
   if(mainOnly)return add();
   const s=current();
   if(!s||draft.length<2||optimized){message='Explore current unpriced research targets first.';render();return false}
   if(standardResearch&&!uniquePlayers(draft)){message='Duplicate-player automatic draft; no picks saved.';render();return false;}
   const distinct=new Set(draft.map(c=>JSON.stringify([playerId(c),c.market])));
   if(distinct.size!==draft.length){message='Duplicate player markets in research draft; no picks saved.';render();return false}
   for(const c of draft){
    if(isTD(c))continue;
    const line=Number(c.line);
    if(!(direction(c)==='under'?Number.isSafeInteger(line*2):Number.isSafeInteger(line))||line<0){message='An unsupported research target was found; no picks saved.';render();return false}
   }
   for(const c of draft){
    options.quickSlip.add({sport:'NFL',game:c.fixture.away+' @ '+c.fixture.home,gameId:gameId(c),
     player:c.p.player,playerId:playerId(c),team:c.p.team,opponent:c.p.opp,market:c.d.label,marketKey:c.market,
     side:isTD(c)?'winner':direction(c)==='under'?'under':'at_least',recommendationLine:isTD(c)?null:Number(c.line),line:isTD(c)?null:Number(c.line),
     recommendation:isTD(c)?c.d.label:researchLabel(c)+' '+c.d.label,
     researchScore:c.researchScore,scenarioRate:c.scenarioRate,researchMethod:'nfl-unpriced-research-target',
     notes:'Unpriced research target only. Verify availability, current injury status, sportsbook line and odds before betting.'});
   }
   message='Added all '+draft.length+' suggested research picks to Quick Slip. Existing picks kept. No sportsbook prices were assumed.';render();return true;
  }
  function add(){
   if(mainOnly&&draft.some(c=>!sameMain(c))){refreshPrices();return false;}
   const s=current();if(!s||!simulation||simulation.fingerprint!==fingerprint(s)||draft.length<2){message='Simulate the complete current ticket before saving its book legs.';render();return false}
   const checked=draft.map(c=>({c,q:quote(c,s),r:review(c,s)}));
   if(checked.some(x=>x.r.status!=='ready')){message='Every saved leg needs its actual book line and price.';render();return false}
   for(const {c,q,r}of checked)options.quickSlip.add({sport:'NFL',game:c.fixture.away+' @ '+c.fixture.home,gameId:gameId(c),
    player:c.p.player,playerId:playerId(c),team:c.p.team,opponent:c.p.opp,market:c.d.label,marketKey:c.market,
    side:direction(c),recommendationLine:r.line,line:r.line,recommendation:direction(c).toUpperCase()+' '+r.line+' '+c.d.label,
    researchScore:c.researchScore,scenarioRate:r.winRate,americanOdds:r.american,...(direction(c)==='under'?{underOdds:r.american}:{overOdds:r.american}),
    ...(optimized?{researchMethod:'nfl-offered-parlay',linePolicy:'nfl-offered-lines-v1',selectionReason:c.selectionReason,simulationModel:offeredOutcomes.get(gameId(c))?.modelVersion,simulationCount:offeredOutcomes.get(gameId(c))?.count}:{}),
    notes:'User-entered book '+direction(c).toUpperCase()+' '+q.line+' at '+(r.american>0?'+':'')+r.american+'. Parlay model is uncalibrated; book acceptance and reduced-ticket rules remain unverified.'});
   message='Added '+checked.length+' exact book legs to Quick Slip. Existing selections were retained.';render();return true;
  }
  function resetScope(){cancel();draft=[];simulation=null;optimized=false;combinedOdds='';excludedLegs.clear();offeredOutcomes.clear();clearSelectionInfo();message='';render()}
  function change(event){
   const data=event.target.dataset;
   if(Object.hasOwn(data,'parlayOfferPlayer'))offerChoice=event.target.value;
   if(Object.hasOwn(data,'parlayCount')){count=Number(event.target.value);draft=[];cancel();simulation=null;render()}
   if(Object.hasOwn(data,'parlayMode')){mode=event.target.value;resetScope()}
   if(Object.hasOwn(data,'parlayCustomGame')){if(event.target.checked)selectedGames.add(event.target.value);else selectedGames.delete(event.target.value);resetScope()}
   if(Object.hasOwn(data,'parlayGame')){game=event.target.value;resetScope()}
  }
  function input(event){
   const data=event.target.dataset;
   if(Object.hasOwn(data,'parlayOfferLine'))offerLine=event.target.value;
   if(Object.hasOwn(data,'parlayOfferOdds'))offerOdds=event.target.value;
   if(data.parlayLine)setQuote(data.parlayLine,{line:event.target.value});
   if(data.parlayOdds)setQuote(data.parlayOdds,{odds:event.target.value});
   if(Object.hasOwn(data,'parlayCombined')){combinedOdds=event.target.value;updateResults()}
   if(Object.hasOwn(data,'parlayStake')){stake=event.target.value;updateResults()}
  }
  function click(event){
   const button=event.target.closest?.('button');if(!button)return;
   if(Object.hasOwn(button.dataset,'parlaySelectAll')){for(const g of state().fixtures||[])if(Date.parse(g.kickoff_at)>now())selectedGames.add(String(g.game_id??g.id));resetScope()}
   if(Object.hasOwn(button.dataset,'parlayClearGames')){selectedGames.clear();resetScope()}
   if(Object.hasOwn(button.dataset,'parlayGenerate'))generate();if(Object.hasOwn(button.dataset,'parlayPriceScreen'))generatePriceScreened();
   if(Object.hasOwn(button.dataset,'parlayOfferAdd'))addOffer(offerChoice,{line:offerLine,odds:offerOdds});
   if(button.dataset.parlayOfferRemove)removeOffer(button.dataset.parlayOfferRemove);
   if(Object.hasOwn(button.dataset,'parlayOfferImport')){const s=state();for(const [key,q]of Object.entries(s.quotes||{}))if(String(q.line??'').trim()&&String(q.odds??'').trim()&&researchPool(s).some(c=>c.key===key&&inScope(c)))addOffer(key,q)}
   if(Object.hasOwn(button.dataset,'parlayOptimize'))optimize();
   if(Object.hasOwn(button.dataset,'parlayMixedResearch'))generate(null,true);
   if(button.dataset.parlayReplace)generate(button.dataset.parlayReplace);
   if(Object.hasOwn(button.dataset,'parlaySimulate'))simulate();
   if(Object.hasOwn(button.dataset,'parlayAddResearch'))addResearch();
   if(Object.hasOwn(button.dataset,'parlayAdd'))add();
  }
  host.addEventListener('click',click);host.addEventListener('change',change);host.addEventListener('input',input);refresh();
  return {refresh,refreshPrices,generate,generatePriceScreened,setQuote,simulate,add,addOffer,removeOffer,optimize,getOffers:()=>offers.map(o=>({...o})),getDraft:()=>draft.map(c=>({...c})),destroy(){destroyed=true;cancel();host.removeEventListener('click',click);host.removeEventListener('change',change);host.removeEventListener('input',input)}};
 }
 return {create};
});

