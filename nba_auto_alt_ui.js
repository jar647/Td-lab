/* Automatic NBA OVER alternatives on the existing shared-simulation provider. */
(function(root,factory){const common=typeof module==='object'&&module.exports;const api=factory(common?require('./js/alt-line-cards'):root.PropShopAltCards,common?require('./nba_prop_lines'):root.CookNBAPropLines,common?require('./market_odds'):root.CookItUpPricing);if(common)module.exports=api;root.PropShopNBAAutoAlt=api;})(typeof globalThis!=='undefined'?globalThis:this,function(cards,policy,pricing){
 'use strict';
 const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const label=m=>({pr:'points + rebounds',pa:'points + assists',ra:'rebounds + assists',pra:'points + rebounds + assists',threes:'three-pointers',steals:'steals',blocks:'blocks',stocks:'steals + blocks','Steals + Blocks':'steals + blocks'}[m]||m);
 const finite=x=>typeof x==='number'&&Number.isFinite(x);
 const statKeys={points:['points'],rebounds:['rebounds'],assists:['assists'],pr:['points','rebounds'],pa:['points','assists'],ra:['rebounds','assists'],pra:['points','rebounds','assists']};
 function recentClears(c,line){
  const keys=statKeys[policy.canonical(c.market)],history=c.roleEvidence?.observedHistory;
  if(!keys||!finite(line)||!Array.isArray(history))return null;
  const recent=history.slice(0,5);
  if(!recent.length||recent.some(r=>!r||!keys.every(k=>finite(r[k])&&r[k]>=0)))return null;
  const totals=recent.map(r=>keys.reduce((sum,k)=>sum+r[k],0));
  const sorted=[...totals].sort((a,b)=>a-b),mid=Math.floor(sorted.length/2);
  return {hits:totals.filter(n=>c.side==='under'?n<line:n>line).length,games:totals.length,totals,mean:totals.reduce((a,b)=>a+b,0)/totals.length,median:sorted.length%2?sorted[mid]:(sorted[mid-1]+sorted[mid])/2};
 }
 function selectionText(c,line){return String(c.side||'over').toUpperCase()+' '+(finite(line)?line+' ':'')+label(policy.canonical(c.market)||c.market);}
 function recentText(c,line){if(!finite(line))return 'Recent exact-line results unavailable';const r=recentClears(c,line);return r?'Recent clears '+r.hits+'/'+r.games+' at '+String(c.side||'over').toUpperCase()+' '+line+' · actual results '+r.totals.join(', ')+' · Recent mean '+r.mean.toFixed(1)+' · Recent median '+r.median.toFixed(1):'Recent exact-line results unavailable';}
 function workloadText(c){
  const role=c.roleEvidence||{},v=c.volumeEvidence||{},m=policy.canonical(c.market),parts=[];
  const minutes=c.minutes??role.projectedMinutes;
  if(finite(minutes))parts.push(minutes.toFixed(1)+' projected MIN');
  if(finite(v.meanMinutes))parts.push(v.meanMinutes.toFixed(1)+' recent MIN');
  if(['points','pr','pa','pra'].includes(m)){
   if(finite(role.attempts?.fga))parts.push(role.attempts.fga.toFixed(1)+' projected FGA');
   if(finite(role.attempts?.freeThrows))parts.push(role.attempts.freeThrows.toFixed(1)+' projected FTA');
  }
  if(['rebounds','pr','ra','pra'].includes(m)&&finite(v.offensiveReboundsPer36)&&finite(v.defensiveReboundsPer36))parts.push((v.offensiveReboundsPer36+v.defensiveReboundsPer36).toFixed(1)+' observed REB/36');
  if(['assists','pa','ra','pra'].includes(m)&&finite(v.assistsPer36))parts.push(v.assistsPer36.toFixed(1)+' observed AST/36');
  return 'Workload: '+(parts.length?parts.join(' · '):'Unavailable')+'.';
 }
 function adjustedDefenseText(e){
  if(!e||!finite(e.shrunkNormalizedAllowed)||!finite(e.scheduleAdjustedLeagueAverage))return 'Adjusted opponent defense unavailable';
  const weight=finite(e.shrinkage)?' ('+(100*Math.max(0,Math.min(1,e.shrinkage))).toFixed(0)+'% weight on this opponent sample)':'';
  return (e.opponent?e.opponent+': ':'')+e.shrunkNormalizedAllowed.toFixed(1)+' allowed vs '+e.scheduleAdjustedLeagueAverage.toFixed(1)+' league reference per 100 possessions and 48 position minutes. Adjusted for pace and opponent strength, then pulled toward league average'+weight+'.';
 }
 function scoreFactorsHTML(c,showRank){
  const factors=(Array.isArray(c.matchupRating?.factors)?c.matchupRating.factors:[]).filter(f=>f&&finite(f.points)&&finite(f.max));
  if(!factors.length)return '';
  const points=n=>String(Math.round(n*10)/10);
  return '<div class="nba-score-factors" data-nba-score-factors><span class="nba-evidence-label">Score factors</span><ul class="nba-score-factor-list">'+
   factors.map(f=>'<li data-nba-score-factor><span>'+esc(f.label)+'</span><strong>'+points(f.points)+'/'+points(f.max)+'</strong></li>').join('')+'</ul>'+
   '<p class="statsline">'+(showRank?'Matchup rank only · not win probability.':'Research score only · no confirmed Hard Rock main line, so this card is not ranked.')+'</p></div>';
 }
 function lead(c,line,{badge='MATCHUP RESEARCH',frequency=null,alternateOnly=false,showRank=true}={}){
  const candidates=(c.matchupEvidence||[]).filter(x=>policy.canonical(x.market)===policy.canonical(c.market));
  const e=candidates.find(x=>finite(x.shrunkNormalizedAllowed)&&finite(x.scheduleAdjustedLeagueAverage))||candidates[0]||null;
  const pos=c.position||e?.position||'Position unavailable',score=finite(c.score)?Math.max(0,Math.min(100,c.score)):0;
  const opposing=adjustedDefenseText(e);
  const projection=[finite(c.forecast)?'Simulated mean '+c.forecast.toFixed(1):null,finite(c.median)?'Simulated median '+c.median.toFixed(1):null].filter(Boolean).join(' · ');
  const header=showRank?'<strong class="score mono" data-nba-score-rank="'+score+'">'+score+'<small>/100 matchup rank</small></strong>':'<span data-nba-no-main-rank><strong class="score mono" data-nba-research-score="'+score+'">'+score+'<small>/100 research score</small></strong><small class="muted" style="display:block">Unpriced · not ranked</small></span>';
  return '<div class="row"><span class="pill">'+esc(alternateOnly?'ALTERNATE ONLY':badge)+'</span>'+header+'</div>'+
   '<h3>'+esc(c.name)+' <span class="pill">'+esc((c.team||'')+' · '+pos)+'</span></h3>'+
   '<p class="statsline">'+esc((c.game?.away||'')+' @ '+(c.game?.home||''))+'</p>'+
   '<p class="nba-top-selection" data-nba-primary-line>'+esc(selectionText(c,line))+'</p>'+(showRank?'<div class="bar"><div style="width:'+score+'%"></div></div>':'')+
   scoreFactorsHTML(c,showRank)+
   '<div class="nba-evidence-grid">'+
   '<div><span class="nba-evidence-label">Adjusted opponent defense</span><p class="statsline" data-nba-adjusted-defense>'+esc(opposing)+'</p></div>'+
   '<div><span class="nba-evidence-label">Player opportunities</span><p class="statsline">'+esc(workloadText(c))+'</p></div>'+
   '<div><span class="nba-evidence-label">Last five appearances</span><p class="statsline" data-nba-recent-clears>'+esc(recentText(c,line))+'</p></div>'+
   (projection?'<div><span class="nba-evidence-label">Model projection</span><p class="statsline">'+esc(projection)+'</p></div>':'')+'</div>'+
   (finite(frequency)?'<p class="statsline" data-nba-lead-frequency><strong>'+esc((100*frequency).toFixed(1)+'% simulated at '+String(c.side||'over').toUpperCase()+' '+line)+'</strong> · uncalibrated</p>':'');
 }
 function shortlist(rows,{game='all',market='all',limit=3,allQualified=false,mainOnly=false}={}){
  const games=new Map(),out=[];
  const ranked=rows.filter(c=>(mainOnly&&policy.mainResearchSupported(c)||policy.recommendationSupported(c))&&(game==='all'||String(c.gameId)===game)&&(market==='all'||policy.canonical(c.market)===market)&&c.eligible===true&&policy.qualifiesScore(c.score,c.market,c.side)&&!c.reviewRequired)
   .map(c=>({c,competitive:!mainOnly&&!!policy.competitive(c)}))
   .sort((a,b)=>Number(b.competitive)-Number(a.competitive)||b.c.score-a.c.score||a.c.key.localeCompare(b.c.key));
  if(allQualified)return ranked.map(({c})=>c);
  for(const {c} of ranked){
   const game=String(c.gameId);
   if(!games.has(game))games.set(game,new Set());
   const used=games.get(game);
   if(used.size>=limit||used.has(String(c.playerId)))continue;
   used.add(String(c.playerId));out.push(c);
  }
  return out;
 }
 function research(c,now,offeredLines=[]){const tip=Date.parse(c.game?.date),times=c.inputTimes||{},valid=(key,hours)=>Number.isFinite(Date.parse(times[key]))&&Date.parse(times[key])<=now+300000&&now-Date.parse(times[key])<=hours*3600000;
  const stale=!valid('games',12)||!valid('rosters',72)||!valid('injuries',12);
  const competitive=policy.competitive(c);
  const alternate=competitive?policy.select({...c,sampleKind:'simulation_outcomes'}):null;
  const safer=alternate?.frequency>competitive?.frequency?alternate:null;
  const ladder=policy.ladder({market:c.market,samples:c.samples,sampleKind:'simulation_outcomes',side:c.side}),thresholds=ladder.filter(r=>r.frequency>=.12&&r.frequency<=.97||r.line===c.line).map(r=>r.line);if(!thresholds.includes(c.line))thresholds.push(c.line);if(competitive&&!thresholds.includes(competitive.line))thresholds.push(competitive.line);if(safer&&!thresholds.includes(safer.line))thresholds.push(safer.line);
  return {...cards.nba(c,[...new Set([...thresholds,...offeredLines.filter(line=>finite(line)&&line>=.5&&line<=400&&Number.isInteger(line*2))])],{now,sourceUpdatedAt:times.injuries,startsAt:c.game?.date,maxAgeMs:12*3600000,stale}),competitive,safer};
 }
 function create({getCandidates,quickSlip,now=Date.now,document,bookComparison=null,opportunityEvidence,runOpportunity,getLiveQuote,getLiveLines,reviewLiveQuote,getMainQuote,getMainQuoteState}){
  const rows=new Map(),chosen=new Map(),selectedExact=new Map(),manualLines=new Set();let sourceKey='';
  function quoteState(c){
   if(getMainQuoteState)return getMainQuoteState(c)||{status:'missing'};
   return getMainQuote?.(c)?{status:'fresh'}:{status:'missing'};
  }
  function ageText(state){
   const minutes=state?.ageMinutes;
   if(!Number.isFinite(minutes))return null;
   return minutes>=1?minutes+' minute'+(minutes===1?'':'s'):'less than 1 minute';
  }
  function mainPriceText(state){
   if(state?.status==='signed_out')return 'Sign in to see saved Hard Rock prices.';
   if(state?.status==='loading')return 'Checking current Hard Rock quotes…';
   if(state?.status==='refresh_failed')return 'Hard Rock quote refresh failed; retry.';
   if(state?.status==='event_unmatched')return 'No unique Hard Rock game matched.';
   if(state?.status==='player_unmatched')return 'Hard Rock game loaded, but player mapping is unavailable.';
   if(state?.status==='held'){const q=state.quote;return 'Last confirmed Hard Rock: '+q.display_selection+' '+(q.american_odds>0?'+':'')+q.american_odds+' · '+ageText(state)+' old · refresh failed.';}
   if(state?.status==='stale'){
    const age=ageText(state);
    return age?'Saved Hard Rock price is '+age+' old.':'Saved Hard Rock price is out of date.';
   }
   if(state?.status==='ambiguous')return 'No single matching Hard Rock main line.';
   return 'No matching Hard Rock main line.';
  }
  function mainNote(state){
   if(state?.status==='signed_out')return 'Hard Rock prices need a signed-in session. Sign in to check the price and add this pick.';
   if(state?.status==='loading')return 'Waiting for this game’s exact main quotes. This pick cannot be added yet.';
   if(state?.status==='refresh_failed')return 'This game’s private odds request failed. Retry Refresh Hard Rock odds. This pick cannot be added yet.';
   if(state?.status==='event_unmatched')return 'This game could not be uniquely matched to the private Hard Rock board. This pick cannot be added yet.';
   if(state?.status==='player_unmatched')return 'Player identity could not be uniquely matched. This pick cannot be added yet.';
   if(state?.status==='held')return 'Refresh temporarily failed. Last confirmed price is shown for reference only; this pick cannot be added until reconfirmed.';
   if(state?.status==='stale'){
    const age=ageText(state);
    return (age?'The saved Hard Rock price is '+age+' old, so it is out of date.':'The saved Hard Rock price is out of date.')+' This pick cannot be added yet.';
   }
   if(state?.status==='ambiguous')return 'More than one Hard Rock main line matched this pick, so it cannot be added yet. Refresh top plays and try again.';
   return 'No matching Hard Rock main line for this pick right now. This pick cannot be added yet.';
  }
  function liveText(c,line,exact){
   const q=getLiveQuote?.(c,line);
   if(!q)return 'Hard Rock: no fresh quote for this exact selection.';
   const price=q.american_odds>0?'+'+q.american_odds:String(q.american_odds);
   const v=reviewLiveQuote?.(c,line,exact,q);
   const breakeven=Number.isFinite(v?.breakEven)?' · '+(100*v.breakEven).toFixed(1)+'% break-even':'';
   const ev=Number.isFinite(v?.estimatedEv)?' · model EV '+(v.estimatedEv>0?'+':'')+(100*v.estimatedEv).toFixed(1)+'% (uncalibrated research)':'';
   const stress=v?.marketStressRequired?(Number.isFinite(v.marketStressEv)&&Number.isFinite(v.marketNoVigProbability)?' · no-vig '+(100*v.marketNoVigProbability).toFixed(1)+'% · market-stressed EV '+(100*v.marketStressEv).toFixed(1)+'% (research only)':' · opposite main price unavailable'):'';
   return 'Hard Rock: '+q.display_selection+' '+price+breakeven+ev+stress;
  }
  function refreshPrices(){
   for(const node of document?.querySelectorAll?.('[data-auto-live-price]')||[]){
    const c=rows.get(node.dataset.autoLivePrice),line=chosen.get(node.dataset.autoLivePrice);
    if(!c)continue;
    if(getMainQuote){
     const state=quoteState(c);
     node.textContent=state.status==='fresh'&&line!=null?liveText(c,line,selectedExact.get(c.key)):mainPriceText(state);
     continue;
    }
    const exact=selectedExact.get(c.key);
    node.textContent=liveText(c,line,exact);
   }
  }
  function mainEvidence(c,q){
   if(!q||q.line_type!=='main'||!finite(q.line))return null;
   const times=c.inputTimes||{},clock=now(),valid=(key,hours)=>Number.isFinite(Date.parse(times[key]))&&Date.parse(times[key])<=clock+300000&&clock-Date.parse(times[key])<=hours*3600000;
   const data=cards.nba(c,[q.line],{now:clock,sourceUpdatedAt:times.injuries,startsAt:c.game?.date,maxAgeMs:12*3600000,stale:!valid('games',12)||!valid('rosters',72)||!valid('injuries',12)});
   return data.status==='research-only'?{data,exact:data.lines[0]}:null;
  }
  function mainReview(c,q,e,state){
   if(state.status!=='fresh'||!q)return {allowed:false,label:'HOLD · main quote unavailable'};
   if(!e)return {allowed:false,label:'HOLD · exact-line simulation unavailable'};
   const issue=c.mainResearch&&policy.researchLineIssue(c.market,q.line,e.exact.probability);
   if(issue)return {allowed:false,label:'PASS · '+issue};
   const v=reviewLiveQuote?.(c,q.line,e.exact,q);
   if(!finite(v?.estimatedEv)||!finite(v?.probabilityEdge))return {allowed:false,label:'HOLD · exact-line value unavailable'};
   if(v.estimatedEv<=0||v.probabilityEdge<=0)return {allowed:false,label:'PASS · non-positive estimated value'};
   if(v.marketStressRequired&&!v.marketStressPass)return {allowed:false,label:v.marketStressStatus==='MISSING_PAIRED_MAIN'?'HOLD · matching opposite main price unavailable':'PASS · estimated edge fails market stress'};
   return {allowed:true,label:'PRICE-SCREENED RESEARCH · uncalibrated'};
  }
  const displayedMain=new Map();
  function renderMain(candidates,filters){
   rows.clear();chosen.clear();selectedExact.clear();displayedMain.clear();
   const matched=shortlist(candidates,{...filters,mainOnly:true,allQualified:true});
   const reviews=new Map(matched.map(c=>{const q=getMainQuote(c),state=quoteState(c),e=mainEvidence(c,q);return [c.key,{q,state,e,review:mainReview(c,q,e,state)}]}));
   const positive=matched.filter(c=>reviews.get(c.key).review.allowed);
   const positiveGames=new Set(positive.map(c=>String(c.gameId)));
   const pool=filters?.allQualified?matched:matched.filter(c=>!positiveGames.has(String(c.gameId))||positive.includes(c));
   return shortlist(pool,{...filters,mainOnly:true}).map(c=>{
    rows.set(c.key,c);
    const {state,q,e,review}=reviews.get(c.key),line=q?.line??null;
    chosen.set(c.key,line);
    if(e)selectedExact.set(c.key,e.exact);
    const available=review.allowed,hasMain=state.status==='fresh'&&Number.isFinite(line);
    displayedMain.set(c.key,q?.american_odds);
    return '<article class="player auto-nba-prop nba-nfl-style-card" data-auto-key="'+esc(c.key)+'">'+
     lead(c,line,{badge:review.label,showRank:hasMain,frequency:hasMain?e?.exact.probability:null})+
     '<p class="statsline" data-auto-live-price="'+esc(c.key)+'">'+esc(state.status==='fresh'&&q?liveText(c,line,e?.exact):mainPriceText(state))+'</p>'+
     (state.status==='fresh'?'':'<p class="notice" data-auto-main-note>'+esc(mainNote(state))+'</p>')+
     '<button class="primary" data-auto-add="'+esc(c.key)+'"'+(!available?' disabled':'')+'>Add to Quick Slip</button>'+
     '<details><summary>Why this matchup?</summary><p>'+esc(c.reason)+'</p></details></article>';
   }).join('');
  }
  const researchWithOffers=c=>research(c,now(),getLiveLines?.(c)||[]);
  function render(candidates,filters){if(getMainQuote)return renderMain(candidates,filters);const selected=shortlist(candidates,filters);for(const c of selected)rows.set(c.key,c);
   const competitive=[],alternates=[],unavailable=[];
   for(const [index,c] of selected.entries()){const data=researchWithOffers(c);if(data.status!=='research-only'){unavailable.push('<p class="warn">PASS · '+esc(data.reason)+'</p>');continue;}const offered=typeof window!=='undefined'?window.PropShopValue?.bestOffer(data.lines.map(r=>r.line),line=>{
     const q=getLiveQuote?.(c,line);return q?{q,v:reviewLiveQuote?.(c,line,data.lines.find(r=>r.line===line),q)}:null;
    }):null;
    const primary=offered?.line??data.competitive?.line??c.line,selectedLine=manualLines.has(c.key)?chosen.get(c.key):primary,line=data.lines.some(r=>r.line===selectedLine)?selectedLine:primary;chosen.set(c.key,line);
    const factors=(c.matchupRating?.factors||[]).map(f=>esc(f.label)+': '+f.points+'/'+f.max).join(' · '),role=c.roleEvidence||{},evidence=c.matchupEvidence||[];
    const evidenceForOpportunity=c.side==='under'?null:opportunityEvidence?.(c);
    const opportunity=evidenceForOpportunity?'<details><summary>Matchup-driven opportunity</summary><p>Recent '+esc(label(c.market))+' per 36: '+
     evidenceForOpportunity.recentPer36.toFixed(1)+' vs '+evidenceForOpportunity.priorPer36.toFixed(1)+
     ' earlier. Test a '+Math.round(evidenceForOpportunity.increase*100)+'% increase in event weight against this opponent.</p>'+
     '<button type="button" data-nba-expanded="'+esc(c.key)+'">Test expanded opportunities</button><p data-nba-expanded-result role="status"></p></details>':'';
    const exact=data.lines.find(r=>r.line===line);selectedExact.set(c.key,exact);
    const card='<article class="player auto-nba-prop nba-nfl-style-card" data-auto-key="'+esc(c.key)+'">'+
     lead(c,line,{badge:filters?.limit===1&&!filters?.allQualified?'BEST SINGLE':'#'+(index+1),alternateOnly:!data.competitive,frequency:exact?.probability})+
     (data.competitive?(getLiveQuote?'<p class="muted">Competitive model line · exact book quote below</p>':'<p class="muted">Competitive model line · book availability unverified</p>'):'<p class="notice">No competitive model line qualified. Alternate research only.</p>')+
     '<label>Alternate line<select data-auto-line="'+esc(c.key)+'">'+data.lines.map(r=>'<option value="'+r.line+'"'+(r.line===line?' selected':'')+'>'+esc(selectionText(c,r.line))+' · '+(100*r.probability).toFixed(1)+'% simulated'+'</option>').join('')+'</select></label>'+
     '<p class="statsline" data-auto-probability="'+esc(c.key)+'">'+(100*exact.probability).toFixed(1)+'% simulated at '+String(c.side||'over').toUpperCase()+' '+line+'</p>'+
     (getLiveQuote?'<p class="statsline" data-auto-live-price="'+esc(c.key)+'">'+esc(liveText(c,line,exact))+'</p>':'')+
     cards.html(data,{line,historyGames:role.historyGames,caveats:c.availabilitySensitivity?.players?.length?['Uncertain teammate participation: '+c.availabilitySensitivity.players.join(', ')+'.']:[]})+
     (bookComparison?.render?.({...c,line:primary},{context:'nba-auto',expanded:false})||'<details><summary>Optional sportsbook odds for this line</summary><input data-auto-odds="'+esc(c.key)+'" aria-label="Optional American odds for '+esc(c.name)+'" placeholder="-110 or +150"><p data-auto-price="'+esc(c.key)+'">Unpriced research only. No EV or priced PLAY.</p></details>')+
     '<button class="primary" data-auto-add="'+esc(c.key)+'">Add to Quick Slip</button>'+
     '<details><summary>Why this play?</summary><p>'+factors+'</p>'+evidence.map(e=>'<p>'+esc(adjustedDefenseText(e))+'</p>').join('')+'<p>'+esc(c.reason)+'</p><p>Sources: '+esc(JSON.stringify(c.inputTimes))+'</p></details>'+opportunity+'</article>';
    (data.competitive?competitive:alternates).push(card);
   }
   const main=competitive.join('')||(alternates.length?'<p>No competitive model lines qualified. Matchup-qualified research is shown below.</p>':'');
   return main+(alternates.length?'<h3>Alternate-line research · '+alternates.length+'</h3>'+alternates.join(''):'')+unavailable.join('');
  }
  async function add(key){const original=rows.get(key),line=chosen.get(key);if(!original)return false;const payload=await getCandidates();sourceKey=payload.signature||'';const fresh=payload.ready&&payload.candidates.find(r=>r.key===key);if(!fresh||!(getMainQuote&&policy.mainResearchSupported(fresh)||policy.recommendationSupported(fresh))||!policy.qualifiesScore(fresh.score,fresh.market,fresh.side))return false;if(getMainQuote){
    const q=getMainQuote(fresh),e=mainEvidence(fresh,q);
    if(!e||q.line!==line||q.american_odds!==displayedMain.get(key)||fresh.eligible!==true||fresh.reviewRequired||!mainReview(fresh,q,e,quoteState(fresh)).allowed)return false;
    quickSlip.add({sport:'NBA',game:fresh.game.away+' @ '+fresh.game.home,gameId:fresh.gameId,playerId:String(fresh.playerId),player:fresh.name,team:fresh.team,opponent:fresh.opponent,position:fresh.position,market:fresh.market,line,side:fresh.side,recommendation:selectionText(fresh,line),researchMethod:'unpriced-side-alt-v2',researchScore:fresh.score,matchupConfidence:fresh.score,scenarioRate:e.exact.probability,probabilityCalibrated:false,sourceUpdatedAt:e.data.sourceUpdatedAt,startsAt:fresh.game.date,sourceSignature:sourceKey,sportsbookAvailable:true,sampleSize:e.data.sampleSize,notes:'Exact Hard Rock main line; model frequency is uncalibrated.'});return true;
   }
   const data=researchWithOffers(fresh),exact=data.lines.find(r=>r.line===line);if(data.status!=='research-only'||!exact)return false;
   quickSlip.add({sport:'NBA',game:fresh.game.away+' @ '+fresh.game.home,gameId:fresh.gameId,playerId:String(fresh.playerId),player:fresh.name,team:fresh.team,opponent:fresh.opponent,position:fresh.position,market:fresh.market,line,side:fresh.side,recommendation:fresh.side.toUpperCase()+' '+line+' '+label(fresh.market),researchMethod:'unpriced-side-alt-v2',researchScore:fresh.score,matchupConfidence:fresh.score,scenarioRate:exact.probability,probabilityCalibrated:false,sourceUpdatedAt:data.sourceUpdatedAt,startsAt:fresh.game.date,sourceSignature:sourceKey,sportsbookAvailable:null,sampleSize:data.sampleSize,notes:'Unpriced side-aware research. Shared model draws; not a calibrated probability or verified betting edge.'});return true;
  }
  document?.addEventListener('click',async e=>{const b=e.target.closest?.('[data-auto-add]');if(b){b.disabled=true;try{b.textContent=await add(b.dataset.autoAdd)?'Added ✓':'Unavailable after fresh source check. Refresh research.'}catch{b.textContent='Source check failed. Refresh research.'}finally{b.disabled=false}}});
  document?.addEventListener('click',async event=>{
   const button=event.target.closest?.('[data-nba-expanded]');
   if(!button||!runOpportunity)return;
   const key=button.dataset.nbaExpanded,line=chosen.get(key);
   const output=button.parentElement.querySelector('[data-nba-expanded-result]');
   button.disabled=true;output.textContent='Checking current inputs and running the scenario…';
   try{
    const result=await runOpportunity(key,line);
    const pct=value=>(100*value).toFixed(1)+'%';
    output.textContent=chosen.get(key)!==line?'Line changed. Run the scenario again.':
     'Over '+result.line+' · baseline '+pct(result.baseline)+' · expanded '+pct(result.expanded)+
     ' simulated. Mean '+result.baselineMean.toFixed(1)+' → '+result.expandedMean.toFixed(1)+'. Research scenario.';
   }catch(error){output.textContent=error.message||'Scenario unavailable.';}
   finally{button.disabled=false;}
  });
  document?.addEventListener('change',e=>{const key=e.target.dataset?.autoLine;if(!key)return;const row=rows.get(key),line=Number(e.target.value),data=row&&researchWithOffers(row);if(!data||!data.lines.some(r=>r.line===line))return;manualLines.add(key);chosen.set(key,line);selectedExact.set(key,data.lines.find(r=>r.line===line));for(const article of document.querySelectorAll('.auto-nba-prop'))if(article.dataset.autoKey===key){const title=article.querySelector('[data-nba-primary-line]'),recent=article.querySelector('[data-nba-recent-clears]'),frequency=article.querySelector('[data-nba-lead-frequency]');if(title)title.textContent=selectionText(row,line);if(recent)recent.textContent=recentText(row,line);if(frequency)frequency.textContent=(100*data.lines.find(r=>r.line===line).probability).toFixed(1)+'% simulated at '+String(row.side||'over').toUpperCase()+' '+line+' · uncalibrated';const current=article.querySelector('.auto-alt-evidence > p');if(current)current.innerHTML='<strong>Unpriced research target</strong> · <strong>'+(100*data.lines.find(r=>r.line===line).probability).toFixed(1)+'% simulated probability at '+row.side.toUpperCase()+' '+line+'</strong>';}for(const node of document.querySelectorAll('[data-auto-probability]'))if(node.dataset.autoProbability===key)node.textContent=(100*data.lines.find(r=>r.line===line).probability).toFixed(1)+'% simulated at '+row.side.toUpperCase()+' '+line;for(const n of document.querySelectorAll('[data-auto-odds]'))if(n.dataset.autoOdds===key)n.value='';for(const n of document.querySelectorAll('[data-auto-price]'))if(n.dataset.autoPrice===key)n.textContent='Line changed. Odds are optional; re-enter any price for this exact line.';refreshPrices();});
  document?.addEventListener('input',e=>{const key=e.target.dataset?.autoOdds;if(!key)return;const c=rows.get(key),data=c&&researchWithOffers(c),q=pricing.quote(e.target.value),line=chosen.get(key),r=data?.lines.find(r=>r.line===line);for(const n of document.querySelectorAll('[data-auto-price]'))if(n.dataset.autoPrice===key)n.textContent=q&&r?'User-entered price requires '+(100*q.implied).toFixed(1)+'% resolved wins; model '+(100*(r.pushProbability<1?r.probability/(1-r.pushProbability):0)).toFixed(1)+'% among resolved outcomes; '+(100*r.pushProbability).toFixed(1)+'% pushes. Uncalibrated comparison; no verified EV or edge.':'Unpriced research only. Leave blank or enter valid American odds.';});
  return {render,add,refreshPrices,getRenderedCount:()=>rows.size};
 }
 return {shortlist,research,create,lead,recentClears,workloadText};
});


