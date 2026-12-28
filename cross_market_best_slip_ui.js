/* UI for the cross-market NBA/NFL best slip: one pool of player props and
 * full-game Hard Rock main lines for the selected sport, searched by the exact
 * expected-profit engine. NBA and NFL legs are never mixed in one slip. */
(function(root,factory){
 const common=typeof module==='object'&&module.exports;
 const api=factory(common?require('./cross_market_best_slip.js'):root.PropShopCrossMarketBestSlip);
 if(common)module.exports=api;root.PropShopCrossMarketBestSlipUI=api;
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
  let sport=options.sport==='NFL'?'NFL':'NBA',gameMode='all',selectedGames=new Set(),count=3,stake='10';
  let games=[],loadingGames=false,pending=false,message='',result='',destroyed=false,operation=0;
  const gameId=value=>String(value?.id??value?.gameId??'');
  function formatTime(value){
   const stamp=Date.parse(value);
   if(!Number.isFinite(stamp))return '';
   try{return new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'}).format(new Date(stamp));}
   catch(_){return new Date(stamp).toISOString();}
  }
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
    const g=candidate?.game;if(!g)continue;
    add(candidate.gameId??g.id,g.home,g.away,g.date,g.status);
   }
   return [...out.values()].sort((a,b)=>Date.parse(a.date)-Date.parse(b.date)||a.id.localeCompare(b.id));
  }
  function applyPayloadGames(payload,at){
   const next=gamesFromPayload(payload,at),valid=new Set(next.map(game=>game.id));
   for(const id of [...selectedGames])if(!valid.has(id))selectedGames.delete(id);
   games=next;
  }
  async function loadGames(){
   if(destroyed||loadingGames)return games;
   if(typeof options.getCandidates!=='function'){message='The shared '+sport+' simulation provider is unavailable.';render();return games;}
   loadingGames=true;const id=++operation,requestedSport=sport;message='Loading today’s '+requestedSport+' games and shared simulation…';render();
   try{
    const payload=await options.getCandidates({reuseFreshInputs:true,reuseFreshForMs:30000,sport:requestedSport});
    if(destroyed||id!==operation||requestedSport!==sport)return games;
    if(!payload?.ready)throw Error(payload?.reason||'Fresh '+requestedSport+' research is unavailable.');
    applyPayloadGames(payload,now());
    message=games.length?'':'No upcoming '+requestedSport+' games remain today (Eastern).';
   }catch(error){if(destroyed||id!==operation||requestedSport!==sport)return games;games=[];message=error.message||'Today’s '+requestedSport+' games could not be loaded.';}
   finally{if(!destroyed&&id===operation){loadingGames=false;render();}}
   return games;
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
   return '<details><summary>What this slip means</summary><ul>'+rows.map(row=>'<li>'+esc(row)+'</li>').join('')+'</ul></details>';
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
  function renderResult(value){
   if(!value)return '';
   if(typeof value==='string')return '<p class="warn">'+esc(value)+'</p>';
   if(!value.available){
    return '<p class="warn">'+esc(value.reason||'A complete supported slip is unavailable.')+'</p>'+
     (value.legs?.length?'<p><strong>Best partial legs found · '+value.legs.length+' of '+value.requested+' requested</strong> <span class="muted">No complete-ticket chance or payout is supplied.</span></p>'+renderLegs(value.legs):'')+
     renderExclusions(value.exclusions)+renderLimits(value.limits);
   }
   const groups=(value.gameGroups||[]).filter(group=>group.legs>1);
   const sameGame=groups.length?'<p class="muted">Same-game legs are counted jointly from the same simulated game draws: '+groups.map(group=>{
    const leg=value.legs.find(row=>String(row.gameId)===String(group.gameId));
    return esc(leg?.game||group.gameId)+' ('+group.legs+' legs, all-win '+percent(group.allWinFrequency)+')';
   }).join('; ')+'.</p>':'';
   const independent=value.independentGames?'<p class="muted">Legs from different games are combined under the existing independence assumption.</p>':'';
   const summary='<div class="nba-best-slip-summary" data-best-slip-summary>'+
    '<p><strong>Sport:</strong> '+esc(value.sport||sport)+' · <strong>Stake:</strong> '+money(value.stake)+' · <strong>Payout:</strong> '+money(value.payout)+
    ' · <strong>Expected profit:</strong> '+signedMoney(value.expectedProfit)+'</p>'+
    '<p><strong>Joint win chance (money math):</strong> '+percent(value.jointWinProbability)+' <span class="muted">(conservative full-game chances; model, uncalibrated)</span>'+
    (Number.isFinite(value.modelJointWinProbability)?' · <strong>Raw model joint chance:</strong> '+percent(value.modelJointWinProbability):'')+
    ' · <strong>Total odds:</strong> '+americanText(value.americanOdds)+' ('+Number(value.totalDecimal).toFixed(2)+'x) · <strong>Legs:</strong> '+value.legs.length+'</p></div>';
   const priceNote=value.sameGameGroups>0?'<p class="warn" data-same-game-price-note>'+esc(bestSlip.SAME_GAME_PRICE_NOTE||'Same-game expected profit multiplies single-leg prices; real sportsbook same-game parlay prices differ.')+'</p>':'';
   const add=options.quickSlip?.add?'<p><button type="button" data-slip-add>Add '+value.legs.length+' legs to Quick Slip</button></p>':'';
   return summary+priceNote+renderLegs(value.legs)+sameGame+independent+
    '<p class="muted">'+esc(value.reason)+'</p>'+add+renderExclusions(value.exclusions)+renderLimits(value.limits);
  }
  function renderControls(){
   const gameRows=loadingGames?'<p class="muted">Loading today’s games…</p>':
    !games.length?'<p class="muted">No games loaded yet. <button type="button" class="smallbtn" data-slip-refresh-games>Load today’s games</button></p>':
    '<div class="nba-best-slip-games">'+games.map(game=>{
     const checked=gameMode==='all'||selectedGames.has(game.id);
     return '<label><input type="checkbox" data-slip-game value="'+esc(game.id)+'"'+(checked?' checked':'')+(gameMode==='all'?' disabled':'')+'> '+
      esc(game.away)+' @ '+esc(game.home)+' <span class="muted">'+esc(formatTime(game.date))+'</span></label>';
    }).join('')+'</div>';
   const chosenHint=gameMode==='chosen'&&games.length&&!selectedGames.size?'<p class="muted">Choose the games to include, or switch to all games today.</p>':'';
   const countOptions=[];for(let n=2;n<=10;n++)countOptions.push('<option value="'+n+'"'+(n===count?' selected':'')+'>'+n+' legs</option>');
   return '<div class="nba-best-slip-controls">'+
    '<label>Sport <select data-slip-sport><option value="NBA"'+(sport==='NBA'?' selected':'')+'>NBA</option><option value="NFL"'+(sport==='NFL'?' selected':'')+'>NFL</option></select></label>'+
    '<label>Games <select data-slip-game-mode><option value="all"'+(gameMode==='all'?' selected':'')+'>All games today</option><option value="chosen"'+(gameMode==='chosen'?' selected':'')+'>Only chosen games</option></select></label>'+
    '<label>Legs <select data-slip-count>'+countOptions.join('')+'</select></label>'+
    '<label>Risk amount ($) <input type="number" min="0.01" step="0.01" inputmode="decimal" data-slip-stake value="'+esc(stake)+'"></label>'+
    '</div>'+
    '<p class="muted">'+(loadingGames?'Loading games…':games.length?games.length+' upcoming '+esc(sport)+' game'+(games.length===1?'':'s')+' available today. Check the games to include when using only chosen games.':'')+'</p>'+
    gameRows+chosenHint+
    '<p><button type="button" data-slip-generate'+(pending?' disabled':'')+'>'+(pending?'Searching fresh lines…':'Find best slip')+'</button> '+
    '<button type="button" class="smallbtn" data-slip-refresh-games'+(loadingGames||pending?' disabled':'')+'>'+(games.length?'Refresh games':'Load today’s games')+'</button></p>'+
    '<p class="muted" role="status" aria-live="polite">'+(message?esc(message):sport==='NFL'
     ?'Fresh Hard Rock main lines only. NFL full-game legs are paused until the score model is closer, so NFL slips use player props only. NBA and NFL legs are never mixed.'
     :'Fresh Hard Rock main lines only. Player props and full-game spread, total and moneyline are searched together. NBA and NFL legs are never mixed.')+'</p>';
  }
  function render(){
   if(destroyed)return;
   host.innerHTML='<p class="warn"><strong>Uncalibrated research · not proven picks.</strong> Model chances and expected profit are estimates, not verified betting probabilities or a guaranteed edge. Confirm the exact Hard Rock price and availability in your app before placing a bet.</p>'+
    (sport==='NFL'?'<p class="warn" data-nfl-full-game-paused><strong>NFL full-game legs paused:</strong> '+esc(bestSlip.NFL_FULL_GAME_PAUSED_REASON)+' NFL slips use player props only.</p>':'')+
    renderControls()+renderResult(result);
  }
  function selectedIds(){
   if(gameMode==='all')return games.map(game=>game.id);
   return [...selectedGames].filter(id=>games.some(game=>game.id===id));
  }
  async function generate(){
   if(destroyed||pending)return null;
   const n=Number(count),amount=validStake(stake);
   if(!['NBA','NFL'].includes(sport)){result=bestSlip.generate({sport,count:n,stake:amount??0,now:now()});message=result.reason;render();return result;}
   if(!Number.isInteger(n)||n<2||n>10){result='Choose two to ten legs.';render();return null;}
   if(amount===null){result='Enter a risk amount greater than $0 and no more than $100,000.';render();return null;}
   if(typeof options.signedIn==='function'&&!options.signedIn()){
    result='Sign in with your simulator account to load fresh Hard Rock main lines. No public fallback odds are used.';message='';render();return null;
   }
   if(typeof options.getCandidates!=='function'){result='The shared '+sport+' simulation provider is unavailable.';render();return null;}
   const id=++operation,pendingSport=sport;pending=true;result='';message='Loading the shared '+pendingSport+' game simulation and fresh Hard Rock main lines…';render();
   try{
    let payload=null;
    if(!games.length||loadingGames){
     loadingGames=true;
     payload=await options.getCandidates({fresh:true,sport:pendingSport});
     if(destroyed||id!==operation||pendingSport!==sport)return null;
     loadingGames=false;
     if(!payload?.ready)throw Error(payload?.reason||'Fresh '+pendingSport+' research is unavailable.');
     applyPayloadGames(payload,now());
    }
    let ids=selectedIds();
    if(!ids.length)throw Error(gameMode==='chosen'?'Choose at least one today’s game to build a slip.':'No upcoming '+pendingSport+' games remain today (Eastern).');
    if(!payload){
     payload=await options.getCandidates({fresh:true,sport:pendingSport});
     if(destroyed||id!==operation||pendingSport!==sport)return null;
     if(!payload?.ready)throw Error(payload?.reason||'Fresh '+pendingSport+' research is unavailable.');
     applyPayloadGames(payload,now());
     ids=selectedIds();
    }
    if(!ids.length)throw Error('The selected games are no longer available. Refresh today’s games and choose again.');
    const selected=new Set(ids),gameMap=new Map(games.filter(game=>selected.has(game.id)).map(game=>[game.id,game]));
    if(typeof options.preparePropQuotes==='function')await options.preparePropQuotes(payload.candidates||[],pendingSport);
    if(destroyed||id!==operation||pendingSport!==sport)return null;
    const loader=options.loadGameMarket||((game,selectedSport)=>root.PropShopPrivateOdds?.loadGameMarket?.(selectedSport==='NFL'?'football_nfl':'basketball_nba',game)||null);
    const loaded=await Promise.all(ids.map(async gameId=>{
     if(pendingSport==='NFL')return null; // Full-game legs are paused; do not pull full-game quotes.
     const game=gameMap.get(gameId);if(!game)return null;
     try{return await loader(game,pendingSport);}catch(_){return null;}
    }));
    if(destroyed||id!==operation||pendingSport!==sport)return null;
    const gameQuotes={};for(let i=0;i<ids.length;i++)if(loaded[i])gameQuotes[ids[i]]=loaded[i];
    result=bestSlip.generate({sport:pendingSport,propCandidates:payload.candidates||[],gameOutcomes:payload.gameOutcomes||{},
     gameQuotes,getMainQuote:candidate=>options.getMainQuote?.(candidate)||null,gameIds:ids,count:n,stake:amount,now:now()});
    message='';
   }catch(error){if(destroyed||id!==operation||pendingSport!==sport)return null;result=error.message||'The cross-market slip could not be generated.';message='';}
   pending=false;render();return result;
  }
  function add(){
   if(destroyed||!result||typeof result!=='object'||!result.available||!options.quickSlip?.add)return false;
   for(const leg of result.legs){
    const legSport=leg.sport||result.sport||sport;
    options.quickSlip.add({sport:legSport,game:leg.game,gameId:leg.gameId,
     player:leg.legType==='prop'?leg.name:leg.selection,playerId:leg.legType==='prop'?leg.playerId:null,
     market:leg.marketLabel||leg.market,marketKey:leg.marketKey||leg.market,side:leg.side,line:leg.line,
     recommendationLine:leg.legType==='prop'?leg.line:null,recommendation:leg.selection,
     scenarioRate:leg.modelChance,americanOdds:leg.price,researchMethod:legSport==='NFL'?'nfl-cross-market-best-slip':'nba-cross-market-best-slip',
     parlayJointFrequency:result.jointWinProbability,parlaySize:result.legs.length,parlayType:'cross_market',
     lineOfferingConfirmed:true,
     notes:'Fresh Hard Rock main line at generation; verify current availability. Uncalibrated research, not a proven pick. Same-game legs use one shared simulation; separate games are assumed independent. Expected profit counts only all-leg wins; pushes and void legs are not credited.'});
   }
   message='Added '+result.legs.length+' legs to Quick Slip. Existing selections were retained.';
   render();return true;
  }
  function setSport(value){
   const next=value==='NFL'?'NFL':'NBA';
   if(next===sport)return;
   sport=next;games=[];selectedGames=new Set();result='';message='';render();
   loadGames();
  }
  function setGameMode(value){gameMode=value==='chosen'?'chosen':'all';render();}
  function setCount(value){const n=Number(value);if(!Number.isInteger(n)||n<2||n>10)return false;count=n;render();return true;}
  function setStake(value){stake=typeof value==='string'||typeof value==='number'?String(value):'';return true;}
  function toggleGame(value,checked){const id=String(value||'');if(checked)selectedGames.add(id);else selectedGames.delete(id);return true;}
  function applyPreset(preset={}){
   const ids=Array.isArray(preset.gameIds)?preset.gameIds.map(value=>String(value||'').trim()).filter(Boolean):[];
   sport=preset.sport==='NFL'?'NFL':'NBA';
   if(preset.gameMode==='all'||preset.gameMode==='chosen')gameMode=preset.gameMode;
   if(ids.length){gameMode='chosen';selectedGames=new Set(ids);}
   const n=Number(preset.count);if(Number.isInteger(n)&&n>=2&&n<=10)count=n;
   if(preset.stake!==undefined&&preset.stake!==null&&String(preset.stake).trim()!=='')stake=String(preset.stake);
   games=[];result='';message='';
   render();
   return getState();
  }
  async function openPreset(preset={}){
   applyPreset(preset);
   const ids=Array.isArray(preset.gameIds)?preset.gameIds.map(value=>String(value||'').trim()).filter(Boolean):[];
   if(!games.length||ids.some(id=>!games.some(game=>game.id===id)))await loadGames();
   if(selectedIds().length)return generate();
   render();return null;
  }
  function getState(){return {sport,gameMode,selectedGames:[...selectedGames],count,stake,games,pending,loadingGames,message,result};}
  function click(event){
   const button=event.target?.closest?.('button');if(!button)return;
   const d=button.dataset||{};
   if(Object.hasOwn(d,'slipGenerate'))generate();
   if(Object.hasOwn(d,'slipRefreshGames'))loadGames();
   if(Object.hasOwn(d,'slipAdd'))add();
  }
  function change(event){
   const target=event.target,d=target?.dataset||{};
   if(Object.hasOwn(d,'slipSport'))setSport(target.value);
   if(Object.hasOwn(d,'slipGameMode'))setGameMode(target.value);
   if(Object.hasOwn(d,'slipCount'))setCount(target.value);
   if(Object.hasOwn(d,'slipGame'))toggleGame(target.value,target.checked);
  }
  function input(event){
   const target=event.target,d=target?.dataset||{};
   if(Object.hasOwn(d,'slipStake'))setStake(target.value);
  }
  host.addEventListener?.('click',click);host.addEventListener?.('change',change);host.addEventListener?.('input',input);render();
  return {generate,loadGames,add,setSport,setGameMode,setCount,setStake,toggleGame,applyPreset,openPreset,getState,
   destroy(){destroyed=true;operation++;host.removeEventListener?.('click',click);host.removeEventListener?.('change',change);host.removeEventListener?.('input',input)}};
 }
 return {create};
});
