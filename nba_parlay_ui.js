/* NBA research tickets: supported players, shared outcomes, and exact book lines. */
(function(root,factory){
 const common=typeof module==='object'&&module.exports;
 const api=factory(common?require('./nba_parlay.js'):root.PropShopNBAParlay,common?require('./market_odds.js'):root.CookItUpPricing);
 if(common)module.exports=api;root.PropShopNBAParlayUI=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(parlay,pricing){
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

 function create(options){
  const host=options.root,now=options.now||Date.now;
  let count=3,mode='cross_game',game='',pool=[],signature=null,draft=[],selection=null,message='',combinedOdds='',stake='10';
  let destroyed=false,pending=false,operation=0,edits=0,priceAware=options.priceAware===true,maxLegPrice=-200;
  const offers=new Map();let offerVersion=0,draftOfferVersion=-1;
  const quotes=new Map();
  const quote=c=>quotes.get(c.key)||{line:'',odds:''};
  const games=()=>[...new Map(pool.map(c=>[gameId(c),{id:gameId(c),label:gameLabel(c),date:sourceTime(c)}])).values()].filter(g=>g.id&&Date.parse(g.date)>now()).sort((a,b)=>Date.parse(a.date)-Date.parse(b.date)||a.id.localeCompare(b.id));
  function clearDraft(reason=''){
   draft=[];selection=null;quotes.clear();combinedOdds='';edits++;if(reason)message=reason;
  }
  function checkedLegs(){
   if(draft.length!==count)return null;
   const rows=draft.map(c=>({c,q:quote(c),line:numberLine(quote(c).line)}));
   if(rows.some(row=>row.line===null))return null;
   return rows.map(row=>({...row.c,line:row.line}));
  }
  function evaluation(){const legs=checkedLegs();return legs?parlay.evaluate(legs,{now:now()}):null}
  function legRate(c){
   const line=numberLine(quote(c).line);if(line===null)return null;
   const result=parlay.evaluateLeg({...c,line},{now:now()});
   return result?.available===true&&Number.isFinite(result.winFrequency)?{win:result.winFrequency,push:result.pushFrequency||0}:null;
  }
  const currentPricedLegs=()=>!priceAware||offerVersion===draftOfferVersion&&draft.every(c=>{const p=c.priceEvidence,q=quote(c),age=now()-Date.parse(p?.observedAt);return p&&p.americanOdds>=maxLegPrice&&Number(q.odds)===p.americanOdds&&Number(q.line)===p.line&&age>=0&&age<=(p.bookmaker==='manual'?15:60)*60000;});
  const validPrices=()=>currentPricedLegs()&&!draft.some(c=>String(quote(c).odds).trim()&&!pricing.quote(quote(c).odds))&&(!String(combinedOdds).trim()||!!pricing.quote(combinedOdds));
  function resultHTML(exact){
   if(draft.length===1)return 'Single qualified play · '+count+' legs requested. Save the pick to Quick Slip.';
   if(draft.length!==count)return 'Partial draft · '+draft.length+' of '+count+' legs. Save the qualified research legs to Quick Slip.';
   const allEntered=checkedLegs()!==null;
   if(priceAware&&!currentPricedLegs())return 'Quoted lines or prices changed or expired. Enter fresh quotes and regenerate.';
   if(allEntered&&!complete(exact))return esc(exact?.reason||'The exact book lines cannot be evaluated with current evidence. Regenerate the draft.');
   const rates=allEntered?exact:selection;
   if(!complete(rates))return 'Current shared-outcome evaluation is unavailable. Generate a fresh draft.';
   let html='<strong>'+(allEntered?'Exact book lines':'Unverified research targets')+' · all legs win: '+percent(rates.jointFrequency)+' simulated</strong>'+
    '<p class="muted">'+(rates.independentGames?'Separate games are assumed independent. Any same-game outcomes are counted together.':'The legs are counted together in the same simulated games; individual hit rates are not multiplied.')+' Uncalibrated model frequency, not a verified win probability.</p>';
   if(allEntered&&Number(rates.pushFrequency)>0)html+='<p class="muted">No losing leg with at least one push: '+percent(rates.pushFrequency)+'. The book’s reduced-ticket and void rules determine settlement.</p>';
   if(!allEntered)return html+'<p>Enter each exact OVER line your book offers before reviewing its full-ticket payout. Default alternate lines are unverified book offerings.</p>';
   html+='<p class="muted">'+(priceAware?'Ranked on exact quoted lines and model-versus-price margin. No calibrated edge or combined price is assumed.':'These exact lines are evaluated for the selected players. Editing a line does not rerank the board.')+'</p>';
   const raw=String(combinedOdds).trim(),price=raw?pricing.quote(raw):null;
   if(raw&&!price)return html+'<p>Enter valid combined American odds, such as +500.</p>';
   if(!price)return html+'<p>Enter the book’s actual combined price to review the payout. Individual odds are not multiplied.</p>';
   const amount=Number(stake);
   if(!String(stake).trim()||!Number.isFinite(amount)||amount<=0||amount>100000)return html+'<p>Enter a stake greater than $0 and no more than $100,000.</p>';
   html+='<p><strong>Book’s combined price: '+esc(price.american>0?'+'+price.american:price.american)+'</strong><br>$'+amount.toFixed(2)+' stake returns $'+(amount*price.decimal).toFixed(2)+' on a full win ($'+(amount*(price.decimal-1)).toFixed(2)+' profit).</p>';
   if(!Number(rates.pushFrequency)){html+='<p class="muted">The quoted price requires '+percent(price.implied)+' wins when there are no pushes. This price requirement does not establish a betting edge.</p>';if(priceAware)html+='<p class="muted">Full-ticket modeled margin: '+(100*(rates.jointFrequency-price.implied)).toFixed(1)+' percentage points. '+(rates.jointFrequency<=price.implied?'Model frequency does not clear this quoted price.':'Positive model margin is uncalibrated and does not establish value.')+'</p>';}
   return html;
  }
  function legReviewHTML(c){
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
  function manualQuotes(){return pool.flatMap(c=>{const q=offers.get(c.key),line=numberLine(q?.line),price=pricing.quote(q?.odds);return line!==null&&price&&q?.lineAt&&q?.oddsAt?[{game_id:gameId(c),player_id:playerId(c),market:c.market,side:'over',line,american_odds:price.american,bookmaker:'manual',observed_at:new Date(Math.min(Date.parse(q.lineAt),Date.parse(q.oddsAt))).toISOString()}]:[]});}
  function offerEditor(){const rows=pool.filter(c=>mode!=='sgp'||gameId(c)===game);return '<details '+(!draft.length?'open':'')+'><summary>Enter current Hard Rock lines and odds ('+rows.length+' candidates)</summary><p class="muted">Enter both fields for the exact OVER line. Quotes expire after 15 minutes; unquoted props cannot enter price-aware drafts.</p>'+rows.map(c=>{const q=offers.get(c.key)||{};return '<div class="sim-grid"><label>'+esc(name(c))+' · '+esc(label(c))+' · '+score(c)+'/100<input data-nba-parlay-offer-line="'+esc(c.key)+'" type="number" min="0.5" step="0.5" value="'+esc(q.line||'')+'" placeholder="Book line (e.g. '+esc(c.line)+')"></label><label>American odds<input data-nba-parlay-offer-odds="'+esc(c.key)+'" value="'+esc(q.odds||'')+'" placeholder="-110 or +150"></label></div>';}).join('')+'</details>';}
  function render(){
   if(destroyed)return;
   const fixtures=games(),exact=evaluation();
   if(!fixtures.some(g=>g.id===game))game=fixtures[0]?.id||'';
   host.innerHTML='<p class="muted">Build an OVER research ticket from supported 80/100+ NBA matchups. Ranking weighs joint simulation, matchup quality, role stability, consistency and data coverage.</p>'+
    '<label>Ranking mode<select data-nba-parlay-price-mode><option value="priced"'+(priceAware?' selected':'')+'>Price-aware (quoted lines)</option><option value="research"'+(!priceAware?' selected':'')+'>Unpriced research</option></select></label>'+
    (priceAware?'<label>Maximum leg price<select data-nba-parlay-cap>'+[-150,-200,-250,-300,-400].map(n=>'<option value="'+n+'"'+(n===maxLegPrice?' selected':'')+'>'+n+'</option>').join('')+'</select></label><p class="muted">25% simulation · 30% matchup · 20% quoted model margin · 10% stability · 10% consistency · 5% coverage. No estimated book prices or payout targets.</p>'+offerEditor():'')+
    '<div class="grid"><label>Legs<select data-nba-parlay-count aria-label="NBA parlay leg count">'+[2,3,4,5,6,7,8,9,10].map(n=>'<option value="'+n+'"'+(n===count?' selected':'')+'>'+n+' legs</option>').join('')+'</select></label>'+
    '<label>Ticket type<select data-nba-parlay-mode aria-label="NBA parlay ticket type"><option value="cross_game"'+(mode==='cross_game'?' selected':'')+'>Different games</option><option value="multi_game"'+(mode==='multi_game'?' selected':'')+'>Mix legs across games</option><option value="sgp"'+(mode==='sgp'?' selected':'')+'>Same game</option></select></label></div>'+
    (mode==='sgp'?'<label>Matchup<select data-nba-parlay-game aria-label="NBA parlay matchup">'+(fixtures.length?fixtures.map(g=>'<option value="'+esc(g.id)+'"'+(g.id===game?' selected':'')+'>'+esc(g.label)+'</option>').join(''):'<option value="">Load current matchups with Generate</option>')+'</select></label>':'')+
    '<button type="button" class="primary" data-nba-parlay-generate'+(pending?' disabled':'')+'>Generate '+count+' research legs</button>'+
    '<p class="muted" data-nba-parlay-status role="status">'+esc(message||'Distinct players, supported minutes and no filler legs.')+'</p>'+
    (!priceAware&&draft.length>0?'<button type="button" class="primary" data-nba-parlay-add-research'+(pending?' disabled':'')+'>＋ '+(draft.length===1?'Add 1 pick':'Add all '+draft.length+' picks')+' to Quick Slip</button>':'')+'<div data-nba-parlay-legs>'+draft.map((c,index)=>{
     const q=quote(c),role=c.roleEvidence||{},range=Number.isFinite(role.minutesLow)&&Number.isFinite(role.minutesHigh)?role.minutesLow.toFixed(1)+'–'+role.minutesHigh.toFixed(1):'unavailable';
     return '<section class="nfl-parlay-leg nba-parlay-leg" data-nba-parlay-key="'+esc(c.key)+'"><div class="row"><strong>Leg '+(index+1)+' · '+esc(name(c))+'</strong><span class="pill">'+score(c)+'/100</span></div>'+
      '<p class="muted">'+esc(gameLabel(c))+' · '+esc(label(c))+' · supported minutes '+esc(range)+'.</p>'+
      '<p>'+(priceAware?'Quoted line: ':'Parlay alternate: ')+'<strong>'+esc(String(c.side||'over').toUpperCase())+' '+esc(c.line)+' '+esc(label(c))+'</strong><br><span class="muted">'+(priceAware?'Current entered or provider quote; reconfirm with book. ':'Book availability unverified. ')+esc(c.parlayReason||'Supported matchup quality, stable minutes and distinct player exposure.')+'</span></p>'+
      (priceAware?'<p>Quoted odds: '+esc(c.priceEvidence?.americanOdds)+' · Model frequency minus price requirement: '+percent(c.priceEvidence?.modelMargin)+' (uncalibrated)</p>':'<label>Parlay alternate<select data-nba-parlay-alt="'+esc(c.key)+'" aria-label="Parlay alternate for '+esc(name(c))+'">'+researchLines(c).map(line=>'<option value="'+line+'"'+(line===c.line?' selected':'')+'>'+esc(c.side.toUpperCase())+' '+line+'</option>').join('')+'</select></label>')+
      '<div class="sim-grid"><div class="sim-field"><label>Actual book '+esc(String(c.side||'over').toUpperCase())+' line<input type="number" min="0.5" max="400" step="0.5" inputmode="decimal" data-nba-parlay-line="'+esc(c.key)+'" value="'+esc(q.line)+'"'+(priceAware?' readonly':'')+' aria-label="NBA parlay book '+esc(String(c.side||'over').toUpperCase())+' line for '+esc(name(c))+'" placeholder="Enter the book’s line"></label></div>'+
      '<div class="sim-field"><label>American odds · optional<input type="text" data-nba-parlay-odds="'+esc(c.key)+'" value="'+esc(q.odds)+'"'+(priceAware?' readonly':'')+' aria-label="NBA parlay odds for '+esc(name(c))+'" placeholder="-110 or +150"></label></div></div>'+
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
  async function generate(){
   if(destroyed)return [];
   const id=++operation;pending=true;clearDraft();message='Checking current NBA matchups and shared game outcomes…';render();
   try{
    const payload=await load();if(destroyed||id!==operation)return [];
    applyPool(payload);if(payload.ready===false){pending=false;selection=null;message=payload.reason||'Fresh game, injury and roster sources are required before generating an NBA draft.';render();return []}
    const fixtures=games();if(!fixtures.some(g=>g.id===game))game=fixtures[0]?.id||'';
    let bookQuotes=[];if(priceAware&&options.getBookQuotes){try{bookQuotes=await options.getBookQuotes();}catch{bookQuotes=[];}}if(destroyed||id!==operation)return [];
    const settings={count,mode,gameId:mode==='sgp'?game:undefined,now:now(),...(priceAware?{priceAware:true,maxLegPrice,quotes:[...(Array.isArray(bookQuotes)?bookQuotes:[]),...manualQuotes()]}:{})};
    let result=options.search?await options.search(pool,settings):parlay.generate(pool,settings);
    if(destroyed||id!==operation)return [];
    // A cached worker must never be able to render duplicate players.
    if(!parlay.uniqueDraft?.(result?.legs)||(priceAware&&(result?.priceAware!==true||result.legs.some(c=>!c.priceEvidence))))result=parlay.generate(pool,settings);
    if(!parlay.uniqueDraft?.(result?.legs)){pending=false;clearDraft('Duplicate player detected. Reload the NBA page and generate again.');render();return [];}
    selection=result;
    draft=Array.isArray(selection?.legs)?selection.legs.map(c=>({...c,baseLine:c.line})):[];if(priceAware){draftOfferVersion=offerVersion;for(const c of draft){quotes.set(c.key,{line:String(c.line),odds:String(c.priceEvidence.americanOdds)});}}pending=false;edits++;
    message=draft.length!==count||!complete(selection)?selection?.reason||payload.reason||'A complete supported NBA ticket is unavailable. No filler legs were added.':(priceAware?'Quoted draft ready. Enter the actual combined book price for payout review.':'Draft ready. Enter the exact lines your book actually offers.');render();return draft;
   }catch(_){if(destroyed||id!==operation)return [];pending=false;clearDraft('Current NBA research could not be loaded. No ticket was generated.');render();return []}
  }
  function setQuote(key,values){
   if(destroyed||priceAware||!draft.some(c=>c.key===key))return false;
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
  function setOffer(key,field,value){if(destroyed||pending||!pool.some(c=>c.key===key)||!['line','odds'].includes(field))return false;const q={...offers.get(key),[field]:String(value),[field+'At']:new Date(now()).toISOString()};offers.set(key,q);offerVersion++;if(draft.length){message='Book quotes changed. Generate again before saving.';combinedOdds='';edits++;update();}return true;}
  function setPriceMode(value){return ['priced','research'].includes(value)?configure(()=>{priceAware=value==='priced'}):false;}
  function setMaxPrice(value){const n=Number(value);return [-150,-200,-250,-300,-400].includes(n)?configure(()=>{maxLegPrice=n}):false;}
  function setCount(value){const n=Number(value);return [2,3,4,5,6,7,8,9,10].includes(n)?configure(()=>{count=n}):false}
  function setMode(value){return ['cross_game','multi_game','sgp'].includes(value)?configure(()=>{mode=value}):false}
  function setGame(value){return configure(()=>{game=String(value||'')})}
  async function add(){
   if(destroyed||pending||!currentPricedLegs())return false;
   if(draft.length!==count||!checkedLegs()||!complete(evaluation())){message='Enter every actual book OVER line for a complete current draft before saving.';update();return false}
   if(draft.some(c=>String(quote(c).odds).trim()&&!pricing.quote(quote(c).odds))||String(combinedOdds).trim()&&!pricing.quote(combinedOdds)){message='Check the entered American odds before saving.';update();return false}
   const id=++operation,edit=edits,previousSignature=signature;pending=true;update();
   try{
    const payload=await load(true);if(destroyed||id!==operation)return false;
    if(poolSignature(payload)!==previousSignature){applyPool(payload);pending=false;message='The NBA board or source evidence changed. Generate a fresh draft and recheck book lines.';render();return false}
    if(edit!==edits){pending=false;message='The ticket changed during the source check. Review the updated lines and save again.';update();return false}
    const result=evaluation();if(!complete(result)||draft.length!==count||!currentPricedLegs()){pending=false;message=result?.reason||'The current ticket is no longer supported. Generate a fresh draft.';update();return false}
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
      notes:'Exact user-entered '+c.side.toUpperCase()+' line. Supported NBA matchup and role research; simulated frequencies are uncalibrated. '+(result.independentGames?'Separate games are assumed independent. ':'Same-game legs use shared simulated outcomes. ')+'Book acceptance, injuries and settlement rules require confirmation.'};
    });
    for(const pick of saved)options.quickSlip.add(pick);
    pending=false;message='Added '+saved.length+' exact NBA book legs to Quick Slip. Existing selections were retained.';update();return true;
   }catch(_){if(destroyed||id!==operation)return false;pending=false;clearDraft('Current NBA evidence could not be verified. Refresh and generate a new draft before saving.');render();return false}
  }
  function setResearchLine(key,value){
   if(destroyed||pending||priceAware)return false;
   const current=draft.find(c=>c.key===key),line=numberLine(value);
   if(!current||!researchLines(current).includes(line))return false;
   const next=draft.map(c=>c.key===key?{...c,line}:c);
   const result=parlay.evaluateResearch(next,{now:now()});
   if(!complete(result)){render();return false;}
   draft=next;selection={...result,exclusions:selection?.exclusions};quotes.delete(key);combinedOdds='';edits++;
   message='Research line updated. Verify the book offering before placing a bet.';
   render();return true;
  }
  function change(event){const d=event.target.dataset;if(d.nbaParlayAlt)setResearchLine(d.nbaParlayAlt,event.target.value);if(Object.hasOwn(d,'nbaParlayCount'))setCount(event.target.value);if(Object.hasOwn(d,'nbaParlayMode'))setMode(event.target.value);if(Object.hasOwn(d,'nbaParlayGame'))setGame(event.target.value);if(Object.hasOwn(d,'nbaParlayPriceMode'))setPriceMode(event.target.value);if(Object.hasOwn(d,'nbaParlayCap'))setMaxPrice(event.target.value)}
  function input(event){const d=event.target.dataset;if(d.nbaParlayOfferLine)setOffer(d.nbaParlayOfferLine,'line',event.target.value);if(d.nbaParlayOfferOdds)setOffer(d.nbaParlayOfferOdds,'odds',event.target.value);if(d.nbaParlayLine)setQuote(d.nbaParlayLine,{line:event.target.value});if(d.nbaParlayOdds)setQuote(d.nbaParlayOdds,{odds:event.target.value});if(Object.hasOwn(d,'nbaParlayCombined'))setCombined(event.target.value);if(Object.hasOwn(d,'nbaParlayStake'))setStake(event.target.value)}
  async function addResearch(){
   if(destroyed||pending||priceAware||!draft.length)return false;
   const id=++operation,previous=signature,edit=edits;pending=true;update();
   let payload;
   try{payload=await load(true)}catch{payload={candidates:[]};}
   if(destroyed||id!==operation)return false;
   pending=false;
   if(poolSignature(payload)!==previous){
    applyPool(payload);message=payload.reason||'Sources changed. Generate a fresh research ticket before saving.';render();return false;
   }
   if(edit!==edits){message='The ticket changed during the source check. Review it before saving.';update();return false;}
   const current=parlay.evaluateResearch(draft,{now:now()});
   if(!complete(current)){message='Research expired or unsupported. Generate a fresh draft.';update();return false}
   for(const c of draft){
    const rate=current.legFrequencies?.find(r=>r.key===c.key)?.winFrequency;
    options.quickSlip.add({sport:'NBA',game:gameLabel(c),gameId:gameId(c),player:name(c),playerId:playerId(c),team:c.team,opponent:c.opponent,position:c.position||null,market:label(c),marketKey:c.market,side:c.side,line:c.line,recommendationLine:c.line,recommendation:String(c.side).toUpperCase()+' '+c.line+' '+label(c),researchScore:score(c),scenarioRate:Number.isFinite(rate)?rate:null,researchMethod:'nba-parlay-research',lineOfferingConfirmed:false,notes:'Unpriced research target; verify current book offering.'});
   }
   message='Research picks added to Quick Slip. Verify actual book lines and prices.';update();return true;
  }
  function click(event){const button=event.target.closest?.('button');if(!button)return;if(Object.hasOwn(button.dataset,'nbaParlayGenerate'))generate();if(Object.hasOwn(button.dataset,'nbaParlayAdd'))add();if(Object.hasOwn(button.dataset,'nbaParlayAddResearch'))addResearch()}
  host.addEventListener('click',click);host.addEventListener('change',change);host.addEventListener('input',input);render();
  return {generate,refresh,add,addResearch,setResearchLine,setQuote,setCombined,setStake,setCount,setMode,setGame,setPriceMode,setMaxPrice,setOffer,
   getDraft:()=>JSON.parse(JSON.stringify(draft)),getState:()=>({count,mode,game,pending,signature,priceAware,maxLegPrice}),
   destroy(){destroyed=true;operation++;host.removeEventListener('click',click);host.removeEventListener('change',change);host.removeEventListener('input',input)}};
 }
 return {create};
});
