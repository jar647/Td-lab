/* Optional-price research for 1–5 selected saved legs. Never invent SGP odds. */
(function(root,factory){const common=typeof module==='object'&&module.exports;const api=factory(common?require('./nba_parlay'):root.PropShopNBAParlay,common?require('./quick_slip_ticket'):root.PropShopSlipTicket,common?require('./nfl_parlay'):root.PropShopNFLParlay,common?require('./market_odds'):root.CookItUpPricing);if(common)module.exports=api;root.PropShopResearchSlip=api;})(typeof globalThis!=='undefined'?globalThis:this,function(nba,nfl,eligibility,pricing){
 'use strict';
 const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 function nbaLegs(picks,payload){
  if(!payload?.ready||picks.length<1||picks.length>10)throw Error('Select 1–10 current NBA props.');
  return picks.map(p=>{if(p.sport!=='NBA'||!['over','under'].includes(String(p.side).toLowerCase()))throw Error('Choose supported NBA OVER or UNDER props.');
   const found=payload.candidates.filter(c=>String(c.gameId)===String(p.gameId)&&String(c.playerId)===String(p.playerId)&&(c.market===(p.marketKey||p.market)||c.market===p.market)&&c.side===String(p.side).toLowerCase()&&c.team===p.team&&c.opponent===p.opponent);if(found.length!==1)throw Error('Saved player/market cannot be verified against current sources.');
   const raw=p.recommendationLine??p.line,line=typeof raw==='number'||typeof raw==='string'&&/^\d+(?:\.\d+)?$/.test(raw.trim())?Number(raw):NaN;
   return {...found[0],line};});
 }
 // Read-only exact-ticket check for the inline Smart Slip section.
 function nbaJoint(picks,payload,now=Date.now()){
  if(!Array.isArray(picks)||picks.length<2||picks.length>10)throw Error('Select 2–10 NBA player props.');
  const legs=nbaLegs(picks,payload),result=nba.evaluateResearch(legs,{now});
  if(!result.available)throw Error(result.reason);
  // Expire at the first possible loss of eligibility, including the stricter
  // injury snapshot requirement inside 90 minutes of tipoff.
  const expires=Math.min(...legs.flatMap(c=>{
   const tip=Date.parse(c.game.date),injury=Date.parse(c.inputTimes.injuries);
   return [tip,Date.parse(c.inputTimes.games)+12*3600000,Date.parse(c.inputTimes.rosters)+72*3600000,
    injury+12*3600000,Math.max(tip-90*60000,injury+15*60000)];
  }));
  return {win:result.jointFrequency,push:result.pushFrequency,loss:result.lossFrequency,
   independentGames:result.independentGames,groups:result.gameGroups.map(g=>({legs:g.legs,sampleCount:g.sampleCount})),expires};
 }
 function mount({host,slip,getNBA,getNFL,nflWorker,now=Date.now}){
  const maximum=getNBA&&!getNFL?10:5;
  let selected=new Set(),signature='',version=0,workers=[],result=null,busy=false,lastFingerprint='',expires=Infinity,priceAt=null;
  host.innerHTML='<h3>Research selected legs · 1–'+maximum+'</h3><p>Select saved props to inspect together. Prices are optional. Older slips and the 10-leg NFL builder remain available.</p><div data-research-picks></div><label>Combined American odds · optional<input data-research-odds placeholder="Actual combined price only"></label><button data-research-run>Check selected research</button><div data-research-result role="status" aria-live="polite"></div>';
  const list=host.querySelector('[data-research-picks]'),out=host.querySelector('[data-research-result]'),button=host.querySelector('[data-research-run]'),price=host.querySelector('[data-research-odds]');
  const fingerprint=()=>JSON.stringify(slip.getPicks());
  function cancel(message){version++;for(const j of workers){j.w.terminate();clearTimeout(j.timer);j.reject(Error('Research changed.'))}workers=[];result=null;busy=false;button.disabled=false;if(message)out.textContent=message;}
  function listPicks(){const picks=slip.getPicks();selected=new Set([...selected].filter(k=>picks.some(p=>p.key===k)));if(!selected.size)for(const p of picks.slice(0,maximum))selected.add(p.key);
   list.innerHTML=picks.map((p,i)=>'<label style="display:block;margin:10px 0"><input style="width:auto" type="checkbox" data-research-select="'+i+'"'+(selected.has(p.key)?' checked':'')+'> '+esc(p.player)+' · '+esc(p.recommendation||p.market)+'</label>').join('')||'<p>Save a research target first.</p>';}
  function render(){if(!result)return;const q=priceAt!==null&&now()-priceAt<=15*60000&&now()>=priceAt?pricing.quote(price.value):null,pct=n=>(100*n).toFixed(1)+'%';out.innerHTML='<p><strong>All selected legs win: '+pct(result.win)+' simulated</strong></p><p>'+esc(result.detail)+' Uncalibrated probability research; matchup confidence is a separate heuristic rating.</p>'+(result.push?'<p>Push-only paths: '+pct(result.push)+'. Reduced-ticket terms are unknown.</p>':'')+(q&&!result.push?'<p>User-entered combined price (unverified) requires '+pct(q.implied)+' resolved wins. Model frequency '+pct(result.win)+'. This comparison does not establish an edge or validated SGP EV.</p>':'<p>Unpriced research target · no SGP EV. Individual odds are never multiplied into a combined price.</p>')+(result.correlations||[]).map(c=>'<p>Same-game dependence '+esc(c.a)+' / '+esc(c.b)+': '+(Number.isFinite(c.coefficient)?c.coefficient.toFixed(2):'unavailable')+'</p>').join('');}
  async function run(){cancel();const token=version,picks=slip.getPicks().filter(p=>selected.has(p.key));lastFingerprint=fingerprint();if(picks.length<1||picks.length>maximum){out.textContent='Select 1–'+maximum+' legs.';return}if(new Set(picks.map(p=>p.sport)).size!==1){out.textContent='Mixed-sport joint probabilities are unsupported. Select legs from one sport.';return}
   busy=true;button.disabled=true;out.textContent='Checking fresh player availability and exact saved lines…';
   try{if(picks[0].sport==='NBA'){if(!getNBA)throw Error('Open the NBA page to check NBA research.');const payload=await getNBA();if(token!==version)return;const legs=nbaLegs(picks,payload),r=nba.evaluateResearch(legs,{now:now()});if(!r.available)throw Error(r.reason);signature=payload.signature;expires=Math.min(...legs.map(c=>Date.parse(c.game.date)));result={win:r.jointFrequency,push:r.pushFrequency,correlations:r.correlations,detail:r.independentGames?'Separate games assume independence; same-game outcomes are counted together.':'Counted from aligned shared game draws.'};}
    else if(picks[0].sport==='NFL'){if(!getNFL||!nflWorker)throw Error('Open the NFL page to check NFL research.');const state=getNFL(),legs=nfl.prepare(picks,state,now(),eligibility.eligible,{min:1,max:5}),groups=new Map(),sims=new Map();signature=state.signature;expires=Math.min(...legs.map(l=>Date.parse(l.c.fixture.kickoff_at)));for(const l of legs){if(!groups.has(l.gameId))groups.set(l.gameId,[]);groups.get(l.gameId).push(l)}
     for(const [id,ls]of groups){const g=ls[0].c.fixture,players=state.records.filter(p=>p.market==='ATD'&&((p.team===g.home&&p.opp===g.away)||(p.team===g.away&&p.opp===g.home)));
      const s=await new Promise((resolve,reject)=>{const w=nflWorker(),j={w,reject,timer:setTimeout(()=>reject(Error('Simulation timed out.')),45000)};workers.push(j);w.onerror=()=>reject(Error('Game simulation unavailable.'));w.onmessage=e=>{clearTimeout(j.timer);w.terminate();workers=workers.filter(x=>x!==j);if(e.data?.requestId!==token||e.data.result?.count!==10000||e.data.result?.seed!==982451653)reject(Error('Invalid shared outcome response.'));else resolve(e.data.result)};w.postMessage({players,count:10000,seed:982451653,selected:[],requestId:token,options:{collectPlayerOutcomes:ls.map(l=>({id:l.id,market:l.market}))}})});if(token!==version)return;sims.set(id,s)}
     if(getNFL()?.signature!==signature||!getNFL()?.ready)throw Error('NFL research changed.');const r=nfl.analyze(legs,sims);result={win:r.allWin,push:r.pushOnly,correlations:r.correlations,detail:r.independentGames?'Separate games assume independence; same-game outcomes are counted together.':'Counted from aligned shared game draws.'};}
    else throw Error('This research checker supports NFL/NBA player props.');
    if(token!==version)return;if(fingerprint()!==lastFingerprint||expires<=now())throw Error('Slip or kickoff status changed.');render();
   }catch(e){if(token===version)cancel('Unavailable · '+e.message+' No partial joint probability.')}finally{if(token===version){busy=false;button.disabled=false}}}
  list.addEventListener('change',e=>{if(e.target.dataset.researchSelect===undefined)return;const p=slip.getPicks()[Number(e.target.dataset.researchSelect)];if(!p)return;if(e.target.checked&&selected.size>=5){e.target.checked=false;out.textContent='Maximum five selected research legs.';return}if(e.target.checked)selected.add(p.key);else selected.delete(p.key);cancel('Selection changed. Check the updated research.');price.value='';});
  button.addEventListener('click',run);price.addEventListener('input',()=>{priceAt=now();render()});const unsubscribe=slip.onChange(()=>{cancel('Slip changed. Recheck selected research.');price.value='';listPicks()});listPicks();
  const timer=setInterval(()=>{if(result&&priceAt!==null&&now()-priceAt>15*60000){priceAt=null;render()}if((result||busy)&&(fingerprint()!==lastFingerprint||now()>=expires||getNFL&&picksSport()==='NFL'&&(getNFL()?.signature!==signature||!getNFL()?.ready))){cancel('Sources, slip or kickoff changed. Run a fresh check.');price.value='';}},1000);
  function picksSport(){return slip.getPicks().find(p=>selected.has(p.key))?.sport;}
  return {run,invalidate(){if(busy&&picksSport()==='NBA'&&!result)return;cancel('Source data changed. Recheck the selected research.');price.value='';},destroy(){cancel();clearInterval(timer);unsubscribe()}};
 }
 return {mount,nbaLegs,nbaJoint};
});
