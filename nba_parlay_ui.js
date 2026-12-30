/* NBA research tickets: supported players, shared outcomes, and exact book lines. */
(function(root,factory){
 const common=typeof module==='object'&&module.exports;
 const api=factory(common?require('./nba_parlay.js'):root.PropShopNBAParlay,common?require('./market_odds.js'):root.CookItUpPricing,common?require('./prop_value.js'):root.PropShopValue);
 if(common)module.exports=api;root.PropShopNBAParlayUI=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(parlay,pricing,value){
 'use strict';
 const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const percent=value=>Number.isFinite(value)?(100*value).toFixed(1)+'%':'unavailable';
 const labels={points:'points',rebounds:'rebounds',assists:'assists',threes:'three-pointers',pr:'points + rebounds',pa:'points + assists',ra:'rebounds + assists',pra:'points + rebounds + assists',steals:'steals',blocks:'blocks',stocks:'steals + blocks'};
 const label=c=>labels[String(c.market||'').toLowerCase()]||String(c.market||'player prop');
 const fixture=c=>c.game||c.fixture||{};
 const gameId=c=>String(c.gameId??fixture(c).id??fixture(c).game_id??'');
 const playerId=c=>String(c.playerId??c.player_id??'');
 const name=c=>String(c.name??c.player??'Player');
 const score=c=>Number.isFinite(c.score)?c.score:c.researchScore;
 const gameLabel=c=>String(fixture(c).away||'Away')+' @ '+String(fixture(c).home||'Home');
 const sourceTime=c=>fixture(c).date||fixture(c).kickoff_at;
 const numberLine=raw=>{
  if(raw===null||raw===undefined||String(raw).trim()==='')return null;
  const value=Number(raw);return Number.isFinite(value)&&value>=.5&&value<=400&&Number.isInteger(value*2)?value:null;
 };
 const hash=values=>{let h=2166136261;for(const value of values||[]){const text=String(value)+'|';for(let i=0;i<text.length;i++){h^=text.charCodeAt(i);h=Math.imul(h,16777619)}}return (h>>>0).toString(16)};
 const fingerprint=c=>JSON.stringify([c.key,playerId(c),name(c),gameId(c),fixture(c).id,fixture(c).home,fixture(c).away,sourceTime(c),fixture(c).status,c.team,c.opponent,
  c.market,c.side,c.line,score(c),c.matchupRating?.score,c.eligible,c.status,c.parlayEligible,c.reviewRequired,c.outcomeSetId,c.inputTimes,c.roleEvidence,c.linePolicy,c.availabilitySensitivity,
  c.selectedLineEvidence,Array.isArray(c.samples)?c.samples.length:null,hash(c.samples)]);
 const poolSignature=payload=>JSON.stringify([payload.signature??null,payload.candidates.map(c=>[String(c.key||''),fingerprint(c)]).sort((a,b)=>a[0].localeCompare(b[0]))]);
 const complete=result=>result?.available===true&&result.status!=='PASS'&&Number.isFinite(result.jointFrequency);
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

 function create(options){
  const host=options.root,now=options.now||Date.now;
  let count=3,mode='cross_game',game='',pool=[],signature=null,draft=[],selection=null,message='',combinedOdds='',stake='10';
  let destroyed=false,pending=false,operation=0,edits=0;
  const quotes=new Map();
  const quote=c=>quotes.get(c.key)||{line:'',odds:''};
  const games=()=>[...new Map(pool.map(c=>[gameId(c),{id:gameId(c),label:gameLabel(c),date:sourceTime(c)}])).values()].filter(g=>g.id&&Date.parse(g.date)>now()).sort((a,b)=>Date.parse(a.date)-Date.parse(b.date)||a.id.localeCompare(b.id));
  const mainOnly=typeof options.getMainQuote==='function';
  function currentMain(c){const q=options.getMainQuote?.(c);return q?.line_type==='main'&&numberLine(q.line)!==null&&typeof q.line==='number'&&Number.isSafeInteger(q.american_odds)&&Math.abs(q.american_odds)>=100?q:null;}
  function sameMain(c){const q=currentMain(c);return !!q&&q.line===c.line&&q.american_odds===c.mainOdds&&(!options.marketStressSport||Number.isSafeInteger(q.opposite_american_odds)&&q.opposite_american_odds===c.mainOppositeOdds);}
  function mainValue(candidate,exact,q){
   if(typeof value?.evaluate!=='function')return null;
   const signature=[gameId(candidate),playerId(candidate),candidate.market,candidate.side,candidate.line].join('|');
   return value.evaluate({matchupScore:score(candidate),minScore:80,
    forecast:{signature,winProbability:exact.winFrequency,pushProbability:exact.pushFrequency||0},
    quote:{...q,signature},now:now(),marketStressSport:options.marketStressSport});
  }
  function mainCandidate(c,counts,priceScreen){
   const q=currentMain(c);if(!q)return null;
   counts.matched++;
   const candidate={...c,line:q.line,mainOdds:q.american_odds};
   const exact=parlay.evaluateLeg(candidate,{now:now()});
   if(!exact?.available||parlay.draftLineIssue(c.market,q.line,exact.winFrequency)){counts.line++;return null;}
   const val=mainValue(candidate,exact,q);
   if(!val||!Number.isFinite(val.estimatedEv)||val.estimatedEv<=0||!(val.probabilityEdge>0)||val.marketStressRequired&&!val.marketStressPass){counts.value++;return null;}
   candidate.valueGap=val.marketStressRequired?(1-val.pushProbability)*(val.marketStressProbability-val.breakEven):val.probabilityEdge;candidate.valueEv=val.marketStressRequired?val.marketStressEv:val.estimatedEv;
   if(val.marketStressRequired){candidate.mainOppositeOdds=q.opposite_american_odds;candidate.marketStressEv=val.marketStressEv;}
   if(priceScreen){
    if(q.american_odds<-200){counts.juice++;return null;}
    candidate.priceEv=val.marketStressRequired?val.marketStressEv:val.estimatedEv;
   }
   return candidate;
  }
  function priceReview(c,line=c.line){
   const q=options.getLiveQuote?.(c,line);
   if(!q)return {status:'missing'};
   const exact=parlay.evaluateLeg({...c,line},{now:now()});
   if(!exact?.available||parlay.draftLineIssue(c.market,line,exact.winFrequency))return {status:'line'};
   if(q.american_odds<-200)return {status:'juice'};
   const v=options.reviewLiveQuote?.(c,line,{probability:exact.winFrequency,pushProbability:exact.pushFrequency||0},q);
   if(!Number.isFinite(v?.estimatedEv)||v.estimatedEv<=0)return {status:'value'};
   return {status:'qualified',q,v};
  }
  const positivePrice=c=>priceReview(c).status==='qualified';
  function pricedCandidate(c,counts){
   const offered=value.bestOffer(options.getLiveLines?.(c)||[c.line],line=>{
    const review=priceReview(c,line);
    if(review.status!=='missing')counts.matched++;
    if(review.status!=='qualified'&&review.status!=='missing')counts[review.status]++;
    return review.status==='qualified'?review:null;
   },{minOdds:-200});
   return offered?{...c,line:offered.line,priceOdds:offered.q.american_odds,priceEv:offered.v.estimatedEv}:null;
  }
  function priceText(c){
   const q=options.getLiveQuote?.(c,c.line);
   if(!q)return 'Hard Rock: no fresh exact price for this draft line.';
   const exact=parlay.evaluateLeg(c,{now:now()});
   const v=exact?.available&&options.reviewLiveQuote?.(c,c.line,{probability:exact.winFrequency,pushProbability:exact.pushFrequency||0},q);
   return 'Hard Rock: '+q.display_selection+' '+(q.american_odds>0?'+':'')+q.american_odds+(Number.isFinite(v?.estimatedEv)?' · model EV '+(v.estimatedEv>0?'+':'')+percent(v.estimatedEv)+' (uncalibrated; individual leg only).':'');
  }
  const canUseLiveOdds=()=>options.canUseLiveOdds?.()===true;
  function refreshPrices(){
   if(mainOnly&&draft.some(c=>!sameMain(c))){clearDraft('Hard Rock main line or price changed. Generate a fresh draft.');render();return;}
   const control=host.querySelector?.("[data-live-odds-controls]");
   if(control)control.hidden=!canUseLiveOdds();
   for(const n of host.querySelectorAll?.('[data-nba-parlay-live-price]')||[]){
    const c=draft.find(c=>c.key===n.dataset.nbaParlayLivePrice);if(c)n.textContent=priceText(c);
   }
  }
  function clearDraft(reason=''){
   draft=[];selection=null;quotes.clear();combinedOdds='';edits++;if(reason)message=reason;
  }
  function checkedLegs(){
   if(draft.length!==count||mainOnly&&draft.some(c=>!sameMain(c)))return null;
   const rows=draft.map(c=>({c,q:quote(c),line:numberLine(quote(c).line)}));
   if(rows.some(row=>row.line===null))return null;
   return rows.map(row=>({...row.c,line:row.line}));
  }
  function draftEligible(legs){return parlay.uniqueDraft?.(legs)===true&&legs.every(c=>{const r=parlay.evaluateLeg(c,{now:now()});return r.available&&typeof parlay.draftLineIssue==='function'&&!parlay.draftLineIssue(c.market,c.line,r.winFrequency);});}
  function evaluation(){const legs=checkedLegs();return legs?(draftEligible(legs)?parlay.evaluate(legs,{now:now()}):{available:false,reason:'Each generated leg must have a simulated hit frequency between 50% and 60% at the exact entered line.'}):null}
  function legRate(c){
   const line=numberLine(quote(c).line);if(line===null)return null;
   const result=parlay.evaluateLeg({...c,line},{now:now()});
   return result?.available===true&&Number.isFinite(result.winFrequency)?{win:result.winFrequency,push:result.pushFrequency||0}:null;
  }
  const validPrices=()=>!draft.some(c=>String(quote(c).odds).trim()&&!pricing.quote(quote(c).odds))&&(!String(combinedOdds).trim()||!!pricing.quote(combinedOdds));
  function resultHTML(exact){
   if(draft.length===1)return 'Single qualified play · '+count+' legs requested. Save the pick to Quick Slip.';
   if(draft.length!==count)return 'Partial draft · '+draft.length+' of '+count+' legs. Save the qualified research legs to Quick Slip.';
   const allEntered=checkedLegs()!==null;
   if(allEntered&&!complete(exact))return esc(exact?.reason||'The exact book lines cannot be evaluated with current evidence. Regenerate the draft.');
   const rates=allEntered?exact:selection;
   if(!complete(rates))return 'Current shared-outcome evaluation is unavailable. Generate a fresh draft.';
   const quotedDecimals=draft.map(c=>pricing.quote(quote(c).odds)?.decimal);
   const selectionMatches=Array.isArray(selection?.legs)&&selection.legs.length===draft.length&&draft.every((c,i)=>selection.legs[i]?.key===c.key);
   const modelProfit=quotedDecimals.every(Number.isFinite)?rates.jointFrequency*quotedDecimals.reduce((a,b)=>a*b,1)-1:
    (selectionMatches&&selection?.objective?.actualPrices===true&&Number.isFinite(selection.objective.expectedProfit)?selection.objective.expectedProfit:null);
   const signed=v=>(v>=0?'+':'')+(100*v).toFixed(1)+'%';
   let html='<strong>'+(allEntered?'Exact book lines':'Unverified research targets')+' · all legs win: '+percent(rates.jointFrequency)+' simulated</strong>'+
    '<p><strong>Model numbers (not calibrated): expected profit '+(modelProfit===null?'unavailable without actual prices for every leg':signed(modelProfit))+' on a 1-unit stake; joint win chance '+percent(rates.jointFrequency)+'.</strong> These are the model\'s estimates, not calibrated win probabilities or a verified betting edge.</p>'+
    '<p class="muted">Ticket note: expected profit counts only tickets where every leg wins. Pushes and void legs are not credited.</p>'+
    '<p class="muted">'+(rates.independentGames?'Separate games are assumed independent. Any same-game outcomes are counted together.':'The legs are counted together in the same simulated games; individual hit rates are not multiplied.')+' Uncalibrated model frequency, not a verified win probability.</p>';
   if(allEntered&&Number(rates.pushFrequency)>0)html+='<p class="muted">No losing leg with at least one push: '+percent(rates.pushFrequency)+'. The book’s reduced-ticket and void rules determine settlement.</p>';
   if(!allEntered)return html+'<p>Enter each exact OVER or UNDER line your book offers before reviewing its full-ticket payout. Default alternate lines are unverified book offerings.</p>';
   html+='<p class="muted">These exact lines are evaluated for the selected players. Editing a line does not rerank the board.</p>';
   if(mainOnly){
    const amount=validStake(stake)??10;
    const legs=draft.map(c=>{const q=quote(c),line=numberLine(q.line),p=pricing.quote(q.odds),exact=line!==null?parlay.evaluateLeg({...c,line},{now:now()}):null;return exact?.available?priceMath(exact.winFrequency,exact.pushFrequency||0,p):null;});
    if(legs.every(Boolean)){
     const totalDecimal=legs.reduce((d,m)=>d*m.price.decimal,1),totalAmerican=value.decimalToAmerican(totalDecimal);
     const payout=amount*totalDecimal;
     const fair=Number.isFinite(rates.jointFrequency)?value.fairPrice({probability:rates.jointFrequency,pushProbability:rates.pushFrequency||0}):null;
     const fairPayout=fair?.fairDecimal?amount*fair.fairDecimal:null;
     html+='<p><strong>Total odds '+esc(americanText(totalAmerican))+' ('+totalDecimal.toFixed(2)+'x). $'+amount.toFixed(2)+' stake pays $'+payout.toFixed(2)+'. Fair price for the model\'s '+percent(rates.jointFrequency)+' chance would pay '+(fairPayout===null?'unavailable':'$'+fairPayout.toFixed(2))+'.</strong>'+(fairPayout===null?'':' '+payoutGapText(payout,fairPayout))+'</p><p class="muted">Total odds multiply the confirmed Hard Rock main-line prices. The book\'s combined price may differ.</p>';
    }
   }
   const raw=String(combinedOdds).trim(),price=raw?pricing.quote(raw):null;
   if(raw&&!price)return html+'<p>Enter valid combined American odds, such as +500.</p>';
   if(!price)return html+'<p>Enter the book’s actual combined price to review the payout. Individual odds are not multiplied.</p>';
   const amount=Number(stake);
   if(!String(stake).trim()||!Number.isFinite(amount)||amount<=0||amount>100000)return html+'<p>Enter a stake greater than $0 and no more than $100,000.</p>';
   html+='<p><strong>Book’s combined price: '+esc(price.american>0?'+'+price.american:price.american)+'</strong><br>$'+amount.toFixed(2)+' stake returns $'+(amount*price.decimal).toFixed(2)+' on a full win ($'+(amount*(price.decimal-1)).toFixed(2)+' profit).</p>';
   if(!Number(rates.pushFrequency))html+='<p class="muted">The quoted price requires '+percent(price.implied)+' wins when there are no pushes. This price requirement does not establish a betting edge.</p>';
   return html;
  }
  function legReviewHTML(c){
   if(mainOnly){
    const q=quote(c),line=numberLine(q.line),price=pricing.quote(q.odds),exact=line!==null?parlay.evaluateLeg({...c,line},{now:now()}):null;
    const math=exact?.available?priceMath(exact.winFrequency,exact.pushFrequency||0,price):null;
    if(!math)return 'Hard Rock main-line price unavailable.';
    const amount=validStake(stake)??10;
    return 'Hard Rock main line '+esc(String(c.side||'over').toUpperCase())+' '+esc(q.line)+' at '+esc(americanText(price.american))+': model '+percent(math.win)+' chance; price needs '+percent(math.need)+'. '+gapText(math.gap)+(Number.isFinite(c.marketStressEv)?' Market-stressed individual EV '+(100*c.marketStressEv).toFixed(1)+'% (research only).':'')+' $'+amount.toFixed(2)+' pays $'+(amount*price.decimal).toFixed(2)+'; fair price would pay $'+(amount*math.fair.fairDecimal).toFixed(2)+'.';
   }
   const q=quote(c),entered=String(q.line).trim()!=='';
   if(!entered)return 'Book offering unverified. Enter the actual strict '+String(c.side||'over').toUpperCase()+' line (10+ corresponds to OVER 9.5).';
   if(numberLine(q.line)===null)return 'Enter a valid whole or half-point '+String(c.side||'over').toUpperCase()+' line of at least 0.5.';
   if(String(q.odds).trim()&&!pricing.quote(q.odds))return 'Enter valid American odds, such as -110 or +150, or leave the price blank.';
   const rate=legRate(c);
   return rate?'Book '+esc(String(c.side||'over').toUpperCase())+' '+esc(q.line)+': '+percent(rate.win)+' simulated wins'+(rate.push?' · '+percent(rate.push)+' pushes':'')+'. Uncalibrated.':'This line has no supported current outcome sample.';
  }
  function researchLines(c){
   return [-2,-1,0,1,2].map(offset=>Number(c.baseLine)+offset)
    .filter(line=>numberLine(line)!==null);
  }
  function render(){
   if(destroyed)return;
   const fixtures=games(),exact=evaluation();
   if(!fixtures.some(g=>g.id===game))game=fixtures[0]?.id||'';
   host.innerHTML='<p class="muted">Build an OVER/UNDER research ticket from supported 80/100+ NBA matchups. Individual simulated hit frequency must be 50–60%. When actual prices are available, exact search maximizes model expected profit with joint all-win chance as the tie-break. Model numbers are not calibrated yet.</p>'+
    '<div class="grid"><label>Legs<select data-nba-parlay-count aria-label="NBA parlay leg count">'+[2,3,4,5,6,7,8,9,10].map(n=>'<option value="'+n+'"'+(n===count?' selected':'')+'>'+n+' legs</option>').join('')+'</select></label>'+
    '<label>Ticket type<select data-nba-parlay-mode aria-label="NBA parlay ticket type"><option value="cross_game"'+(mode==='cross_game'?' selected':'')+'>Different games</option><option value="sgp"'+(mode==='sgp'?' selected':'')+'>Same game</option></select></label></div>'+
    (mode==='sgp'?'<label>Matchup<select data-nba-parlay-game aria-label="NBA parlay matchup">'+(fixtures.length?fixtures.map(g=>'<option value="'+esc(g.id)+'"'+(g.id===game?' selected':'')+'>'+esc(g.label)+'</option>').join(''):'<option value="">Load current matchups with Generate</option>')+'</select></label>':'')+
    '<button type="button" class="primary" data-nba-parlay-generate'+(pending?' disabled':'')+'>Generate '+count+' research legs</button>'+
    (options.enablePriceScreen===true&&options.prepareLiveOdds?'<div data-live-odds-controls'+(canUseLiveOdds()?'':' hidden')+'><button type="button" data-nba-parlay-price-screen'+(pending?' disabled':'')+'>Generate price-screened research draft</button><p class="muted">Requires fresh exact Hard Rock prices and positive uncalibrated individual EV. Combined ticket value requires the actual book price.</p></div>':'')+
    '<p class="muted" data-nba-parlay-status role="status">'+esc(message||'Distinct players, supported minutes and no filler legs.')+'</p>'+
    (draft.length>0?'<button type="button" class="primary" data-nba-parlay-add-research'+(pending?' disabled':'')+'>＋ '+(draft.length===1?'Add 1 pick':'Add all '+draft.length+' picks')+' to Quick Slip</button>':'')+'<div data-nba-parlay-legs>'+draft.map((c,index)=>{
     const evidence=(c.matchupEvidence||[]).find(e=>e.defenseRank),dr=evidence?.defenseRank;
     const rankText=dr?'Defensive rank #'+dr.rank+'/'+dr.total+(dr.tied>1?' (tied)':'')+' vs '+evidence.position+' · full season ('+dr.games+' games; 1 = fewest allowed'+(dr.total!==30?'; not league-wide':'')+')':'Defensive rank unavailable';
     const q=quote(c),role=c.roleEvidence||{},range=Number.isFinite(role.minutesLow)&&Number.isFinite(role.minutesHigh)?role.minutesLow.toFixed(1)+'–'+role.minutesHigh.toFixed(1):'unavailable';
     return '<section class="nfl-parlay-leg nba-parlay-leg" data-nba-parlay-key="'+esc(c.key)+'"><div class="row"><strong>Leg '+(index+1)+' · '+esc(name(c))+'</strong><span class="pill">'+score(c)+'/100</span></div>'+
      '<p class="muted">'+esc(gameLabel(c))+' · '+esc(label(c))+' · supported minutes '+esc(range)+'.</p><p class="muted opponent-defense-rank"><strong>'+esc(rankText)+'</strong></p>'+
      '<p>'+(mainOnly?'Hard Rock main line: ':'Parlay alternate: ')+'<strong>'+esc(String(c.side||'over').toUpperCase())+' '+esc(c.line)+' '+esc(label(c))+'</strong><br><span class="muted">'+(mainOnly?'Confirmed book main line. ':'Book availability unverified. ')+esc(c.parlayReason||'Supported matchup quality, stable minutes and distinct player exposure.')+'</span></p>'+
      (mainOnly?'':'<label>Parlay alternate<select data-nba-parlay-alt="'+esc(c.key)+'" aria-label="Parlay alternate for '+esc(name(c))+'">'+researchLines(c).map(line=>'<option value="'+line+'"'+(line===c.line?' selected':'')+'>'+esc(c.side.toUpperCase())+' '+line+'</option>').join('')+'</select></label>')+
      '<div class="sim-grid"><div class="sim-field"><label>Actual book '+esc(String(c.side||'over').toUpperCase())+' line<input type="number" min="0.5" max="400" step="0.5" inputmode="decimal" data-nba-parlay-line="'+esc(c.key)+'" '+(mainOnly?'readonly ':'')+'value="'+esc(q.line)+'" aria-label="NBA parlay book '+esc(String(c.side||'over').toUpperCase())+' line for '+esc(name(c))+'" placeholder="Enter the book’s line"></label></div>'+
      '<div class="sim-field"><label>American odds · optional<input type="text" data-nba-parlay-odds="'+esc(c.key)+'" '+(mainOnly?'readonly ':'')+'value="'+esc(q.odds)+'" aria-label="NBA parlay odds for '+esc(name(c))+'" placeholder="-110 or +150"></label></div></div>'+
      (options.getLiveQuote?'<p class="muted" data-nba-parlay-live-price="'+esc(c.key)+'">'+esc(priceText(c))+'</p>':'')+
      '<p class="muted" data-nba-parlay-review="'+esc(c.key)+'">'+legReviewHTML(c)+'</p></section>';
    }).join('')+'</div>'+
    (draft.length===count?'<div class="sim-grid"><div class="sim-field"><label>Book’s combined American odds<input type="text" data-nba-parlay-combined value="'+esc(combinedOdds)+'" aria-label="Combined NBA parlay odds" placeholder="Actual full-ticket price"></label></div>'+
     '<div class="sim-field"><label>Stake ($)<input type="number" min="0.01" max="100000" step="0.01" data-nba-parlay-stake value="'+esc(stake)+'" aria-label="NBA parlay stake"></label></div></div>':'')+
    (draft.length?'<div data-nba-parlay-result aria-live="polite">'+resultHTML(exact)+'</div>':'')+
    (draft.length===count?'<button type="button" data-nba-parlay-add'+(pending||!complete(exact)||!validPrices()?' disabled':'')+'>Add exact book legs to Quick Slip</button>':'')+
    (selection?.exclusions?.length?'<details><summary>Why props were left out</summary><ul>'+selection.exclusions.map(row=>'<li>'+esc(row.name)+' · '+esc(label(row))+(row.score===null?'':' · '+row.score+'/100')+' — '+esc(row.reason)+'</li>').join('')+'</ul></details>':'')+
    (draft.length?'<details><summary>Simulation assumptions and research limits</summary>'+(draft.some(c=>c.availabilitySensitivity)?'<p class="muted">Questionable teammate outcomes are sensitivity scenarios, not estimates of participation probability.</p>':'')+(Array.isArray(selection?.limits)?selection.limits.filter(text=>typeof text==='string').map(text=>'<p class="muted">'+esc(text)+'</p>').join(''):'')+'</details>':'')+
    '<p class="muted">This is a research draft, not a placed bet. Verify injuries, exact book lines and parlay rules. Adding a price does not change matchup scores or simulated outcomes.</p>';
  }
  function update(){
   if(destroyed)return;
   const exact=evaluation();
   for(const node of host.querySelectorAll?.('[data-nba-parlay-review]')||[]){const c=draft.find(row=>row.key===node.dataset.nbaParlayReview);if(c)node.innerHTML=legReviewHTML(c)}
   const target=host.querySelector?.('[data-nba-parlay-result]');if(target)target.innerHTML=resultHTML(exact);
   const status=host.querySelector?.('[data-nba-parlay-status]');if(status)status.textContent=message;
   const addResearch=host.querySelector?.('[data-nba-parlay-add-research]');if(addResearch)addResearch.disabled=pending;
   const add=host.querySelector?.('[data-nba-parlay-add]');if(add)add.disabled=pending||!complete(exact)||!validPrices();
  }
  async function load(fresh=false){
   const value=await options.getCandidates({fresh});
   const payload=Array.isArray(value)?{candidates:value}:value&&typeof value==='object'?value:{};
   return {...payload,candidates:payload.ready===false?[]:Array.isArray(payload.candidates)?payload.candidates:[]};
  }
  function applyPool(payload){
   const next=poolSignature(payload),changed=next!==signature;
   if(changed&&draft.length)clearDraft('The NBA board or source evidence changed. Generate a fresh draft and recheck the book’s lines.');
   pool=payload.candidates;signature=next;
   return changed;
  }
  async function refresh(){
   if(destroyed)return false;
   const id=++operation;pending=true;update();
   try{
    const payload=await load();if(destroyed||id!==operation)return false;
    const changed=applyPool(payload);
    if(draft.length&&!complete(parlay.evaluateResearch(draft,{now:now()})))clearDraft('Current NBA eligibility or kickoff changed. Generate a fresh draft.');
    pending=false;if(changed||!draft.length){if(!pool.length&&!draft.length)message=payload.reason||'No supported NBA matchups are currently available.';render()}else update();
    return true;
   }catch(_){if(destroyed||id!==operation)return false;pending=false;clearDraft('Current NBA research could not be refreshed. Try again when source data is available.');render();return false}
  }
  async function generate(priceScreen=false){
   priceScreen=priceScreen===true;
   if(destroyed||priceScreen&&options.enablePriceScreen!==true)return [];
   if((priceScreen||mainOnly)&&!canUseLiveOdds()){clearDraft(mainOnly?'Sign in to generate a draft from current Hard Rock main lines.':'Sign in to generate a price-screened draft.');render();return [];}
   const id=++operation;pending=true;clearDraft();message='Checking current NBA matchups and shared game outcomes…';render();
   try{
    const payload=await load();if(destroyed||id!==operation)return [];
    applyPool(payload);if(payload.ready===false){pending=false;selection=null;message=payload.reason||'Fresh game, injury and roster sources are required before generating an NBA draft.';render();return []}
    const fixtures=games();if(!fixtures.some(g=>g.id===game))game=fixtures[0]?.id||'';
    const settings={count,mode,gameId:mode==='sgp'?game:undefined,now:now(),mainOnly,priceAware:priceScreen};
    let searchPool=pool;
    if(priceScreen||mainOnly){
     if(!options.prepareLiveOdds||!options.getLiveQuote){pending=false;clearDraft('Private odds are unavailable.');render();return []}
     await options.prepareLiveOdds(pool);
     if(destroyed||id!==operation)return [];
     const counts={matched:0,line:0,juice:0,value:0};
     searchPool=pool.filter(c=>mode!=='sgp'||gameId(c)===game).map(c=>mainOnly?mainCandidate(c,counts,priceScreen):pricedCandidate(c,counts)).filter(Boolean);
     if(mainOnly)searchPool.sort((a,b)=>(b.valueGap??-Infinity)-(a.valueGap??-Infinity)||score(b)-score(a)||String(a.key).localeCompare(String(b.key)));
     if(new Set(searchPool.map(playerId)).size<2){
      pending=false;
      const legacy='No price-screened ticket. '+counts.matched+' fresh exact quotes matched. '+counts.line+' failed the line or simulation rules, '+counts.juice+' exceeded the price cap, and '+counts.value+' lacked positive model-estimated value. Two different players must qualify.';
      clearDraft(mainOnly?'No value legs. '+counts.matched+' fresh Hard Rock main-line quotes matched. '+counts.line+' failed the line or simulation rules, '+counts.juice+' exceeded the price cap, and '+counts.value+' lacked positive model value. At least two different players must have a model chance above the price chance.'+(options.marketStressSport?' The independent edge must also survive the locked no-vig market stress test; missing opposite main quotes are held.':''):legacy);
      render();return [];
     }
    }
    const run=config=>options.search?options.search(searchPool,config):parlay.generate(searchPool,config);
    let result=await run(settings);
    let algorithm=priceScreen?'price-screened-research':'exact-expected-profit';
    if(destroyed||id!==operation)return [];
    // A cached worker must never be able to render duplicate players.
    if(!draftEligible(result?.legs)){result=parlay.generate(searchPool,settings);algorithm=priceScreen?'price-screened-research':'exact-expected-profit';}
    if(!draftEligible(result?.legs)){pending=false;clearDraft('Draft violated player uniqueness or the 50–60% hit-frequency range. Reload the NBA page and generate again.');render();return [];}
    if(mainOnly&&result?.legs?.some(c=>!sameMain(c))){pending=false;clearDraft('Hard Rock main lines changed. Generate again.');render();return [];}
    if(priceScreen&&(!result?.legs?.length||!result.legs.every(positivePrice))){pending=false;clearDraft('No complete price-screened ticket remains at fresh exact lines. No unpriced fallback.');render();return []}
    selection={...result,algorithm};
    draft=Array.isArray(selection?.legs)?selection.legs.map(c=>({...c,baseLine:c.line})):[];pending=false;edits++;
    if(mainOnly)for(const c of draft)quotes.set(c.key,{line:String(c.line),odds:String(c.mainOdds)});
    message=draft.length!==count||!complete(selection)?selection?.reason||payload.reason||'A complete supported NBA ticket is unavailable. No filler legs were added.':(priceScreen?'Price-screened research: positive estimated individual EV, not verified parlay value. ':'Exact expected-profit model (uncalibrated). ')+(mainOnly?'Draft ready at confirmed Hard Rock main lines.':'Draft ready. Enter the exact lines your book actually offers.');render();if(!mainOnly&&!priceScreen&&options.prepareLiveOdds&&draft.length)Promise.resolve(options.prepareLiveOdds(draft)).then(refreshPrices).catch(()=>{});return draft;
   }catch(_){if(destroyed||id!==operation)return [];pending=false;clearDraft('Current NBA research could not be loaded. No ticket was generated.');render();return []}
  }
  function setQuote(key,values){
   if(destroyed||mainOnly||!draft.some(c=>c.key===key))return false;
   const old=quotes.get(key)||{line:'',odds:''},next={...old};
   for(const field of ['line','odds'])if(Object.hasOwn(values||{},field))next[field]=typeof values[field]==='string'||typeof values[field]==='number'?String(values[field]):'';
   quotes.set(key,next);
   for(const input of host.querySelectorAll?.('[data-nba-parlay-line],[data-nba-parlay-odds]')||[]){const value=input.dataset.nbaParlayLine===key?next.line:input.dataset.nbaParlayOdds===key?next.odds:null;if(value!==null&&input.value!==value)input.value=value}
   if(old.line!==next.line||old.odds!==next.odds){edits++;combinedOdds='';const input=host.querySelector?.('[data-nba-parlay-combined]');if(input)input.value=''}
   message='';update();return true;
  }
  function setCombined(value){if(destroyed)return false;combinedOdds=typeof value==='string'||typeof value==='number'?String(value):'';const node=host.querySelector?.('[data-nba-parlay-combined]');if(node&&node.value!==combinedOdds)node.value=combinedOdds;edits++;update();return true}
  function setStake(value){if(destroyed)return false;stake=typeof value==='string'||typeof value==='number'?String(value):'';const node=host.querySelector?.('[data-nba-parlay-stake]');if(node&&node.value!==stake)node.value=stake;update();return true}
  function configure(change){if(destroyed)return false;operation++;pending=false;clearDraft();change();message='Generate a draft using the updated ticket settings.';render();return true}
  function setCount(value){const n=Number(value);return [2,3,4,5,6,7,8,9,10].includes(n)?configure(()=>{count=n}):false}
  function setMode(value){return ['cross_game','sgp'].includes(value)?configure(()=>{mode=value}):false}
  function setGame(value){return configure(()=>{game=String(value||'')})}
  async function add(){
   if(destroyed||pending)return false;
   if(draft.length!==count||!checkedLegs()||!complete(evaluation())){message='Enter every actual book line for a complete current draft before saving.';update();return false}
   if(draft.some(c=>String(quote(c).odds).trim()&&!pricing.quote(quote(c).odds))||String(combinedOdds).trim()&&!pricing.quote(combinedOdds)){message='Check the entered American odds before saving.';update();return false}
   const id=++operation,edit=edits,previousSignature=signature;pending=true;update();
   try{
    const payload=await load(true);if(destroyed||id!==operation)return false;
    if(poolSignature(payload)!==previousSignature){applyPool(payload);pending=false;message='The NBA board or source evidence changed. Generate a fresh draft and recheck book lines.';render();return false}
    if(edit!==edits){pending=false;message='The ticket changed during the source check. Review the updated lines and save again.';update();return false}
    const result=evaluation();if(!complete(result)||draft.length!==count){pending=false;message=result?.reason||'The current ticket is no longer supported. Generate a fresh draft.';update();return false}
    const combined=pricing.quote(combinedOdds),bookLegs=checkedLegs();
    const saved=bookLegs.map(c=>{
     const q=quote(c),price=pricing.quote(q.odds),rated=result.legs?.find(row=>row.key===c.key),rate=Number.isFinite(rated?.probability)?rated.probability:legRate(c)?.win;
     return {sport:'NBA',game:gameLabel(c),gameId:gameId(c),player:name(c),playerId:playerId(c),team:c.team,opponent:c.opponent,
      position:c.position||null,market:label(c),marketKey:c.market,side:c.side,line:c.line,recommendationLine:c.line,recommendation:c.side.toUpperCase()+' '+c.line+' '+label(c),
      researchMethod:'nba-parlay-research',researchScore:score(c),propScore:null,scenarioRate:Number.isFinite(rate)?rate:null,
      parlayJointFrequency:result.jointFrequency,parlaySize:count,parlayType:mode,lineOfferingConfirmed:true,
      sourceInputs:{...c.inputTimes},roleEvidence:{projectedMinutes:c.roleEvidence?.projectedMinutes,minutesLow:c.roleEvidence?.minutesLow,minutesHigh:c.roleEvidence?.minutesHigh,historyGames:c.roleEvidence?.historyGames},
      linePolicy:c.linePolicy?.policy||c.linePolicy||c.selectedLineEvidence?.policy||null,
      ...(price?{americanOdds:price.american,...(c.side==='under'?{underOdds:price.american}:{overOdds:price.american})}:{}),...(combined?{parlayCombinedOdds:combined.american}:{}),
      notes:'Exact user-entered '+c.side.toUpperCase()+' line. Supported NBA matchup and role research; simulated frequencies are uncalibrated. Expected profit counts only all-leg wins; pushes and void legs are not credited. '+(result.independentGames?'Separate games are assumed independent. ':'Same-game legs use shared simulated outcomes. ')+'Book acceptance, injuries and settlement rules require confirmation.'};
    });
    for(const pick of saved)options.quickSlip.add(pick);
    pending=false;message='Added '+saved.length+' exact NBA book legs to Quick Slip. Existing selections were retained.';update();return true;
   }catch(_){if(destroyed||id!==operation)return false;pending=false;clearDraft('Current NBA evidence could not be verified. Refresh and generate a new draft before saving.');render();return false}
  }
  function setResearchLine(key,value){
   if(destroyed||pending||mainOnly)return false;
   const current=draft.find(c=>c.key===key),line=numberLine(value);
   if(!current||!researchLines(current).includes(line))return false;
   const next=draft.map(c=>c.key===key?{...c,line}:c);
   const result=parlay.evaluateResearch(next,{now:now()});
   if(!complete(result)||!draftEligible(next)){message='Alternate line must remain in the 50–60% simulated hit-frequency range.';render();return false;}
   draft=next;selection={...result,exclusions:selection?.exclusions};quotes.delete(key);combinedOdds='';edits++;
   message='Research line updated. Verify the book offering before placing a bet.';
   render();return true;
  }
  function change(event){const d=event.target.dataset;if(d.nbaParlayAlt)setResearchLine(d.nbaParlayAlt,event.target.value);if(Object.hasOwn(d,'nbaParlayCount'))setCount(event.target.value);if(Object.hasOwn(d,'nbaParlayMode'))setMode(event.target.value);if(Object.hasOwn(d,'nbaParlayGame'))setGame(event.target.value)}
  function input(event){const d=event.target.dataset;if(d.nbaParlayLine)setQuote(d.nbaParlayLine,{line:event.target.value});if(d.nbaParlayOdds)setQuote(d.nbaParlayOdds,{odds:event.target.value});if(Object.hasOwn(d,'nbaParlayCombined'))setCombined(event.target.value);if(Object.hasOwn(d,'nbaParlayStake'))setStake(event.target.value)}
  async function addResearch(){
   if(destroyed||pending||!draft.length||mainOnly&&draft.some(c=>!sameMain(c)))return false;
   const id=++operation,previous=signature,edit=edits;pending=true;update();
   let payload;
   try{payload=await load(true)}catch{payload={candidates:[]};}
   if(destroyed||id!==operation)return false;
   pending=false;
   if(poolSignature(payload)!==previous){
    applyPool(payload);message=payload.reason||'Sources changed. Generate a fresh research ticket before saving.';render();return false;
   }
   if(mainOnly&&draft.some(c=>!sameMain(c))){clearDraft('Hard Rock main lines changed. Generate again.');render();return false;}
   if(edit!==edits){message='The ticket changed during the source check. Review it before saving.';update();return false;}
   const current=parlay.evaluateResearch(draft,{now:now()});
   if(!complete(current)||!draftEligible(draft)){message='Research expired or unsupported. Generate a fresh draft.';update();return false}
   for(const c of draft){
    const rate=current.legFrequencies?.find(r=>r.key===c.key)?.winFrequency;
    options.quickSlip.add({sport:'NBA',game:gameLabel(c),gameId:gameId(c),player:name(c),playerId:playerId(c),team:c.team,opponent:c.opponent,position:c.position||null,market:label(c),marketKey:c.market,side:c.side,line:c.line,recommendationLine:c.line,recommendation:String(c.side).toUpperCase()+' '+c.line+' '+label(c),researchScore:score(c),scenarioRate:Number.isFinite(rate)?rate:null,researchMethod:'nba-parlay-research',lineOfferingConfirmed:mainOnly,notes:(mainOnly?'Confirmed Hard Rock main line at generation; verify current availability.':'Unpriced research target; verify current book offering.')+' Expected profit counts only all-leg wins; pushes and void legs are not credited.'});
   }
   message='Research picks added to Quick Slip. Verify actual book lines and prices.';update();return true;
  }
  function click(event){const button=event.target.closest?.('button');if(!button)return;if(Object.hasOwn(button.dataset,'nbaParlayGenerate'))generate();if(Object.hasOwn(button.dataset,'nbaParlayPriceScreen'))generate(true);if(Object.hasOwn(button.dataset,'nbaParlayAdd'))add();if(Object.hasOwn(button.dataset,'nbaParlayAddResearch'))addResearch()}
  host.addEventListener('click',click);host.addEventListener('change',change);host.addEventListener('input',input);render();
  return {generate,refresh,refreshPrices,add,addResearch,setResearchLine,setQuote,setCombined,setStake,setCount,setMode,setGame,
   getDraft:()=>JSON.parse(JSON.stringify(draft)),getState:()=>({count,mode,game,pending,signature}),
   destroy(){destroyed=true;operation++;host.removeEventListener('click',click);host.removeEventListener('change',change);host.removeEventListener('input',input)}};
 }
 return {create};
});
