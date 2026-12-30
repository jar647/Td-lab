/* Compact NFL game-first recommendations. Shared selection lives in nfl_top_plays.js. */
(function(root,factory){
 const common=typeof module==='object'&&module.exports;
 const api=factory(common?require('./nfl_top_plays.js'):root.PropShopNFLTopPlays,common?require('./nfl_book_review.js'):root.PropShopNFLBookReview,common?require('./js/alt-line-cards.js'):root.PropShopAltCards);
 if(typeof module==='object'&&module.exports)module.exports=api;
 root.PropShopNFLTopPlaysUI=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(top,book,altCards){
 'use strict';
 const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const pair=p=>[String(p.team||''),String(p.opp||'')].sort().join('|');
 const fixturePair=g=>[String(g.home||''),String(g.away||'')].sort().join('|');
 const finite=value=>typeof value==='number'&&Number.isFinite(value);
 const side=row=>row.side==='under'?'under':'over';
 const label=(row,line)=>side(row)==='under'?'UNDER '+line:line+'+';
 const simulationPercent=rate=>finite(rate)&&rate>=0&&rate<=1?(100*rate).toFixed(1)+'%':null;
 function gameModels(result){
  if(result?.ready!==true)return [];
  return (Array.isArray(result.perGame)?result.perGame:result.fixture?[result]:[]).filter(game=>game?.ready===true&&game.fixture);
 }
 function bestSingles(result){
  return gameModels(result).flatMap(game=>top.select(game,'ALL',1).map(row=>({...row,fixture:game.fixture})))
   .sort((a,b)=>b.researchScore-a.researchScore||b.score-a.score||String(a.key).localeCompare(String(b.key)));
 }
 function create(options){
  const host=options.root,heading=options.heading,status=options.status;
  const now=options.now||Date.now,cache=new Map(),lines=new Map(),quotes=new Map(),displayedMain=new Map(),failed=new Set();
  let category='ALL',result=null,pending=null,currentKey='',inputKey='',lastRecords=null,generation=0,timer=null,destroyed=false;
  const setTimer=options.setTimeout||setTimeout,clearTimer=options.clearTimeout||clearTimeout;
  function inputs(){
   const state=options.getState(),selected=options.getGame()||'ALL';
   const fixtures=Array.isArray(state.fixtures)?state.fixtures:[];
   const fixture=fixtures.find(g=>fixturePair(g)===selected);
   return {state,selected,fixture,buildOptions:{now:now(),fixtures,feedGeneratedAt:state.feedGeneratedAt,
    fixturesGeneratedAt:state.fixturesGeneratedAt,excluded:state.excluded,mainOnly:typeof options.getMainQuote==='function'}};
  }
  const fixtureId=g=>String(g?.game_id??g?.id??'');
  function snapshot(){
   const x=inputs();
   return x.selected==='ALL'?top.slate(x.state.records,x.state.fixtures,cache,x.buildOptions):
    top.build(x.state.records,x.fixture,cache.get(fixtureId(x.fixture))||null,x.buildOptions);
  }
  function sourceSignature(x){
   const excluded=(x.state.records||[]).filter(r=>typeof x.state.excluded==='function'&&x.state.excluded(r)).map(r=>String(r.player_id||r.player)).sort();
   return JSON.stringify([x.state.feedGeneratedAt,x.state.fixturesGeneratedAt,x.state.fixtures,excluded,(x.state.fixtures||[]).map(g=>options.describeWeather?.(g,null,now()))]);
  }
  function cancel(){if(pending){for(const worker of pending.active.values())worker.terminate();pending.resolve(null);pending=null}generation++}
  function schedule(){
   if(timer)clearTimer(timer);
   if(destroyed||!result?.ready)return;
   const games=result.games||[result.fixture],kickoff=Math.min(...games.map(g=>Date.parse(g?.kickoff_at||'')).filter(t=>Number.isFinite(t)&&t>now()));
   timer=setTimer(()=>{failed.clear();return refresh()},Math.max(1,Math.min(30000,kickoff-now()+1)));
   timer?.unref?.();
  }
  function mainChoice(row,fixture){
   const q=options.getMainQuote?.(row,fixture);
   if(row.market==='anytime_td')return {line:null,quote:q||null,hits:row.hits,sample:row.sample,scenarioRate:null};
   if(row.market==='passTDs'){
    const actual=(row.p.last5GameStats||[]).filter(g=>g&&g.didNotPlay!==true&&g.played!==false&&finite(g.passTDs)).map(g=>g.passTDs);
    const valid=q&&q.line_type==='main'&&finite(q.line);
    if(!valid)return {line:null,quote:null,hits:null,sample:actual.length,scenarioRate:null,pushRate:null,blockedReason:null};
    const simulation=cache.get(fixtureId(fixture));
    if(!simulation)return {line:q.line,quote:q,hits:null,sample:actual.length,scenarioRate:null,pushRate:null,blockedReason:'Passing-TD simulation is not loaded for this game.'};
    const settlement=simulation.settlements?.find(r=>String(r.id)===String(row.p.player_id)&&r.market==='passTDs');
    const exact=book.settleLine(settlement,q.line,'over');
    const blocked=simulation?.unavailableMarkets?.find(m=>String(m.id)===String(row.p.player_id)&&m.market==='passTDs');
    return {line:q.line,quote:q,hits:actual.filter(v=>v>q.line).length,sample:actual.length,
     scenarioRate:exact?.winRate??null,pushRate:exact?.pushRate??null,blockedReason:blocked?.reason||null};
   }
   if(!q||q.line_type!=='main'||!finite(q.line))return {line:null,quote:null};
   const matches=cache.get(fixtureId(fixture))?.settlements?.filter(r=>String(r.id)===String(row.p.player_id)&&r.market===row.market)||[];
   const settlement=matches.length===1?matches[0]:null;
   const exact=book.settleLine(settlement,q.line,side(row));
   const actual=(row.p.last5GameStats||[]).filter(g=>g&&g.didNotPlay!==true&&g.played!==false&&finite(g[row.market])).map(g=>g[row.market]);
   return {line:q.line,quote:q,hits:actual.filter(v=>side(row)==='under'?v<q.line:v>q.line).length,sample:actual.length,scenarioRate:exact?.winRate??null,pushRate:exact?.pushRate??null,modeledMean:exact&&exact.count>0?settlement.bins.reduce((sum,[v,count])=>sum+v*count,0)/exact.count:null};
  }
  function displayLine(row,alt){
   return options.getMainQuote?(finite(alt.line)?side(row).toUpperCase()+' '+alt.line:side(row).toUpperCase()):label(row,alt.line);
  }
  function chosen(row){
   if(options.getMainQuote)return mainChoice(row,row.fixture||result?.fixture);
   const value=lines.get(row.key),alternatives=row.alternatives||[];
   if(value===undefined&&row.market!=='anytime_td'&&row.market!=='passTDs'&&typeof window!=='undefined'){
    const fixture=row.fixture||result?.fixture;
    const best=window.PropShopValue?.bestOffer(alternatives,alt=>{
     const q=options.getLiveQuote?.(row,alt,fixture);
     return q?{q,v:options.reviewLiveQuote?.(row,alt,fixture,q)}:null;
    });
    if(best)return best.line;
   }
   return alternatives.find(a=>Number(a.line)===value)||alternatives.find(a=>Number(a.line)===Number(row.line))||
    {line:row.line,hits:row.hits,sample:row.sample,scenarioRate:row.scenarioRate};
  }
  function rowsFor(current){
   if(!options.getMainQuote||category==='TD')return category==='ALL'?(current?.fixture?top.select({...current,candidates:(current.candidates||[]).filter(c=>['at_least','under'].includes(c.side))},'ALL',3):bestSingles(current)):top.select(current,category);
   const selectReviewed=(game,limit)=>{
    const candidates=(game?.candidates||[]).filter(c=>category!=='ALL'||['at_least','under'].includes(c.side));
    const positive=candidates.filter(c=>{const fixture=c.fixture||game.fixture;return fixture&&mainReview(c,mainChoice(c,fixture),fixture).allowed});
    const selected=top.select({...game,candidates:positive},category,limit);
    return selected.length?selected:top.select({...game,candidates},category,limit);
   };
   if(category==='ALL'&&!current?.fixture)return gameModels(current).flatMap(game=>selectReviewed(game,1).map(row=>({...row,fixture:game.fixture}))).sort((a,b)=>b.researchScore-a.researchScore||b.score-a.score);
   return selectReviewed(current,category==='ALL'?3:undefined);
  }
  function mainReview(row,alt,fixture){
   if(!options.getMainQuote||row.market==='anytime_td')return {allowed:true,label:'MATCHUP RESEARCH'};
   if(quoteState(row,fixture).status!=='fresh'||!alt.quote)return {allowed:false,label:'HOLD · main quote unavailable'};
   if(!finite(alt.scenarioRate))return {allowed:false,label:'HOLD · exact-line simulation unavailable'};
   const value=options.reviewLiveQuote?.(row,alt,fixture,alt.quote);
   if(!finite(value?.estimatedEv)||!finite(value?.probabilityEdge))return {allowed:false,label:'HOLD · exact-line value unavailable'};
   if(value.estimatedEv<=0||value.probabilityEdge<=0)return {allowed:false,label:'PASS · non-positive estimated value'};
   if(value.marketStressRequired&&!value.marketStressPass)return {allowed:false,label:value.marketStressStatus==='MISSING_PAIRED_MAIN'?'HOLD · matching opposite main price unavailable':'PASS · estimated edge fails market stress'};
   if(row.mainResearch){
    const threshold=side(row)==='under'?alt.line:Math.floor(alt.line)+1;
    const floor=top.mainFloor(row.market,side(row));
    // Keep the former OVER/UNDER numerical gates, but evaluate the book's
    // actual line instead of requiring some unrelated ladder rung to pass.
    const frequencyOK=side(row)==='under'?alt.scenarioRate>=.5&&alt.scenarioRate<=.75:alt.scenarioRate>=.57;
    if(!finite(floor)||threshold<floor||!frequencyOK||!finite(alt.modeledMean)||alt.modeledMean<=0||side(row)!=='under'&&threshold>alt.modeledMean*1.04)return {allowed:false,label:'PASS · exact line fails simulation rules'};
   }
   return {allowed:true,label:'PRICE-SCREENED RESEARCH · uncalibrated'};
  }
  function selectionReasons(row,alt){
   if(options.getMainQuote)return (row.reasons||[]).filter(reason=>!(/alternate|scenario frequency|^Cleared/i.test(reason)));
   if(row.market==='anytime_td')return row.reasons||[];
   const percent=simulationPercent(alt.scenarioRate);
   return (row.reasons||[]).map(reason=>/^Game-first scenario frequency:/.test(reason)?
    (percent===null?'Simulated frequency unavailable for this line.':'Game-first scenario frequency: '+percent+' at '+label(row,alt.line)+' (UNCALIBRATED).'):
    /^Cleared /.test(reason)&&finite(alt.hits)&&finite(alt.sample)?'Cleared '+label(row,alt.line)+' in '+alt.hits+' of the last '+alt.sample+' recorded games.':reason);
  }
  function bookResult(row){
   const quote=quotes.get(row.key)||{line:'',odds:''};
   if(!String(quote.line).trim()&&!String(quote.odds).trim())return 'Enter the book’s '+side(row).toUpperCase()+' line and American odds to compare the price.';
   const fixture=row.fixture||result.fixture;
   const settlement=cache.get(fixtureId(fixture))?.settlements?.find(s=>s.id===String(row.p.player_id)&&s.market===row.market);
   const review=book.evaluate({settlement,line:quote.line,odds:quote.odds,side:side(row)});
   if(review.status==='invalid-line')return 'Enter a valid whole or half-point '+side(row).toUpperCase()+' line, such as 49.5.';
   if(review.status==='invalid-odds')return 'Enter American odds such as -110 or +150.';
   if(review.status!=='ready')return 'Simulation unavailable for this book line.';
   const resolved=review.resolvedWinRate;
   const difference=resolved===null?null:100*(resolved-review.implied);
   const comparison=difference===null?'Every simulated outcome pushes; there is no win-rate comparison.':
    'Model is '+Math.abs(difference).toFixed(1)+' percentage points '+(difference>=0?'above':'below')+' the price requirement.';
   return '<strong>'+side(row).toUpperCase()+' '+esc(quote.line)+' '+esc(row.d.label)+': '+simulationPercent(review.winRate)+' simulated wins</strong>'+
    '<br>Losses '+simulationPercent(review.lossRate)+' · Pushes '+simulationPercent(review.pushRate)+
    '<br>Wins needed at '+esc(review.american>0?'+'+review.american:review.american)+': '+simulationPercent(review.implied)+' of bets that settle'+
    (resolved===null?'':'<br>Model wins excluding pushes: '+simulationPercent(resolved))+
    '<br>'+comparison+'<br><span class="muted">Uncalibrated comparison; this does not establish a betting edge.</span>';
  }
  function bookSection(row){
   if(row.market==='anytime_td'||row.market==='passTDs')return '';
   const quote=quotes.get(row.key)||{line:'',odds:''};
   return '<details class="nfl-top-book-review" aria-label="Book price comparison for '+esc(row.p.player)+'"><summary>Optional sportsbook comparison</summary><h4>Compare your book</h4>'+
    '<div class="grid"><label>Book '+side(row).toUpperCase()+' line<input type="number" inputmode="decimal" min="0" max="10000" step="0.5" placeholder="49.5" data-book-line="'+esc(row.key)+'" aria-label="Book '+side(row).toUpperCase()+' line for '+esc(row.p.player)+'" value="'+esc(quote.line)+'"></label>'+
    '<label>American odds<input type="text" inputmode="text" placeholder="-110 or +150" data-book-odds="'+esc(row.key)+'" aria-label="American odds for '+esc(row.p.player)+'" value="'+esc(quote.odds)+'"></label></div>'+
    '<p class="statsline" data-book-result="'+esc(row.key)+'" aria-live="polite">'+bookResult(row)+'</p>'+
    '<details class="nfl-top-evidence"><summary>How this comparison works</summary><p>A strict OVER wins above the line; a strict UNDER wins below it. Equality pushes on a whole-number book line. A 50+ milestone includes 50. Simulated yardage totals are rounded down to whole yards for this comparison. Your entered price does not change the matchup score or saved recommendation.</p></details></details>';
  }
  function quoteState(row,fixture){
   if(options.getMainQuoteState)return options.getMainQuoteState(row,fixture)||{status:'missing'};
   return options.getMainQuote?.(row,fixture)?{status:'fresh'}:{status:'missing'};
  }
  function ageText(state){
   const minutes=state?.ageMinutes;
   if(!Number.isFinite(minutes))return null;
   return minutes>=1?minutes+' minute'+(minutes===1?'':'s'):'less than 1 minute';
  }
  function mainPriceText(state){
   if(state?.status==='signed_out')return 'Sign in to see saved Hard Rock prices.';
   if(state?.status==='stale'){
    const age=ageText(state);
    return age?'Saved Hard Rock price is '+age+' old.':'Saved Hard Rock price is out of date.';
   }
   if(state?.status==='ambiguous')return 'No single matching Hard Rock main line.';
   return 'No matching Hard Rock main line.';
  }
  function mainNote(state){
   if(state?.status==='signed_out')return 'Hard Rock prices need a signed-in session. Sign in to check the price and add this pick.';
   if(state?.status==='stale'){
    const age=ageText(state);
    return (age?'The saved Hard Rock price is '+age+' old, so it is out of date.':'The saved Hard Rock price is out of date.')+' This pick cannot be added yet.';
   }
   if(state?.status==='ambiguous')return 'More than one Hard Rock main line matched this pick, so it cannot be added yet. Refresh top plays and try again.';
   return 'No matching Hard Rock main line for this pick right now. This pick cannot be added yet.';
  }
  function liveText(row,alt,fixture){
   if(options.getMainQuote){
    const state=quoteState(row,fixture);
    if(state.status!=='fresh'||!alt.quote)return mainPriceText(state);
   }
   const q=options.getMainQuote?alt.quote:options.getLiveQuote?.(row,alt,fixture);
   if(!q)return 'Hard Rock: no fresh quote for this exact selection.';
   const price=q.american_odds>0?'+'+q.american_odds:String(q.american_odds);
   const v=options.reviewLiveQuote?.(row,alt,fixture,q);
   const be=Number.isFinite(v?.breakEven)?' · '+(100*v.breakEven).toFixed(1)+'% break-even':'';
   const ev=Number.isFinite(v?.estimatedEv)?' · model EV '+(v.estimatedEv>0?'+':'')+(100*v.estimatedEv).toFixed(1)+'% (uncalibrated research)':'';
   const stress=v?.marketStressRequired?(Number.isFinite(v.marketStressEv)&&Number.isFinite(v.marketNoVigProbability)?' · no-vig '+(100*v.marketNoVigProbability).toFixed(1)+'% · market-stressed EV '+(100*v.marketStressEv).toFixed(1)+'% (research only)':' · opposite main price unavailable'):'';
   return 'Hard Rock: '+q.display_selection+' '+price+be+ev+stress;
  }
  function refreshPrices(){
   if(!result)return;
   if(options.getMainQuote||typeof window!=='undefined'&&window.PropShopValue&&!host.contains?.(host.ownerDocument?.activeElement)){
    render(!!pending,'',true);return;
   }
   const map=new Map(rowsFor(result).map(row=>[row.key,row]));
   for(const node of host.querySelectorAll?.('[data-nfl-live-price]')||[]){
    const row=map.get(node.dataset.nflLivePrice);
    if(row)node.textContent=liveText(row,chosen(row),row.fixture||result?.fixture);
   }
  }
  function card(row,index){
   const p=row.p,alt=chosen(row),isTD=row.market==='anytime_td',projectionOnly=row.market==='passTDs',noSim=isTD;
   const fixture=row.fixture||result.fixture;
   const state=options.getMainQuote?quoteState(row,fixture):null;
   const quoteUnavailable=!!options.getMainQuote&&(state.status!=='fresh'||!alt.quote);
   const review=mainReview(row,alt,fixture);
   const mainNoteHTML=quoteUnavailable?'<p class="notice" data-nfl-main-note>'+esc(mainNote(state))+'</p>':'';
   if(options.getMainQuote)displayedMain.set(row.key,{line:alt.line,odds:alt.quote?.american_odds});
   const weather=options.describeWeather?.(fixture,row.market,now());
   const input=inputs(),research=options.getMainQuote||noSim||projectionOnly||side(row)==='under'?null:altCards.nfl(row,cache.get(fixtureId(fixture))?.settlements?.find(r=>r.id===String(p.player_id)&&r.market===row.market),{now:now(),sourceUpdatedAt:input.state.feedGeneratedAt,startsAt:fixture?.kickoff_at,maxAgeMs:48*3600000,injuryUnresolved:/OUT|DOUBTFUL|QUESTIONABLE|DNP/.test(String(p.injuryReportStatus)+' '+String(p.injuryPracticeStatus)+' '+String(p.availability))});
   const researchHTML=research?'<p class="muted">Strict OVER '+(alt.line-.5)+' equals '+alt.line+'+ on whole-number results.</p>'+altCards.html(research,{line:alt.line-.5,historyGames:alt.sample,caveats:row.risks||[]}):'';
   const line=isTD?'Anytime rushing / receiving TD':displayLine(row,alt)+' '+row.d.label;
   const usage=(row.reasons||[]).find(s=>/^Workload:/.test(s));
   const evidence=row.opponentContext;
   const opposing=evidence?p.opp+' allows '+Number(evidence.value).toFixed(1)+' '+(isTD?'TDs':row.d.label)+' per game vs '+p.pos:
    (row.reasons||[]).find(s=>/Opponent|opponent/.test(s));
   const recent=finite(alt.hits)&&finite(alt.sample)&&alt.sample>0?'Recent clears '+alt.hits+'/'+alt.sample:'Recent sample unavailable';
   const held=!isTD&&/OUT|DOUBTFUL|QUESTIONABLE|DNP/.test(String(p.injuryReportStatus)+' '+String(p.injuryPracticeStatus)+' '+String(p.availability));
   const questionable=String(p.availability).toUpperCase()==='QUESTIONABLE'||String(p.injuryReportStatus).toUpperCase()==='QUESTIONABLE';
   const alternatives=!options.getMainQuote&&!noSim&&(row.alternatives||[]).length>1?'<label class="nfl-top-line-label">Alternate line<select data-top-line="'+esc(row.key)+'" aria-label="Alternate line for '+esc(p.player)+'">'+
    row.alternatives.map(a=>'<option value="'+a.line+'"'+(Number(a.line)===Number(alt.line)?' selected':'')+'>'+label(row,a.line)+' '+esc(row.d.label)+' · '+(simulationPercent(a.scenarioRate)===null?'Simulation unavailable':simulationPercent(a.scenarioRate)+' simulated')+'</option>').join('')+'</select></label>':'';
   const percent=simulationPercent(alt.scenarioRate);
   const blockedReason=projectionOnly?alt.blockedReason:null;
   const simulationHTML=projectionOnly?
    '<p class="statsline nfl-top-simulation"'+(percent!==null?' data-scenario-rate="'+alt.scenarioRate+'" aria-live="polite"':'')+'><strong>Projection: '+(finite(row.projection)?row.projection.toFixed(2):'unavailable')+' passing touchdowns.</strong> '+
    (percent!==null?'At '+esc(displayLine(row,alt))+': '+percent+' simulated hit frequency.':' '+(blockedReason?'Passing-TD leg blocked: '+esc(blockedReason):'No fresh Hard Rock main line for a simulated passing-TD chance.'))+
    '<br><span class="muted">'+(percent!==null?'Uncalibrated model frequency. Same-game legs use the shared game draw.':'No passing-TD percentage is shown.')+'</span></p>':
    percent===null?'<p class="statsline nfl-top-simulation">Simulation unavailable for this line.</p>':
    '<p class="statsline nfl-top-simulation" data-scenario-rate="'+alt.scenarioRate+'" aria-live="polite"><strong>At '+displayLine(row,alt)+': '+percent+' simulated hit frequency</strong><br><span class="muted">Uncalibrated model frequency.</span></p>';
   const simulated=isTD?'':simulationHTML;
   const components=row.rating,performance=components?.performanceScore??(finite(components?.offense)?Math.round(100*components.offense):null),defense=components?.opponentScore??(finite(components?.defense)?Math.round(100*components.defense):null);
   const breakdown=components?.points?'<p>Defense '+components.points.defense.toFixed(1)+'/35 · Exploit ability '+components.points.ability.toFixed(1)+'/30 · Workload '+components.points.workload.toFixed(1)+'/20 · Game context '+components.points.context.toFixed(1)+'/15</p><p>'+esc(components.rankBasis)+' · Hit frequencies do not contribute to this score.</p>':finite(performance)&&finite(defense)?'<p>Player performance / usage '+performance+'/100 · Opponent vs '+esc(p.pos)+' '+defense+'/100</p>':'';
   const source=p.depthChart?.source,link=typeof source==='string'&&/^https:\/\//i.test(source)?'<p><a href="'+esc(source)+'" target="_blank" rel="noopener noreferrer">Depth-chart source</a></p>':'';
   return '<article class="matchrow nfl-top-play" data-play-key="'+esc(row.key)+'" data-game-id="'+esc(fixtureId(fixture))+'" data-player-id="'+esc(p.player_id)+'" data-score="'+row.researchScore+'">'+
    '<div class="row"><span class="pill">'+(options.getMainQuote?esc(review.label):category==='ALL'&&!result?.fixture||index===0?'BEST SINGLE':'#'+(index+1))+'</span><strong class="score mono nfl-top-score">'+row.researchScore+'<small>/100</small></strong></div>'+
    '<h3>'+esc(p.player)+' <span class="pill">'+esc(p.team)+' · '+esc(p.pos)+'</span></h3>'+
    (fixture?'<p class="statsline nfl-top-matchup">'+esc(fixture.away+' @ '+fixture.home)+'</p>':'')+
    (weather?'<p class="statsline nfl-prop-weather">'+esc(weather)+'</p>':'')+
    (questionable?'<p class="notice">QUESTIONABLE · verify the official active list</p>':'')+'<p class="nfl-top-selection">'+esc(line)+'</p>'+
    '<div class="bar"><div style="width:'+row.researchScore+'%"></div></div><p class="statsline">'+esc(opposing||'Opponent evidence requires review.')+'</p><p class="statsline opponent-defense-rank"><strong>'+esc(evidence?.defensiveRankLabel||'Defensive rank unavailable')+'</strong></p>'+
    (usage?'<p class="statsline">'+esc(usage)+'</p>':'')+'<p class="statsline">'+esc(recent)+'</p>'+alternatives+simulated+(options.getLiveQuote?'<p class="statsline" data-nfl-live-price="'+esc(row.key)+'">'+esc(liveText(row,alt,fixture))+'</p>':'')+mainNoteHTML+researchHTML+(options.getMainQuote?'':bookSection(row))+
    '<button type="button" class="primary nfl-top-add" data-top-add="'+esc(row.key)+'"'+((held||quoteUnavailable||!review.allowed||(options.getMainQuote&&!noSim&&!finite(alt.scenarioRate)))?' disabled':'')+'>＋ Add '+(noSim?'to':options.getMainQuote?'to':label(row,alt.line)+' to')+' Quick Slip</button>'+
    '<details class="nfl-top-evidence"><summary>Why this play?</summary>'+breakdown+
    selectionReasons(row,alt).map(s=>'<p>'+esc(s)+'</p>').join('')+'<p>'+esc(row.roleLabel||'Game-day starting status requires confirmation.')+'</p>'+
    (row.risks||[]).map(s=>'<p class="notice">'+esc(s)+'</p>').join('')+link+'</details></article>';
  }
  function render(loading=false,error='',priceOnly=false){
   const active=host.ownerDocument?.activeElement;
   const focus=active?.dataset?.bookLine?{field:'bookLine',key:active.dataset.bookLine}:active?.dataset?.bookOdds?{field:'bookOdds',key:active.dataset.bookOdds}:null;
   const caret=focus&&typeof active.selectionStart==='number'?{start:active.selectionStart,end:active.selectionEnd}:null;
   const labels={ALL:'Best single from each game',PASS:'Best passing plays',PTD:'Best passing TD plays',RUSH:'Best rushing plays',RUSHREC:'Best rushing + receiving plays',REC:'Best receiving plays',CATCH:'Best reception plays',TD:'Top 10 anytime TD scorers'};
   if(heading)heading.textContent=(category==='ALL'&&result?.fixture?'Top three OVER/UNDER matchup plays':labels[category])+' · '+(result?.fixture?result.fixture.away+' @ '+result.fixture.home:'All games');
   if(options.getMainQuote&&heading)heading.textContent='Matchup research · '+(result?.fixture?result.fixture.away+' @ '+result.fixture.home:'All games');
   if(options.description&&options.getMainQuote)options.description.textContent='Matchup-ranked research · 60/100 minimum. Exact main-line value is checked separately; PASS and HOLD cannot be added.';
   else if(options.description)options.description.textContent=category==='ALL'?(result?.fixture?'Top three distinct OVER/UNDER matchup plays · 60/100 minimum.':'One Best Single per game · 60/100 minimum.'):'Best plays in each category · 60/100 minimum.';
   const rows=loading&&!['TD','PTD'].includes(category)?[]:rowsFor(result);
   if(options.getMainQuote)displayedMain.clear();
   const passes=category==='ALL'&&!loading?gameModels(result).filter(game=>!top.select(game,'ALL',1).length):[];
   const passHTML=passes.map(game=>'<section class="matchrow nfl-top-pass" data-game-id="'+esc(fixtureId(game.fixture))+'"><h3>'+esc(game.fixture.away+' @ '+game.fixture.home)+'</h3><p class="notice">PASS · '+esc(game.reason||'No supported play meets the 60/100 minimum and availability requirements.')+'</p></section>').join('');
   host.innerHTML=rows.length||passes.length?rows.map(card).join('')+passHTML:'<p class="'+(loading?'muted':'notice')+'">'+esc(loading?'Finding the best plays across '+(result?.fixture?'this matchup':'all games')+'…':'PASS · '+(result?.reason||'No supported plays meet the 60/100 minimum in this category.'))+'</p>';
   if(focus){const replacement=Array.from(host.querySelectorAll?.('input')||[]).find(node=>node.dataset[focus.field]===focus.key);replacement?.focus({preventScroll:true});if(caret)replacement?.setSelectionRange(caret.start,caret.end)}
   const games=result?.games||(result?.ready?[result.fixture]:[]),completed=games.filter(g=>cache.has(fixtureId(g))||failed.has(fixtureId(g))).length;
   const unavailable=games.filter(g=>failed.has(fixtureId(g))).length;
   const coverage=category==='ALL'&&!result?.fixture?rows.length+' best '+(rows.length===1?'single':'singles')+' · '+games.length+' '+(games.length===1?'game':'games')+(passes.length?' · '+passes.length+' PASS':''):rows.length+' qualifying '+(rows.length===1?'play':'plays');
   if(status)status.textContent=options.getMainQuote&&!loading?rows.length+' matchup research records · PASS and HOLD are not picks.':loading&&!['TD','PTD'].includes(category)?'Analyzing '+completed+' of '+games.length+' games for the best plays…':
    error?(rows.length?'Showing supported TD research. ':'')+error:coverage+
    (unavailable?' · '+unavailable+' game simulation'+(unavailable===1?'':'s')+' unavailable':'')+' · Matchup scores, not win probabilities. Verify player status and sportsbook lines.';
   if(!priceOnly){
    options.requestLiveQuotes?.(options.getMainQuote?gameModels(result).map(game=>game.fixture):rows.map(row=>row.fixture||result?.fixture).filter(Boolean));
    options.onUpdate?.();
   }
  }
  function refresh(){
   if(destroyed)return Promise.resolve(null);
   const x=inputs();
   const sourceKey=sourceSignature(x);
   if(lastRecords!==x.state.records||sourceKey!==inputKey){cancel();cache.clear();failed.clear();lines.clear();quotes.clear();currentKey='';inputKey=sourceKey;lastRecords=x.state.records}
   const key=x.selected;
   if(key!==currentKey){cancel();lines.clear();currentKey=key}
   result=snapshot();
   if(!result.ready){quotes.clear();cancel();render();schedule();return Promise.resolve(result)}
   if(pending){render(true);return pending.promise}
   const games=result.games||[result.fixture],queue=games.filter(g=>!cache.has(fixtureId(g))&&!failed.has(fixtureId(g)));
   if(!queue.length){render();schedule();return Promise.resolve(result)}
   const token=generation;
   let resolve;const promise=new Promise(r=>{resolve=r});
   const batch={resolve,promise,active:new Map(),queue};pending=batch;render(true);
   function pump(){
    if(destroyed||token!==generation||pending!==batch)return;
    while(batch.active.size<2&&batch.queue.length){
     const game=batch.queue.shift(),id=fixtureId(game),gameKey=fixturePair(game);
     let worker;
     try{worker=options.workerFactory()}catch{failed.add(id);continue}
     batch.active.set(id,worker);
     let finished=false;
     function finish(simulation){
      if(finished)return;finished=true;
      worker.terminate();
      if(destroyed||token!==generation||pending!==batch)return;
      batch.active.delete(id);
      if(simulation&&Array.isArray(simulation.markets))cache.set(id,simulation);else failed.add(id);
      result=snapshot();render(true);pump();
     }
     worker.onmessage=e=>finish(e.data?.result||null);worker.onerror=()=>finish(null);
     const players=x.state.records.filter(r=>r.market==='ATD'&&pair(r)===gameKey&&
      !(typeof x.state.excluded==='function'&&x.state.excluded(r)));
     const passingTdOutcomes=[...new Map(players.filter(p=>p.pos==='QB').map(p=>[String(p.player_id),{id:String(p.player_id),market:'passTDs'}])).values()];
     try{worker.postMessage({players,count:10000,seed:982451653,selected:[],options:{collectSettlements:true,collectPlayerOutcomes:passingTdOutcomes,optionalPlayerOutcomes:true,weatherFixture:game,weatherNow:now()},requestId:token})}
     catch{finish(null)}
    }
    if(!batch.active.size&&!batch.queue.length&&pending===batch){pending=null;result=snapshot();render();schedule();resolve(result)}
   }
   pump();
   return promise;
  }
  function setCategory(value){category=['PASS','PTD','RUSH','RUSHREC','REC','CATCH','TD'].includes(value)?value:'ALL';return refresh()}
  function getBuilderState(){
   const x=inputs(),current=lastRecords===x.state.records&&sourceSignature(x)===inputKey?snapshot():null;
   return {ready:!!current?.ready&&!pending,tdReady:!!current?.ready,reason:pending?'Finish analyzing the board before generating a ticket.':current?.reason||'Current matchup data is unavailable.',
    signature:inputKey+'|'+x.selected,candidates:(current?.candidates||[]).map(c=>({...c,fixture:c.fixture||current.fixture})),
    offeredCandidates:(current?.parlayCandidates||[]).map(c=>({...c,fixture:c.fixture||current.fixture})),
    fixtures:current?.games||(current?.fixture?[current.fixture]:[]),
    records:(x.state.records||[]).filter(r=>!(typeof x.state.excluded==='function'&&x.state.excluded(r))),
    simulations:cache,quotes:Object.fromEntries([...quotes].map(([key,value])=>[key,{...value}]))};
  }
  function setLine(key,value){
   if(options.getMainQuote)return false;
   const x=inputs();
   if(lastRecords!==x.state.records||sourceSignature(x)!==inputKey){refresh();return false}
   const fresh=snapshot(),row=pending&&category!=='TD'?null:rowsFor(fresh).find(r=>r.key===key),line=Number(value);
   if(!row||!Number.isFinite(line)||!(row.alternatives||[]).some(a=>a.line===line))return false;
   result=fresh;lines.set(key,line);render(!!pending);return true;
  }
  function setBookQuote(key,values){
   if(options.getMainQuote)return false;
   const x=inputs();
   if(lastRecords!==x.state.records||sourceSignature(x)!==inputKey){refresh();return false}
   const fresh=snapshot(),row=rowsFor(fresh).find(r=>r.key===key);
   if(!row||row.market==='anytime_td'||pending){result=fresh;render(!!pending);return false}
   const quote=quotes.get(key)||{line:'',odds:''};
   for(const field of ['line','odds'])if(Object.hasOwn(values||{},field)){
    const value=values[field];quote[field]=typeof value==='string'||typeof value==='number'?String(value):'';
   }
   quotes.set(key,quote);result=fresh;
   for(const node of host.querySelectorAll?.('[data-book-line],[data-book-odds]')||[]){
    const value=node.dataset.bookLine===key?quote.line:node.dataset.bookOdds===key?quote.odds:null;
    if(value!==null&&node.value!==value)node.value=value;
   }
   const target=Array.from(host.querySelectorAll?.('[data-book-result]')||[]).find(node=>node.dataset.bookResult===key);
   if(target)target.innerHTML=bookResult(row);else render(!!pending);
   options.onUpdate?.();
   return true;
  }
  function add(key){
   const x=inputs();
   if(lastRecords!==x.state.records||sourceSignature(x)!==inputKey){refresh();return false}
   const fresh=snapshot();
   const row=pending&&!['TD','PTD'].includes(category)?null:rowsFor(fresh).find(r=>r.key===key);
   if(!row){result=fresh;render(!!pending);return false}
   const alt=chosen(row),td=row.market==='anytime_td',projectionOnly=row.market==='passTDs',noSim=td;
   const displayed=displayedMain.get(row.key);if(options.getMainQuote&&(!displayed||displayed.line!==alt.line||displayed.odds!==alt.quote?.american_odds)){result=fresh;render(!!pending);return false;}
   if(!td&&/OUT|DOUBTFUL|QUESTIONABLE|DNP/.test(String(row.p.injuryReportStatus)+' '+String(row.p.injuryPracticeStatus)+' '+String(row.p.availability)))return false;
   if(options.getMainQuote?(!alt.quote||(!noSim&&!finite(alt.scenarioRate))):(!td&&!(row.alternatives||[]).some(a=>a.line===alt.line)))return false;
   const fixture=row.fixture||fresh.fixture;if(!fixture||!mainReview(row,alt,fixture).allowed)return false;
   options.quickSlip.add({sport:'NFL',game:fixture.away+' @ '+fixture.home,gameId:fixture.game_id??fixture.id,
    player:row.p.player,team:row.p.team,opponent:row.p.opp,market:row.d.label,marketKey:row.market,
    side:td?'winner':options.getMainQuote?side(row):side(row)==='under'?'under':'at_least',recommendationLine:td?null:alt.line,line:td?null:alt.line,
    recommendation:td?'Anytime rushing / receiving TD':displayLine(row,alt)+' '+row.d.label,
    researchScore:row.researchScore,sampleHits:alt.hits??null,sampleSize:alt.sample??null,
    scenarioRate:noSim?null:alt.scenarioRate,researchMethod:td?'anytime-td':projectionOnly?'passing-td-simulation':side(row)==='under'?'unpriced-under-alt-v1':'unpriced-over-alt-v1',matchupConfidence:row.researchScore,probabilityCalibrated:false,sourceUpdatedAt:x.state.feedGeneratedAt,startsAt:fixture.kickoff_at,playerId:String(row.p.player_id),sportsbookAvailable:options.getMainQuote?true:null,notes:selectionReasons(row,alt).join(' ')});
   if(status)status.textContent='Added '+row.p.player+' to Quick Slip.';
   return true;
  }
  const click=e=>{const button=e.target.closest?.('[data-top-add]');if(button&&add(button.dataset.topAdd))button.textContent='Added ✓'};
  const change=e=>{if(e.target.dataset.topLine)setLine(e.target.dataset.topLine,e.target.value)};
  const input=e=>{if(e.target.dataset.bookLine)setBookQuote(e.target.dataset.bookLine,{line:e.target.value});if(e.target.dataset.bookOdds)setBookQuote(e.target.dataset.bookOdds,{odds:e.target.value})};
  host.addEventListener('click',click);host.addEventListener('change',change);host.addEventListener('input',input);
  return {refresh,refreshPrices,setCategory,setLine,setBookQuote,getBuilderState,add,getResult:()=>result,destroy(){destroyed=true;cancel();if(timer)clearTimer(timer);host.removeEventListener('click',click);host.removeEventListener('change',change);host.removeEventListener('input',input)}};
 }
 return {create,simulationPercent,bestSingles};
});

