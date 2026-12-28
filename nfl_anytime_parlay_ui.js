/* Highest-ranked anytime TD research picks. No invented TD probabilities. */
(function(root,factory){
 const common=typeof module==='object'&&module.exports;
 const api=factory(common?require('./nfl_parlay.js'):root.PropShopNFLParlay,common?require('./market_odds.js'):root.CookItUpPricing,common?require('./nfl_book_review.js'):root.PropShopNFLBookReview);
 if(common)module.exports=api;root.PropShopNFLAnytimeParlayUI=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(parlay,pricing,book){
 'use strict';
 const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const gameId=c=>String(c.fixture?.game_id??c.fixture?.id??'');
 const fingerprint=rows=>JSON.stringify(rows.map(c=>[c.key,c.researchScore,c.score,gameId(c),c.fixture?.kickoff_at,c.p.availability,c.p.injuryReportStatus,c.p.injuryPracticeStatus]));
 function create(options){
  const host=options.root,now=options.now||Date.now,odds=new Map(),ptd=options.mode==='PTD';
  let count=5,signature=null,lastReady=null,draft=[],draftFingerprint='',message='',combinedOdds='',stake='10',destroyed=false,selectionResult=null;
  const state=()=>options.getState();
  const ready=s=>s.tdReady===undefined?s.ready===true:s.tdReady===true;
  const selection=s=>ready(s)?(ptd?parlay.generatePassTds(s.candidates,{now:now(),count}):parlay.generateAnytime(s.candidates,{now:now(),count})):{legs:[],requested:count,shortfall:count,reason:s.reason||(ptd?'Current passing-TD rankings are unavailable.':'Current TD rankings are unavailable.'),objective:null,estimate:false};
  function passTdLegSimulation(c,s){
   const sim=s.simulations instanceof Map?s.simulations.get(gameId(c)):s.simulations?.[gameId(c)];
   const blocked=sim?.unavailableMarkets?.find(m=>String(m.id)===String(c.p.player_id)&&m.market==='passTDs');
   if(blocked)return {ok:false,blocked:true,reason:blocked.reason};
   const quote=options.getMainQuote?.(c,c.fixture);
   const quoteLine=quote&&quote.line_type==='main'&&finite(quote.line)?quote.line:null;
   const line=quoteLine!==null?quoteLine:1,side=quoteLine!==null?'over':'at_least';
   const label=quoteLine!==null?'OVER '+quoteLine+' passing touchdowns':'1+ passing touchdowns (no fresh Hard Rock main line)';
   const outcome=sim?.playerOutcomes?.find(r=>String(r.id)===String(c.p.player_id)&&r.market==='passTDs');
   if(!outcome||!Array.isArray(outcome.values)||!Number.isSafeInteger(sim.count)||outcome.values.length!==sim.count||outcome.outcomeSetId!==sim.outcomeSetId)
    return {ok:false,pending:true,line,side,label,reason:'Passing-TD simulation outcomes are not loaded for '+c.p.player};
   if(outcome.values.some(v=>!Number.isSafeInteger(v)||v<0))     return {ok:false,blocked:true,line,side,label,reason:'Passing-TD simulation outcomes for '+c.p.player+' are invalid'};
   const win=outcome.values.map(v=>side==='over'?v>line:v>=line);
   return {ok:true,player:c.p.player,gameId:gameId(c),outcomeSetId:sim.outcomeSetId,count:sim.count,line,side,label,win,rate:win.filter(Boolean).length/sim.count};
  }
  function passingTdSimulation(s){
   if(!ptd||!draft.length)return null;
   const legs=draft.map(c=>({c,r:passTdLegSimulation(c,s)}));
   const failed=legs.filter(x=>!x.r.ok);
       if(failed.length)return {ok:false,legs,reason:failed.map(x=>x.c.p.player+' — '+x.r.reason+'.').join(' '),blocked:failed.some(x=>x.r.blocked),pending:failed.some(x=>x.r.pending)};
   const byGame=new Map();
   for(const x of legs){if(!byGame.has(x.r.gameId))byGame.set(x.r.gameId,[]);byGame.get(x.r.gameId).push(x.r)}
   let joint=1;
   for(const rows of byGame.values()){
    const first=rows[0];
    if(rows.some(r=>r.count!==first.count||r.outcomeSetId!==first.outcomeSetId))return {ok:false,legs,blocked:true,reason:'Passing-TD legs in the same game do not share one simulation batch.'};
    let wins=0;for(let i=0;i<first.count;i++)if(rows.every(r=>r.win[i]))wins++;
    joint*=wins/first.count;
   }
   return {ok:true,legs,joint,independentGames:byGame.size>1};
  }
  function current(){
   const s=state();if(!ready(s)||s.signature!==signature||!draft.length)return null;
   const rows=selection(s).legs;
   return fingerprint(rows)===draftFingerprint?{state:s,rows}:null;
  }
  function payoutHTML(){
   if(draft.length!==count)return count+' current qualifying scorers are required to review the payout.';
   const quote=String(combinedOdds).trim()?pricing.quote(combinedOdds):null;
   if(String(combinedOdds).trim()&&!quote)return 'Enter valid combined American odds, such as +1200.';
   if(!quote)return 'Enter your book’s actual combined odds to review the payout. Individual odds are not multiplied.';
   const amount=Number(stake);
   if(!String(stake).trim()||!Number.isFinite(amount)||amount<=0||amount>100000)return 'Enter a stake greater than $0 and no more than $100,000.';
   return '<strong>Book’s combined price: '+esc(quote.american>0?'+'+quote.american:quote.american)+'</strong><br>$'+amount.toFixed(2)+' stake returns $'+(amount*quote.decimal).toFixed(2)+' on a full win ($'+(amount*(quote.decimal-1)).toFixed(2)+' profit).';
  }
  function render(){
   if(destroyed)return;
   const s=state();
   const intro=ptd?'Distinct quarterbacks with the highest eligible passing-TD research scores. Scores rank matchup quality from passing-TD projections; they are not probabilities.':'Distinct scorers with the highest eligible anytime-TD matchup scores. Scores rank matchup quality; they are not touchdown probabilities.';
   const legLabel=ptd?'Passing TD legs':'Anytime TD legs',pill=ptd?'PASSING TD LEGS':'ANYTIME TD LEGS';
   const buttonLabel=ptd?'Generate best '+count+' passing TD plays':'Generate best '+count+' anytime TD scorers';
   const statusDefault=ptd?'Loading current passing-TD rankings…':'Loading current TD rankings…',statusDesc=ptd?'Uses the same score order as the Passing TDs board.':'Uses the same score order as the Anytime TD board.';
   const result=selectionResult||(draft.length?selection(s):null),objective=result?.objective||null,estimated=result?.estimate===true;
   const ptdSimulation=ptd?passingTdSimulation(s):null;
   const combinedPrice=String(combinedOdds).trim()?pricing.quote(combinedOdds):null;
   const ptdProfit=ptdSimulation?.ok&&combinedPrice&&finite(ptdSimulation.joint)?ptdSimulation.joint*combinedPrice.decimal-1:null;
   const objectiveNote=ptd
    ?ptdSimulation?.ok
     ?'<p class="statsline"><strong>Joint passing-TD chance all legs win: '+(100*ptdSimulation.joint).toFixed(1)+'% simulated.</strong>'+(ptdProfit!==null?' Model expected profit on $1 at your combined price: '+(ptdProfit>=0?'+$':'-$')+Math.abs(ptdProfit).toFixed(2)+' ('+(ptdProfit>=0?'+':'')+(100*ptdProfit).toFixed(1)+'% of stake).':'')+' Uncalibrated research only. Pushes and void legs are not credited. '+(ptdSimulation.independentGames?'Same-game legs use shared outcomes; separate games are assumed independent.':'All legs were evaluated in the same simulated game.')+'</p>'
     :draft.length?'<p class="notice">Passing-TD counted joint chance is unavailable: '+esc(ptdSimulation.reason)+' No percentage is shown. Uncalibrated research only.</p>'
     :'<p class="muted">Generate a passing-TD draft to see the counted joint chance from the shared game simulation. Uncalibrated research only. Pushes and void legs are not credited.</p>'
    :objective&&finite(objective.expectedProfit)&&finite(objective.jointWinProbability)
    ?'<p class="statsline"><strong>Model expected profit on $1: '+(objective.expectedProfit>=0?'+$':'-$')+Math.abs(objective.expectedProfit).toFixed(2)+' ('+(objective.expectedProfit>=0?'+':'')+(100*objective.expectedProfit).toFixed(1)+'% of stake). Joint '+(estimated?'estimated ':'')+'all-win chance '+(100*objective.jointWinProbability).toFixed(1)+'%.</strong> Uncalibrated research only. Pushes and void legs are not credited.'+(estimated?' Joint chance is an estimate for Anytime TD legs from model single-leg probabilities; no simulated Anytime TD outcomes exist.':'')+'</p>'
    :'<p class="muted">Model expected profit and joint win chance are unavailable because no TD single-leg probability or simulation outcome exists; no probability was invented. Uncalibrated research only. Pushes and void legs are not credited.</p>';
   host.innerHTML='<p class="muted">'+intro+'</p>'+
    objectiveNote+
    '<label>'+legLabel+'<select data-td-parlay-count>'+Array.from({length:9},(_,i)=>i+2).map(n=>'<option value="'+n+'"'+(n===count?' selected':'')+'>'+n+' players</option>').join('')+'</select></label>'+
    '<p class="pill">'+count+' '+pill+'</p><button type="button" class="primary" data-td-parlay-generate'+(!ready(s)?' disabled':'')+'>'+buttonLabel+'</button>'+
    '<p class="statsline" data-td-parlay-status role="status">'+esc(message||(!ready(s)?s.reason||statusDefault:statusDesc))+'</p>'+
    '<div data-td-parlay-legs>'+draft.map((c,i)=>{
     const q=odds.get(c.key)||'',questionable=[c.p.availability,c.p.injuryReportStatus].some(v=>String(v).toUpperCase()==='QUESTIONABLE');
     const practice=String(c.p.injuryPracticeStatus||'').toUpperCase();
     const weather=options.describeWeather?.(c.fixture,ptd?'passTDs':'anytime_td',now());
     const legTitle=ptd?'Projection: '+(finite(c.projection)?c.projection.toFixed(2):'unavailable')+' passing touchdowns':'Anytime rushing / receiving TD';
     const legSim=ptd?ptdSimulation?.legs.find(x=>x.c.key===c.key)?.r:null;
     const legSimulation=ptd?(legSim?.ok?'<p class="statsline"><strong>Simulated at '+esc(legSim.label)+': '+(100*legSim.rate).toFixed(1)+'% wins.</strong> <span class="muted">Uncalibrated model frequency; same-game legs share this draw.</span></p>':'<p class="notice">Passing-TD simulation unavailable for '+esc(c.p.player)+': '+esc(legSim?.reason||'no shared outcomes')+'. No percentage is shown.</p>'):'';
     return '<section class="nfl-parlay-leg" data-td-parlay-key="'+esc(c.key)+'"><div class="row"><strong>Leg '+(i+1)+' · '+esc(c.p.player)+'</strong><span class="pill">'+c.researchScore+'/100</span></div>'+
      '<p class="statsline">'+esc(c.fixture.away+' @ '+c.fixture.home)+' · '+esc(c.p.pos)+'</p><p class="statsline"><strong>'+esc(legTitle)+'</strong></p>'+legSimulation+
      (weather?'<p class="statsline nfl-prop-weather">'+esc(weather)+'</p>':'')+
      (questionable?'<p class="notice">QUESTIONABLE · confirm the official active list.</p>':'')+
      (/DNP|LIMITED/.test(practice)?'<p class="notice">Practice report: '+esc(practice.replace('_PRACTICE',''))+'. Game-day status requires confirmation.</p>':'')+
      '<label>Book American odds · optional<input type="text" data-td-parlay-odds="'+esc(c.key)+'" value="'+esc(q)+'" placeholder="+150 or -110" aria-label="'+(ptd?'Passing TD':'Anytime TD')+' odds for '+esc(c.p.player)+'"></label></section>';
    }).join('')+'</div>'+
    (draft.length?'<label>Book’s combined American odds<input type="text" data-td-parlay-combined value="'+esc(combinedOdds)+'" placeholder="Enter the book’s combined price" aria-label="Combined '+(ptd?'passing TD':'anytime TD')+' parlay odds"></label>'+
     '<label>Stake ($)<input type="number" min="0.01" max="100000" step="0.01" data-td-parlay-stake value="'+esc(stake)+'" aria-label="'+(ptd?'Passing TD':'Anytime TD')+' parlay stake"></label>'+
     '<div class="statsline" data-td-parlay-result aria-live="polite">'+payoutHTML()+'</div>'+
     '<p class="muted">'+(ptd?'Passing-TD legs use shared game simulation outcomes at the fresh Hard Rock main line, or at 1+ passing touchdowns when no fresh main line is available. Missing passing-TD history blocks that leg. Confirm game-day actives and the book’s parlay rules.':'A combined Anytime TD hit percentage is unavailable because the current simulator does not model Anytime TD outcomes. Confirm game-day actives and the book’s parlay rules.')+'</p>'+
     '<button type="button" class="smallbtn" data-td-parlay-add'+(draft.length!==count?' disabled':'')+'>Add '+count+' '+(ptd?'passing TD':'anytime TD')+' legs to Quick Slip</button>':'');
  }
  function refresh(){
   const s=state(),changed=s.signature!==signature;
   const invalid=draft.length&&(!ready(s)||fingerprint(selection(s).legs)!==draftFingerprint);
   if(changed||invalid){const hadDraft=draft.length;draft=[];draftFingerprint='';selectionResult=null;odds.clear();combinedOdds='';signature=s.signature;message=hadDraft?(ptd?'The passing-TD board changed. Generate a fresh draft.':'The TD board changed. Generate a fresh draft.'):'';render()}
   else if(lastReady!==ready(s))render();
   lastReady=ready(s);
  }
  function generate(){
   refresh();const s=state(),result=selection(s);
   if(!ready(s)){message=result.reason;render();return []}
   draft=result.legs;draftFingerprint=fingerprint(draft);selectionResult=result;combinedOdds='';
   message=result.shortfall?result.reason:'Draft ready. Check active status and your book’s prices. Model expected profit and joint win chance are uncalibrated research only; pushes and void legs are not credited.';render();return draft;
  }
  function update(){
   if(!current()){refresh();return}
   const result=host.querySelector?.('[data-td-parlay-result]');
   if(result)result.innerHTML=payoutHTML();else render();
  }
  function setOdds(key,value){
   if(!current()||!draft.some(c=>c.key===key)){refresh();return false}
   const entered=typeof value==='string'||typeof value==='number'?String(value):'';
   const changed=(odds.get(key)||'')!==entered;odds.set(key,entered);
   const input=Array.from(host.querySelectorAll?.('[data-td-parlay-odds]')||[]).find(n=>n.dataset.tdParlayOdds===key);if(input&&input.value!==entered)input.value=entered;
   if(changed){combinedOdds='';const combined=host.querySelector?.('[data-td-parlay-combined]');if(combined)combined.value=''}
   update();return true;
  }
  function add(){
   const fresh=current();
   if(!fresh||fresh.rows.length!==count){refresh();message=count+(ptd?' current qualifying passing-TD plays are required. Generate the latest draft.':' current qualifying TD scorers are required. Generate the latest draft.');render();return false}
   const ptdCheck=ptd?passingTdSimulation(state()):null;
   if(ptd&&ptdCheck&&!ptdCheck.ok&&ptdCheck.blocked){message='Passing-TD leg blocked: '+ptdCheck.reason;render();return false}
   const checked=fresh.rows.map(c=>({c,raw:odds.get(c.key)||'',price:pricing.quote(odds.get(c.key)),sim:ptd?ptdCheck?.legs.find(x=>x.c.key===c.key)?.r:null}));
   if(checked.some(row=>row.raw.trim()&&!row.price)||String(combinedOdds).trim()&&!pricing.quote(combinedOdds)){message='Check the entered American odds before saving.';render();return false}
   const combined=pricing.quote(combinedOdds);
   for(const {c,price,sim}of checked)options.quickSlip.add({sport:'NFL',game:c.fixture.away+' @ '+c.fixture.home,gameId:gameId(c),
    player:c.p.player,playerId:String(c.p.player_id),team:c.p.team,opponent:c.p.opp,market:c.d.label,marketKey:ptd?'passTDs':'anytime_td',
    side:ptd?(sim?.ok&&sim.side==='over'?'over':'at_least'):'winner',line:ptd?(sim?.ok?sim.line:null):null,recommendationLine:ptd?(sim?.ok?sim.line:null):null,recommendation:ptd?'Passing touchdowns projection':'Anytime rushing / receiving TD',researchScore:c.researchScore,scenarioRate:ptd?(sim?.ok?sim.rate:null):null,
    ...(price?{americanOdds:price.american}:{}),...(combined?{parlayCombinedOdds:combined.american}:{}),parlayType:ptd?(count===5?'pass_td_top5':'pass_td'):(count===5?'anytime_td_top5':'anytime_td'),parlaySize:count,
    notes:(ptd?'Passing-TD leg settled from shared game simulation outcomes at '+(sim?.ok?sim.label:'the available threshold')+'. Game-day status and book acceptance require confirmation. Uncalibrated research only; pushes and void legs are not credited.':'Anytime TD matchup ranking. Game-day status and book acceptance require confirmation. No simulated TD probability is supplied. Uncalibrated research only; pushes and void legs are not credited.')});
   message='Added '+count+(ptd?' passing TD':' anytime TD')+' legs to Quick Slip. Existing selections were retained.';render();return true;
  }
  function input(event){
   const data=event.target.dataset;
   if(data.tdParlayOdds)setOdds(data.tdParlayOdds,event.target.value);
   if(Object.hasOwn(data,'tdParlayCombined')){combinedOdds=event.target.value;update()}
   if(Object.hasOwn(data,'tdParlayStake')){stake=event.target.value;update()}
  }
  function setCount(value){
   const next=Number(value);
   if(!Number.isInteger(next)||next<2||next>10||next===count||destroyed)return false;
   count=next;draft=[];draftFingerprint='';selectionResult=null;odds.clear();combinedOdds='';message='Generate a draft for '+count+' players.';render();return true;
  }
  function finite(value){return typeof value==='number'&&Number.isFinite(value)}
  function change(event){if(Object.hasOwn(event.target.dataset,'tdParlayCount'))setCount(event.target.value)}
  function click(event){const button=event.target.closest?.('button');if(!button)return;if(Object.hasOwn(button.dataset,'tdParlayGenerate'))generate();if(Object.hasOwn(button.dataset,'tdParlayAdd'))add()}
  host.addEventListener('click',click);host.addEventListener('input',input);host.addEventListener('change',change);refresh();
  return {refresh,generate,setCount,setOdds,add,getDraft:()=>draft.map(c=>({...c})),destroy(){destroyed=true;host.removeEventListener('click',click);host.removeEventListener('input',input);host.removeEventListener('change',change)}};
 }
 return {create};
});
