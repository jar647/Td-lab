/* Shared, optional book-line comparison for every current NBA OVER and UNDER research card.
   Uses only existing model draws; prices never change the recommendation score. */
(function(root,factory){
 const node=typeof module==='object'&&module.exports;
 const api=factory(node?require('./market_odds.js'):root.CookItUpPricing,node?require('./nba_prop_lines.js'):root.CookNBAPropLines);
 if(node)module.exports=api;
 root.PropShopNBABookCompare=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(pricing,policy){
 'use strict';
 const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const validLine=raw=>typeof raw==='string'&&raw.trim()!==''&&Number.isFinite(Number(raw))&&Number(raw)>=.5&&Number(raw)<=400&&Number.isInteger(Number(raw)*2);
 const pct=n=>(n*100).toFixed(1)+'%';
 // A sportsbook card needs marginal settlement counts, not the ordered
 // joint outcome arrays used by the parlay engine. Keep exact frequencies
 // without retaining 100k draws for every previously rendered card.
 function summarizeSamples(samples){
  if(!Array.isArray(samples)||samples.length<100)return null;
  const counts=new Map();
  for(const x of samples){if(typeof x!=='number'||!Number.isFinite(x)||x<0)return null;counts.set(x,(counts.get(x)||0)+1);}
  return {count:samples.length,entries:[...counts.entries()]};
 }
 function settleSummary(summary,line,direction){
  if(!summary||!Number.isSafeInteger(summary.count)||summary.count<100||!Array.isArray(summary.entries))return null;
  let wins=0,pushes=0,count=0;const seen=new Set();
  for(const entry of summary.entries){
   if(!Array.isArray(entry)||entry.length!==2)return null;
   const [value,n]=entry;
   if(!Number.isFinite(value)||value<0||!Number.isSafeInteger(n)||n<=0||seen.has(value))return null;
   seen.add(value);count+=n;if(direction==='UNDER'?value<line:value>line)wins+=n;else if(value===line)pushes+=n;
  }
  if(count!==summary.count)return null;
  return {wins,pushes,count};
 }
 // Research only: never substitute the primary line's price for an alternate.
 // First retain the independent suggestion when it is already a nearby,
 // easier line meeting the 75% planning target. Only a new alternative
 // requires an additional five-point improvement in simulated clears.
 // Bound the reduction to 20% or five stat units, whichever is smaller.
 function anchoredAlternate({line='',recommendedLine=null,market,score,side='over',matchupRating,selectedLineEvidence,eligible=true,reviewRequired=false,samples=[],outcomeSummary=null}={}){
  const hold=(status,text)=>({status,text,line:null,frequency:null,improvement:null,offered:false,calibrated:false});
  if(!validLine(String(line??'')))return hold('awaiting','Enter Hard Rock’s exact line to find a closer safer alternative.');
  if(!policy?.recommendationSupported({market,side,score,matchupRating,selectedLineEvidence})||!policy.qualifiesScore(score,market,side)||eligible!==true||reviewRequired)return hold('ineligible','No safer suggestion: the original prop must be independently supported and rated at least 80/100.');
  const direction=side.toUpperCase(),under=side==='under';
  const offered=Number(line),summary=outcomeSummary??summarizeSamples(samples),base=settleSummary(summary,offered,direction);
  if(!base||base.count<1000)return hold('unavailable','At least 1,000 complete simulated outcomes are required for a book-anchored alternative.');
  const baseFrequency=base.wins/base.count,minimum=Math.max(.5,policy.minimum(market)-.5,offered-Math.min(5,offered*.2)),maximum=Math.min(400,offered+Math.min(5,offered*.2));
  // The original suggestion wins when it is already a reasonable safer
  // line. Do not search lower just to manufacture a larger improvement.
  const originalValid=typeof recommendedLine==='number'&&validLine(String(recommendedLine))&&(under?recommendedLine>offered&&recommendedLine<=maximum+1e-9:recommendedLine<offered&&recommendedLine>=minimum-1e-9);
  if(originalValid){
   const result=settleSummary(summary,recommendedLine,direction),frequency=result.wins/result.count,improvement=frequency-baseFrequency;
   if(frequency>=.75)return {status:'keep_original',line:recommendedLine,frequency,baseFrequency,improvement,offered:false,calibrated:false,text:'Keep the original suggested '+direction+' '+recommendedLine+' · '+pct(frequency)+' simulated clears vs '+pct(baseFrequency)+' at Hard Rock '+direction+' '+offered+'. Already meets the 75% planning target; no need to '+(under?'raise':'lower')+' it further. Check that Hard Rock offers this exact alternative and enter its own price before considering value.'};
  }
  if(baseFrequency>=.75)return {...hold('already_meets','The entered line already meets the 75% simulated planning target. An easier line is not necessary for that target.'),baseFrequency};
  // Whole-number book lines are allowed; hypothetical alternatives are
  // half-point thresholds, avoiding pushes. Only move strictly below the book.
  for(let candidate=under?Math.floor(offered-.5)+1.5:Math.ceil(offered-.5)-.5;under?candidate<=maximum+1e-9:candidate>=minimum-1e-9;candidate+=under?1:-1){
   const result=settleSummary(summary,candidate,direction),frequency=result.wins/result.count,improvement=frequency-baseFrequency;
   if(frequency>=.75&&improvement>=.05-1e-12)return {status:'alternative',line:candidate,frequency,baseFrequency,improvement,offered:false,calibrated:false,text:'Closest supported safer research line: '+direction+' '+candidate+' · '+pct(frequency)+' simulated clears vs '+pct(baseFrequency)+' at '+direction+' '+offered+' (+'+(improvement*100).toFixed(1)+' percentage points). Check that Hard Rock offers this exact alternative and enter its own price before considering value.'};
  }
  return {...hold('no_close_alternative','PASS · No nearby alternative meets the 75% simulated target and +5 percentage-point improvement within the maximum line movement (20% or 5 stat units, whichever is smaller). No artificially easy line suggested.'),baseFrequency};
 }
 function compare({line='',odds='',oppositeOdds='',samples=[],outcomeSummary=null,projection=null,recommendedLine=null,side='over'}={}){
  const offered=String(line??'').trim(),entered=String(odds??'').trim(),direction=side==='under'?'UNDER':'OVER';
  const oppositeEntered=String(oppositeOdds??'').trim(),opposite=pricing?.quote?.(oppositeEntered);
  if(!offered&&!entered&&!oppositeEntered)return {status:'awaiting',text:'Enter the sportsbook\'s '+direction+' line and American odds to compare the price. Both are optional for researching a play.'};
  if(!validLine(offered))return {status:'invalid',text:'Enter the exact sportsbook '+direction+' line in 0.5 increments (at least 0.5).'};
  const number=Number(offered),quote=pricing?.quote?.(entered);
  if(entered&&!quote)return {status:'invalid',text:'American odds must be -100 or lower, or +100 or higher, for example -110 or +150.'};
  if(oppositeEntered&&!opposite)return {status:'invalid',text:'Opposite-side American odds must be valid, or leave that field empty.'};
  const knownProjection=typeof projection==='number'&&Number.isFinite(projection)&&projection>=0;
  const settlement=settleSummary(outcomeSummary??summarizeSamples(samples),number,direction);
  const parts=['Book '+direction+' '+number+'.'];
  if(knownProjection){const gap=projection-number;parts.push('Model projection '+projection.toFixed(1)+' ('+(gap>=0?'+':'')+gap.toFixed(1)+' versus the book line).');if(Math.abs(gap)>Math.min(5,number*.2))parts.push('Large model-to-book discrepancy · review projected minutes, opportunities and availability before relying on this research. Do not lower the book line just to mask the discrepancy.');}
  let win=null,push=null,loss=null;
  if(settlement){
   const {wins,pushes,count}=settlement;
   win=wins/count;push=pushes/count;loss=1-win-push;
   parts.push(pct(win)+' simulated '+direction+' clears, '+pct(push)+' pushes, '+pct(loss)+' losses ('+count+' model draws).');
  }else parts.push('A supported simulated outcome distribution is unavailable for this card. Projection-to-line comparison only.');
  if(quote){
   parts.push('Book '+(quote.american>0?'+':'')+quote.american+' requires '+pct(quote.implied)+' wins at zero pushes.');
   if(win!==null&&1-push>0)parts.push('Simulated wins among non-push outcomes: '+pct(win/(1-push))+'.');
  }else parts.push('Enter actual American odds to see the book break-even price.');
  let noVig=null,overround=null,modelFairGap=null,expectedReturn=null;
  if(quote&&opposite){
   const sum=quote.implied+opposite.implied;
   noVig=quote.implied/sum;overround=sum-1;
   parts.push('Paired no-vig '+direction+' probability '+pct(noVig)+'; total book overround '+pct(overround)+'.');
   if(win!==null&&1-push>0){modelFairGap=win/(1-push)-noVig;expectedReturn=win*(quote.decimal-1)-loss;parts.push('Experimental model-to-fair gap '+(modelFairGap*100).toFixed(1)+' percentage points; simulated net return per unit '+pct(expectedReturn)+'. Not a validated edge.');}
  }else if(quote)parts.push('Opposite-side price is optional; no-vig probability requires both prices for the same book and exact line.');
  // The existing price policy compares against the actual offered break-even,
  // not the no-vig fair probability. A fair-market gap is diagnostic only.
  // These draws have no approved holdout or conservative sensitivity result.
  let priceScreen='UNPRICED',priceEdge=null;
  if(quote){
   if(quote.american< -200)priceScreen='PASS_PRICE';
   else if(win===null||1-push<=0)priceScreen='HOLD_OUTCOMES';
   else{
    priceEdge=win/(1-push)-quote.implied;
    expectedReturn=win*(quote.decimal-1)-loss;
    priceScreen=priceEdge>=.05&&expectedReturn>=.04?'RESEARCH_MARGIN_MET':'PASS_MARGIN';
   }
   const labels={PASS_PRICE:'PASS · price worse than -200.',HOLD_OUTCOMES:'HOLD · supported non-push outcomes unavailable.',PASS_MARGIN:'PASS · estimated price edge or return below the required margin.',RESEARCH_MARGIN_MET:'Research margin met · HOLD for sensitivity and calibration; not a verified PLAY.'};
   if(priceEdge!==null)parts.push('Estimated edge versus actual offered price: '+(100*priceEdge).toFixed(1)+' percentage points; estimated net return '+pct(expectedReturn)+'.');
   parts.push(labels[priceScreen]+' Existing price screen: +5 percentage points, +4% estimated return, no price shorter than -200.');
  }
  if(typeof recommendedLine==='number'&&Number.isFinite(recommendedLine)&&recommendedLine!==number)parts.push('The original suggested '+direction+' '+recommendedLine+' is unchanged.');
  parts.push('These simulations are uncalibrated; this is not proof of positive EV or a verified betting edge. Book availability is not confirmed.');
  return {status:quote?'compared':'unpriced',text:parts.join(' '),win,push,loss,implied:quote?.implied??null,noVig,overround,modelFairGap,expectedReturn,priceEdge,priceScreen,play:false};
 }
 // Explicit, local-only paired quote snapshots. No inferred or fetched prices.
 const HISTORY_KEY='prop-shop-nba-paired-quotes-v1',MAX_HISTORY=500;
 function saveQuote(storage,row,{book,line,odds,oppositeOdds,now=Date.now()}={}){
  const name=String(book??'').trim(),key=row?.key,tip=Date.parse(row?.game?.date||''),over=pricing?.quote?.(odds),under=pricing?.quote?.(oppositeOdds);
  const fail=text=>({saved:false,text});
  if(row?.side!=='over'||typeof key!=='string'||!key||!Number.isFinite(now)||!Number.isFinite(tip)||now>=tip||row?.game?.status!=='STATUS_SCHEDULED')return fail('Only identified upcoming OVER markets can save a price observation.');
  if(!name||name.length>80||!validLine(String(line??''))||!over||!under)return fail('Enter the book name, exact line and both prices before saving a snapshot.');
  if(!storage)return fail('Local price history is unavailable.');
  try{
   const raw=storage.getItem(HISTORY_KEY),history=raw===null?[]:JSON.parse(raw);
   if(!Array.isArray(history))return fail('Existing price history could not be read; nothing overwritten.');
   const current={key,book:name.toLowerCase(),line:Number(line),over:over.american,under:under.american,observedAt:new Date(now).toISOString(),tip:row.game.date};
   const prior=history.filter(x=>x&&x.key===key&&x.book===current.book&&x.line===current.line&&x.tip===current.tip&&Number.isFinite(Date.parse(x.observedAt))&&Date.parse(x.observedAt)<now&&pricing.quote(x.over)&&pricing.quote(x.under)).sort((a,b)=>Date.parse(b.observedAt)-Date.parse(a.observedAt))[0];
   if(history.some(x=>x&&x.key===key&&x.book===current.book&&x.line===current.line&&x.tip===current.tip&&Date.parse(x.observedAt)>=now))return fail('A snapshot at this time or later already exists for this market.');
   const sum=over.implied+under.implied;
   let movement=null;
   if(prior){const p=pricing.quote(prior.over),q=pricing.quote(prior.under),oldSum=p.implied+q.implied;
    movement={fairChange:over.implied/sum-p.implied/oldSum,vigChange:sum-oldSum,elapsedMinutes:(now-Date.parse(prior.observedAt))/60000};}
   storage.setItem(HISTORY_KEY,JSON.stringify([...history,current].slice(-MAX_HISTORY)));
   return {saved:true,movement,text:'Saved manual observation at '+current.observedAt+'. '+(movement?'Since previous same-book, same-line snapshot: fair probability '+(movement.fairChange*100).toFixed(2)+' pp; vig '+(movement.vigChange*100).toFixed(2)+' pp.':'No earlier comparable snapshot.')};
  }catch(_){return fail('Local price history could not be saved; existing data left unchanged.');}
 }
 function create({document,storage,now=Date.now}={}){
  const records=new Map(),summaries=new WeakMap();let seq=0;
  function render(row,{context='nba',expanded=false}={}){
   const id='nba-book-'+(++seq),recommendedLine=typeof row?.line==='number'?row.line:null;
   const samples=row?.samples;
   let outcomeSummary=null;
   if(Array.isArray(samples)){if(!summaries.has(samples))summaries.set(samples,summarizeSamples(samples));outcomeSummary=summaries.get(samples);}
   records.set(id,{outcomeSummary,market:row?.market,score:row?.score??row?.matchupRating?.score,eligible:row?.eligible===true,reviewRequired:!!row?.reviewRequired,projection:Number.isFinite(row?.forecast)?row.forecast:null,recommendedLine,side:row?.side||'over',matchupRating:row?.matchupRating,selectedLineEvidence:row?.selectedLineEvidence,key:row?.key,game:row?.game});
   // Old cards are no longer displayed after refresh; bound memory for long-lived tabs.
   if(records.size>1200)records.delete(records.keys().next().value);
   const label=row?.market||'player prop',direction=row?.side==='under'?'UNDER':'OVER';
   return '<section class="nba-book-compare" data-nba-book-card="'+id+'">'+
    '<h4 class="nba-book-head">Hard Rock · line comparison</h4>'+
    '<label class="nba-book-line-label">Hard Rock '+direction+' line<input type="number" min="0.5" max="400" step="0.5" inputmode="decimal" data-nba-book-input="line" placeholder="Enter actual line" aria-label="Sportsbook '+direction+' line for '+esc(row?.name||'player')+'"></label>'+
    '<div class="nba-book-alt-box" data-nba-book-alternate-box><span class="muted">Suggested research line</span><strong data-nba-book-number>—</strong><p class="muted" data-nba-book-alternate role="status">Enter the exact Hard Rock line above. Odds are optional.</p></div>'+
    '<details class="nba-book-help"'+(expanded?' open':'')+'><summary>Optional sportsbook comparison · odds and details</summary>'+
    '<div class="nba-book-inputs"><label>American odds<input type="text" inputmode="text" data-nba-book-input="odds" placeholder="-110 or +150" aria-label="Sportsbook '+direction+' American odds for '+esc(row?.name||'player')+'"></label><label>Opposite-side odds (optional)<input type="text" inputmode="text" data-nba-book-input="oppositeOdds" placeholder="Same book, same line" aria-label="Opposite-side American odds"></label></div>'+
    '<p class="muted" data-nba-book-result role="status">Enter the book\'s '+direction+' line and American odds to compare the price.</p>'+
    '<details class="nba-book-help"><summary>Save paired price history</summary><div class="nba-book-inputs"><label>Sportsbook for price history<input type="text" maxlength="80" data-nba-book-input="book" placeholder="Book name"></label><button type="button" data-nba-book-save>Save paired price snapshot</button></div><p class="muted" data-nba-book-history role="status">Optional local history: last 500 manually saved observations on this device.</p></details>'+
    '<details class="nba-book-help"><summary>How this comparison works</summary><p class="muted">The book line is measured against the current projection and the same simulated stat outcomes that powered this recommendation. American odds give the price\'s break-even rate. Neither field changes the matchup score, issued picks or Quick Slip. Uncalibrated model frequencies cannot establish a true betting edge.</p></details></details></section>';

  }
  function update(panel){
   if(!panel?.dataset?.nbaBookCard)return null;
   const item=records.get(panel.dataset.nbaBookCard);if(!item)return null;
   const line=panel.querySelector?.('[data-nba-book-input="line"]')?.value??'';
   const odds=panel.querySelector?.('[data-nba-book-input="odds"]')?.value??'';
   const oppositeOdds=panel.querySelector?.('[data-nba-book-input="oppositeOdds"]')?.value??'';
   const result=compare({...item,line,odds,oppositeOdds});
   const alternate=anchoredAlternate({...item,line});
   const numberTarget=panel.querySelector?.('[data-nba-book-number]');
   if(numberTarget)numberTarget.textContent=Number.isFinite(alternate.line)?item.side.toUpperCase()+' '+alternate.line:alternate.status==='already_meets'?item.side.toUpperCase()+' '+Number(line)+' (keep book line)':alternate.status==='no_close_alternative'?'PASS':alternate.status==='unavailable'||alternate.status==='ineligible'?'Unavailable':'—';
   const altTarget=panel.querySelector?.('[data-nba-book-alternate]');if(altTarget)altTarget.textContent=alternate.text+' Uncalibrated model frequencies; not a verified edge.';
   const target=panel.querySelector?.('[data-nba-book-result]');if(target)target.textContent=result.text;
   return result;
  }
  document?.addEventListener?.('input',event=>{
   if(!event.target?.dataset?.nbaBookInput)return;
   const panel=event.target.closest?.('[data-nba-book-card]');if(panel)update(panel);
  });
  document?.addEventListener?.('click',event=>{
   if(!event.target?.closest?.('[data-nba-book-save]'))return;
   const panel=event.target.closest('[data-nba-book-card]'),item=records.get(panel?.dataset?.nbaBookCard);
   if(!item)return;
   const field=name=>panel.querySelector?.('[data-nba-book-input="'+name+'"]')?.value??'';
   let local=storage;try{if(local===undefined)local=globalThis.localStorage;}catch(_){}
   const result=saveQuote(local,item,{book:field('book'),line:field('line'),odds:field('odds'),oppositeOdds:field('oppositeOdds'),now:now()});
   const target=panel.querySelector?.('[data-nba-book-history]');if(target)target.textContent=result.text;
  });
  return {render,update,compare};
 }
 return {compare,create,saveQuote,HISTORY_KEY,summarizeSamples,anchoredAlternate};
});
