/* Home section for today's suggested cross-market slips.
 * Reuses the piece-1 pool, freshness checks and exact expected-profit search
 * through PropShopCrossMarketBestSlip.generateToday. */
(function(root,factory){
 const common=typeof module==='object'&&module.exports;
 const api=factory(common?require('./cross_market_best_slip.js'):root.PropShopCrossMarketBestSlip);
 if(common)module.exports=api;root.PropShopBestSlipsTodayUI=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(bestSlip){
 'use strict';
 const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const percent=value=>Number.isFinite(value)?(100*value).toFixed(1)+'%':'unavailable';
 const money=value=>Number.isFinite(value)?'$'+value.toFixed(2):'unavailable';
 const signedMoney=value=>Number.isFinite(value)?(value>=0?'+$':'-$')+Math.abs(value).toFixed(2):'unavailable';
 const americanText=value=>Number.isFinite(value)?(value>0?'+'+value:String(value)):'unavailable';
 const validStake=raw=>{const text=String(raw??'').trim(),n=Number(text);return text!==''&&Number.isFinite(n)&&n>0&&n<=100000?n:null;};
 function create(options={}){
  const host=options.root,now=options.now||Date.now;
  const sport=options.sport==='NFL'?'NFL':'NBA';
  let stake='10',pending=false,message='',result='',destroyed=false,operation=0;
  function gamesFromPayload(payload,at){
   const out=new Map();
   const add=(id,home,away,date,status)=>{
    const key=String(id||'');
    if(!key||!home||!away||home===away||out.has(key))return;
    const start=Date.parse(date);
    if(!Number.isFinite(start)||start<=at)return;
    out.set(key,{id:key,home:String(home),away:String(away),date:new Date(start).toISOString(),status:status||'STATUS_SCHEDULED'});
   };
   const outcomes=payload?.gameOutcomes&&typeof payload.gameOutcomes==='object'?payload.gameOutcomes:{};
   for(const [key,row] of Object.entries(outcomes))if(row&&typeof row==='object')add(row.gameId??key,row.homeTeam,row.awayTeam,row.date,row.status);
   for(const candidate of Array.isArray(payload?.candidates)?payload.candidates:[]){
    const game=candidate?.game;if(!game)continue;
    add(candidate.gameId??game.id,game.home,game.away,game.date,game.status);
   }
   return [...out.values()].sort((a,b)=>Date.parse(a.date)-Date.parse(b.date)||a.id.localeCompare(b.id));
  }
  function groupedExclusions(exclusions){
   const groups=new Map();
   for(const row of Array.isArray(exclusions)?exclusions:[]){
    const reason=String(row?.reason||'Unsupported or unavailable selection.');
    if(!groups.has(reason))groups.set(reason,[]);
    groups.get(reason).push(String(row?.name||row?.key||'Selection'));
   }
   return groups;
  }
  function renderLimits(limits){
   const rows=Array.isArray(limits)?limits:bestSlip.LIMITS;
   return '<details><summary>What these slips mean</summary><ul>'+rows.map(row=>'<li>'+esc(row)+'</li>').join('')+'</ul></details>';
  }
  function renderExclusions(exclusions){
   const groups=groupedExclusions(exclusions);
   if(!groups.size)return '';
   const rows=[];
   for(const [reason,names] of groups){
    const sample=names.slice(0,4).join(', ')+(names.length>4?' and '+(names.length-4)+' more':'');
    rows.push('<li>'+esc(reason)+' <span class="muted">('+esc(sample)+')</span></li>');
   }
   return '<details><summary>Left out and why · '+groups.size+' reason'+(groups.size===1?'':'s')+'</summary><ul>'+rows.join('')+'</ul></details>';
  }
  function renderLegs(legs){
   if(!Array.isArray(legs)||!legs.length)return '';
   return '<ol>'+legs.map(leg=>'<li><strong>'+esc(leg.selection)+'</strong> · '+esc(leg.game)+
    '<br><span class="muted">'+(leg.legType==='game'?'Full game':'Player prop')+' · '+esc(leg.marketLabel||leg.market)+
    ' · Hard Rock main '+americanText(leg.price)+' · model chance '+percent(leg.modelChance)+
    ' · money-math chance '+percent(leg.moneyChance??leg.modelChance)+
    (leg.legType==='game'&&Number.isFinite(leg.marketChance)?' (no-vig market '+percent(leg.marketChance)+', +5 pts cap)':'')+
    (Number.isFinite(leg.pushChance)&&leg.pushChance>0?' · push chance '+percent(leg.pushChance):'')+'</span></li>').join('')+'</ol>';
  }
  function currentAmount(slip){return validStake(stake)??(Number.isFinite(slip.stake)?slip.stake:null);}
  function renderCard(slip,index){
   const amount=currentAmount(slip),stakeValue=amount??slip.stake;
   const payout=validStake(stake)!==null&&Number.isFinite(Number(slip.totalDecimal))?currentAmount(slip)*Number(slip.totalDecimal):slip.payout;
   const expectedProfit=validStake(stake)!==null&&Number.isFinite(Number(slip.expectedProfitPerUnit))?currentAmount(slip)*Number(slip.expectedProfitPerUnit):slip.expectedProfit;
   const title=slip.label||(slip.legs.length===2?'Short slip':slip.legs.length===3?'Medium slip':slip.legs.length===4?'Long slip':slip.legs.length+' legs');
   const badge=slip.highestExpectedProfit?' <span class="best-slip-badge">Highest expected profit</span>':'';
   return '<article class="best-slip-card" data-best-slip-card="'+index+'">'+
    '<h3>'+esc(title)+' · '+slip.legs.length+' legs'+badge+'</h3>'+
    '<p class="muted">Hard Rock main lines only. Fresh quotes are required. Missing or stale quotes block a slip.</p>'+
    renderLegs(slip.legs)+
    '<p><strong>Joint win chance (money math):</strong> '+percent(slip.jointWinProbability)+' <span class="muted">(conservative full-game chances; model, uncalibrated)</span>'+
    (Number.isFinite(slip.modelJointWinProbability)?' · <strong>Raw model joint chance:</strong> '+percent(slip.modelJointWinProbability):'')+
    ' · <strong>Total odds:</strong> '+americanText(slip.americanOdds)+' ('+Number(slip.totalDecimal).toFixed(2)+'x)</p>'+
    '<p><strong>Payout:</strong> '+money(payout)+' · <strong>Expected profit:</strong> '+signedMoney(expectedProfit)+' <span class="muted">on '+money(stakeValue)+'</span></p>'+
    (slip.sameGameGroups>0?'<p class="warn" data-same-game-price-note>'+esc(bestSlip.SAME_GAME_PRICE_NOTE||'Same-game expected profit multiplies single-leg prices; real sportsbook same-game parlay prices differ.')+'</p>':'')+
    '<p><button type="button" data-best-slip-open="'+index+'">Open exact slip in builder</button></p>'+
    '</article>';
  }
  function render(){
   if(destroyed)return;
   let body='';
   if(pending){body='<p class="muted">Finding today’s best slips from fresh Hard Rock main lines…</p>';}
   else if(typeof result==='string'){body='<p class="warn">'+esc(result)+'</p>';}
   else if(result&&result.available&&Array.isArray(result.slips)&&result.slips.length){
    body='<div class="best-slip-cards">'+result.slips.map(renderCard).join('')+'</div>'+
     renderExclusions(result.exclusions)+renderLimits(result.limits);
   }
   else if(result&&typeof result==='object'){
    body='<p class="warn">'+esc(result.reason||'No supported slips are available today.')+'</p>'+
     renderExclusions(result.exclusions)+renderLimits(result.limits);
   }
   else{body='<p class="muted">'+esc(message||(sport==='NFL'?'Open today’s best NFL player-prop slips.':'Open today’s best slips across player props and full-game markets.'))+'</p>';}
   host.innerHTML='<div class="best-slips-today">'+
    '<p class="warn"><strong>Uncalibrated research · not proven picks.</strong> Model chances and expected profit are estimates, not verified betting probabilities or a guaranteed edge. Confirm the exact Hard Rock price and availability in your app before placing a bet.</p>'+
    (sport==='NFL'?'<p class="warn" data-nfl-full-game-paused><strong>NFL full-game legs paused:</strong> '+esc(bestSlip.NFL_FULL_GAME_PAUSED_REASON)+' NFL slips use player props only.</p>':'')+
    '<div class="nba-best-slip-controls"><label>Sample stake ($) <input type="number" min="0.01" step="0.01" inputmode="decimal" data-best-slips-stake value="'+esc(stake)+'"></label>'+
    '<p><button type="button" data-best-slips-refresh'+(pending?' disabled':'')+'>'+(pending?'Searching…':'Refresh today’s slips')+'</button></p></div>'+
    '<p class="muted">Hard Rock main lines only. Missing or stale quotes block a slip. Same-game legs are counted jointly from one shared simulation; different games are assumed independent. '+esc(sport)+' slips only: NBA and NFL legs are never mixed in one slip.</p>'+
    body+'</div>';
  }
  async function load(){
   if(destroyed||pending)return result;
   if(typeof options.signedIn==='function'&&!options.signedIn()){
    result='Sign in with your simulator account to load fresh Hard Rock main lines. No public fallback odds are used.';message='';render();return result;
   }
   if(typeof options.getCandidates!=='function'){
    result='The shared '+sport+' simulation provider is unavailable.';render();return result;
   }
   const id=++operation;pending=true;result='';message='';render();
   try{
    const payload=await options.getCandidates({reuseFreshInputs:true,reuseFreshForMs:30000,sport});
    if(destroyed||id!==operation)return result;
    if(!payload?.ready)throw Error(payload?.reason||'Fresh '+sport+' research is unavailable.');
    const games=gamesFromPayload(payload,now());
    if(!games.length)throw Error('No upcoming '+sport+' games remain today (Eastern).');
    const ids=games.map(game=>game.id);
    if(typeof options.preparePropQuotes==='function')await options.preparePropQuotes(payload.candidates||[],sport);
    if(destroyed||id!==operation)return result;
    const loader=options.loadGameMarket||((game,selectedSport)=>root.PropShopPrivateOdds?.loadGameMarket?.(selectedSport==='NFL'?'football_nfl':'basketball_nba',game)||null);
    const loaded=await Promise.all(ids.map(async gameId=>{
     if(sport==='NFL')return null; // Full-game legs are paused; do not pull full-game quotes.
     const game=games.find(row=>row.id===gameId);if(!game)return null;
     try{return await loader(game,sport);}catch(_){return null;}
    }));
    if(destroyed||id!==operation)return result;
    const gameQuotes={};for(let i=0;i<ids.length;i++)if(loaded[i])gameQuotes[ids[i]]=loaded[i];
    const amount=validStake(stake)??10;
    result=bestSlip.generateToday({sport,propCandidates:payload.candidates||[],gameOutcomes:payload.gameOutcomes||{},
     gameQuotes,getMainQuote:candidate=>options.getMainQuote?.(candidate)||null,gameIds:ids,stake:amount,now:now()});
   }catch(error){if(destroyed||id!==operation)return result;result=error.message||'Today’s best slips could not be generated.';}
   pending=false;render();return result;
  }
  function openSlip(index){
   const slip=result&&typeof result==='object'&&result.available?result.slips?.[Number(index)]:null;
   if(!slip||typeof options.onOpenSlip!=='function')return false;
   const gameIds=[...new Set(slip.legs.map(leg=>String(leg.gameId||'')).filter(Boolean))];
   const amount=currentAmount(slip)??slip.stake;
   const preset={sport:slip.sport||sport,gameMode:gameIds.length?'chosen':'all',gameIds,count:slip.legs.length,stake:amount,
    legKeys:slip.legs.map(leg=>leg.key)};
   return options.onOpenSlip(preset,slip);
  }
  function setStake(value){stake=typeof value==='string'||typeof value==='number'?String(value):'';render();return validStake(stake)!==null;}
  function click(event){
   const button=event.target?.closest?.('button');if(!button)return;
   const data=button.dataset||{};
   if(Object.hasOwn(data,'bestSlipOpen'))return openSlip(data.bestSlipOpen);
   if(Object.hasOwn(data,'bestSlipsRefresh'))return load();
  }
  function input(event){
   const target=event.target,data=target?.dataset||{};
   if(Object.hasOwn(data,'bestSlipsStake'))setStake(target.value);
  }
  host.addEventListener?.('click',click);host.addEventListener?.('input',input);render();
  return {load,openSlip,setStake,
   getState:()=>({stake,pending,result}),
   destroy(){destroyed=true;operation++;host.removeEventListener?.('click',click);host.removeEventListener?.('input',input);}};
 }
 return {create};
});
