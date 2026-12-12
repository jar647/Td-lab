'use strict';
(() => {
 const el=id=>document.getElementById(id);
 const api=globalThis.CookGameParlay;
 const fields=el('entries');
 const status=el('status');
 const storageKey='prop-shop-game-parlay-v1';
 let active=null,loading=0,busy=false;
 const node=(tag,text)=>{const item=document.createElement(tag);if(text!==undefined)item.textContent=text;return item;};
 const option=(menu,value,text)=>{const item=node('option',text);item.value=value;menu.append(item);};
 function field(parent,label,control){
  const wrapper=node('label',label+' ');
  wrapper.append(control);parent.append(wrapper);return control;
 }
 function addCandidate(){
  if(!active||fields.children.length>=24)return;
  const row=node('div');row.className='grid leg';
  const game=field(row,'Game',node('select'));
  for(const item of active.games)option(game,item.id,item.title);
  const market=field(row,'Market',node('select'));
  for(const [value,label] of [['ATS','Spread'],['ML','Moneyline'],['TOTAL','Total']])option(market,value,label);
  const side=field(row,'Side',node('select'));
  const line=field(row,'Line',node('input'));line.type='number';line.step='.5';line.className='line';
  const odds=field(row,'Odds',node('input'));odds.type='number';odds.step='1';odds.className='line';
  const remove=node('button','Remove');remove.type='button';remove.onclick=()=>row.remove();row.append(remove);
  market.onchange=()=>{
   side.replaceChildren();
   for(const name of market.value==='TOTAL'?['over','under']:['home','away'])option(side,name,name);
   line.disabled=market.value==='ML';
  };
  market.onchange();
  row.read=()=>({gameId:game.value,market:market.value,side:side.value,
   ...(market.value==='ML'?{}:{line:line.value===''?null:line.valueAsNumber}),
   ...(odds.value===''?{}:{odds:odds.valueAsNumber})});
  fields.append(row);
 }
 const fetchData=async name=>{
  const response=await fetch('./data/'+name+'.json',{cache:'no-store'});
  if(!response.ok)throw Error(name+' unavailable');
  return response.json();
 };
 function readSaved(){
  const entries=JSON.parse(localStorage.getItem(storageKey)||'[]');
  if(!Array.isArray(entries))throw Error('Saved ticket data is invalid');
  return entries;
 }
 function nbaFinal(g){
  if(g.status!=='STATUS_FINAL')return null;
  const totals=[g.home,g.away].map(team=>{
   const rows=(g.players||[]).filter(p=>p.team===team&&!p.didNotPlay&&Number(p.stats?.MIN)>0);
   if(rows.length<5||rows.some(p=>!/^(0|[1-9]\d*)$/.test(String(p.stats?.PTS))))return null;
   return rows.reduce((sum,p)=>sum+Number(p.stats.PTS),0);
  });
  return totals.every(x=>Number.isSafeInteger(x)&&x>0)?totals:null;
 }
 function showSaved(){
  const target=el('saved');target.replaceChildren();
  let entries;
  try{entries=readSaved();}catch(error){target.textContent=error.message;return;}
  const current=entries.filter(x=>x.sport===active.sport);
  el('export').disabled=!current.length;
  if(!current.length){target.textContent='No tickets recorded in this browser.';return;}
  for(const entry of current.slice(-10).reverse()){
   const grade=api.gradeTicket(entry,active.finals);
   const grades=grade.legs;
   const net=grade.units===null?'':' · '+(grade.units>0?'+':'')+grade.units.toFixed(2)+' units';
   const panel=node('div');panel.className='leg';
   panel.append(node('strong',grade.status+net+' · '+new Date(entry.createdAt).toLocaleString()));
   for(const [i,l] of entry.legs.entries())panel.append(node('div',l.title+' · '+describe(l)+' · '+({'-1':'Loss','0':'Push','1':'Win'}[grades[i]]||'Pending')));
   target.append(panel);
  }
 }
 async function load(){
  const request=++loading,sport=el('sport').value;
  el('simulator-link').href='./game-odds.html?sport='+sport;
  active=null;el('export').disabled=true;fields.replaceChildren();el('custom').replaceChildren();el('result').replaceChildren();
  el('generate').disabled=true;el('add').disabled=true;status.textContent='Loading upcoming '+sport+' games…';
  try{
   const nba=sport==='NBA';
   const boardRequest=fetchData('game_parlay_'+sport.toLowerCase()+'_odds').catch(()=>null);
   const [feed,history,rosters,context,results]=await Promise.all(nba?
    [fetchData('nba_games'),fetchData('nba_injuries'),fetchData('nba_rosters'),fetchData('nba_game_context').catch(()=>null)]:
    [fetchData('game_picks'),fetchData('game_picks_backtest'),null,null,fetchData('game_score_results').catch(()=>null)]);
   const board=await boardRequest;
   if(request!==loading)return;
   const finals=new Map();
   if(nba){
    for(const g of feed.games||[]){const final=nbaFinal(g);if(final)finals.set(String(g.id),final);}
   }else{
    for(const [id,score] of Object.entries(results?.games||{})){
     const final=[score?.home,score?.away];
     if(final.every(x=>Number.isSafeInteger(x)&&x>=0))finals.set(id,final);
    }
   }
   const games=(feed.games||[]).filter(g=>Date.parse(nba?g.date:g.kickoff_at)>Date.now()&&(!nba||g.status==='STATUS_SCHEDULED')).map(g=>{
    const id=String(nba?g.id:g.game_id),date=nba?g.date:g.kickoff_at;
    return {id,date,home:g.home,away:g.away,title:g.away+' @ '+g.home,source:nba?{sport,game:g,feed,injuries:history,rosters,context}:
     {sport,game:g,history,meta:{season:feed.season,week:feed.week,generatedAt:feed.generated_at}}};
   }).sort((a,b)=>Date.parse(a.date)-Date.parse(b.date));
   active={sport,games,finals,board,resultSource:nba?'nba_games':'game_score_results'};
   for(const item of games){
    const label=node('label'),check=node('input');check.type='checkbox';check.value=item.id;
    label.append(check,document.createTextNode(' '+item.title));el('custom').append(label);
   }
   el('generate').disabled=!games.length;el('add').disabled=!games.length;
   const prices=api.boardCandidates(board,games,sport);
   el('price-source').options[2].disabled=!prices.length;
   el('price-source').value='simulation';
   syncPriceSource();
   status.textContent=games.length?games.length+' upcoming games.':'No upcoming games available.';
   if(games.length){addCandidate();addCandidate();}
   showSaved();
  }catch(error){if(request===loading)status.textContent=error.message;}
 }
 function simulate(item){
  return new Promise((resolve,reject)=>{
   const worker=new Worker('./game_odds_worker.js?v=game-parlay-v1');
   let timer;
   const finish=(error,result)=>{clearTimeout(timer);worker.terminate();if(error)reject(Error(error));else resolve(result);};
   const keepAlive=()=>{clearTimeout(timer);timer=setTimeout(()=>finish('No progress from the simulation worker for two minutes'),120000);};
   keepAlive();
   worker.onerror=()=>finish('Game simulation worker failed');
   worker.onmessage=({data})=>{
    if(data.error)finish(data.error);
    else if(data.result)finish(null,data.result);
    else if(data.progress){
     keepAlive();
     const {completed,total}=data.progress;
     status.textContent='Simulating '+item.title+' · '+completed.toLocaleString()+' of '+total.toLocaleString()+' draws';
    }
   };
   worker.postMessage({requestId:item.id,parlaySource:item.source,captureJointScores:true});
  });
 }
 const describe=l=>l.market==='TOTAL'?l.side.toUpperCase()+' '+l.line:l.side.toUpperCase()+' '+(l.market==='ML'?'moneyline':(l.line>0?'+':'')+l.line);
 const percent=x=>(100*x).toFixed(2)+'%';
 async function generate(){
  if(!active||busy)return;
  const source=active, mode=el('mode').value, size=Number(el('size').value);
  const selected=new Set([...el('custom').querySelectorAll(':checked')].map(x=>x.value));
  const included=new Set([...el('markets').querySelectorAll(':checked')].map(x=>x.value));
  const usingBoard=el('price-source').value==='board';
  const automatic=el('price-source').value==='simulation';
  const entered=usingBoard?api.boardCandidates(source.board,source.games,source.sport):[...fields.children].map(x=>x.read());
  const candidates=entered.filter(l=>included.has(l.market)&&(mode!=='custom'||selected.has(l.gameId)));
  el('result').replaceChildren();
  if(!included.size){status.textContent='Select at least one market.';return;}
  if(automatic&&mode==='custom'&&!selected.size){status.textContent='Select at least one custom game.';return;}
  if(!automatic&&candidates.length<size){status.textContent=usingBoard?'Pass. Too few fresh sportsbook lines.':'Pass. Enter enough eligible candidate lines for '+size+' legs.';return;}
  if(!automatic&&candidates.length>24){status.textContent='More than 24 eligible lines. Narrow your game or market filters.';return;}
  if(!automatic&&candidates.some(l=>l.market!=='ML'&&!Number.isFinite(l.line))){status.textContent='Enter a line for every included spread or total.';return;}
  busy=true;el('generate').disabled=true;el('sport').disabled=true;
  try{
   const ids=new Set(automatic?source.games.filter(g=>mode!=='custom'||selected.has(g.id)).map(g=>g.id):candidates.map(l=>l.gameId));
   const sims=[],failures=[],warnings=[];
   for(const item of source.games.filter(g=>ids.has(g.id))){
    status.textContent='Simulating '+item.title+' ('+(sims.length+failures.length+1)+' of '+ids.size+')…';
    try{
     const result=await simulate(item);
     sims.push({id:item.id,result});warnings.push(...result.warnings);
    }catch(error){failures.push(item.title+' '+error.message);}
   }
   if(!sims.length)throw Error(failures.join(' · ')||'No fresh game simulations available');
   const supported=new Set(sims.map(g=>g.id));
   const uncertain=new Set(sims.filter(g=>source.sport==='NBA'&&g.result.warnings.length).map(g=>g.id));
   const quotes={};
   const q=el('joint-price').valueAsNumber, pair=entered.slice(0,2);
   if(!automatic&&!usingBoard&&Number.isFinite(q)&&pair.length===2&&pair[0].gameId===pair[1].gameId&&!uncertain.has(pair[0].gameId)){
    const pushRule=el('push-rule').value;
    const exact={odds:q,pushRule};
    if(pushRule==='reprice'){
     for(const k of ['side','total']){
      const value=el(k+'-price').valueAsNumber;
      if(Number.isFinite(value))exact[k+'Odds']=value;
     }
    }
    quotes[api.groupKey(pair)]=exact;
   }
   const currentBoard=usingBoard?new Set(api.boardCandidates(source.board,source.games,source.sport).map(l=>api.groupKey([l]))):null;
   const settings={size,mode:mode==='same'?'same':'mixed'};
   const {best,status:verdict}=automatic?api.generateResearchSlate(sims,{...settings,markets:[...included]}):api.generate(sims,candidates.filter(l=>supported.has(l.gameId)&&(!currentBoard||currentBoard.has(api.groupKey([l])))).map(l=>uncertain.has(l.gameId)?{...l,odds:null}:l),
    {...settings,groupQuotes:quotes});
   status.textContent=(best?'Simulation complete.':verdict==='PASS_NO_POSITIVE_ESTIMATED_VALUE'?'Pass. No positive estimated value at the entered prices.':'Pass. No compatible ticket at this leg count.')+(failures.length?' Skipped '+failures.join(' · '):'');
   if(!best)return;
   const result=el('result');
   result.append(node('h2',best.estimatedEV===null?'Unpriced research':'Priced research estimate'));
   result.append(node('p','Ticket simulation confidence '+percent(best.allWin)+(automatic?'':' · All-win fair decimal odds '+best.fairAllWinDecimal.toFixed(2))));
   if(automatic)result.append(node('p','Spreads and totals are research lines derived from simulated scores. Confidence is the simulated win rate.'));
   if(best.estimatedEV!==null)result.append(node('p','Entered price, decimal '+best.sportsbookDecimal.toFixed(2)+' · Estimated return per unit '+percent(best.estimatedEV)));
   const byId=new Map(source.games.map(g=>[g.id,g]));
   const legs=best.legs.map(l=>({...l,title:byId.get(l.gameId).title,kickoff:byId.get(l.gameId).date}));
   for(const l of legs)result.append(node('p',l.title+' · '+describe(l)+' · Simulation confidence '+percent(l.win)+' · Push '+percent(l.push)+(l.odds==null?'':' · '+(l.bookmaker||'Entered odds')+' '+l.odds)));
   for(const warning of new Set(warnings))result.append(node('p',warning));
   const createdAt=Date.now();
   if(legs.some(l=>Date.parse(l.kickoff)<=createdAt))throw Error('A selected game started before the ticket could be recorded');
   const entries=readSaved();
   entries.push({sport:source.sport,createdAt,legs,allWin:best.allWin,bookPrice:best.sportsbookDecimal,estimatedEV:best.estimatedEV,settlementTerms:best.settlementTerms,models:sims.map(g=>({id:g.id,v:g.result.model}))});
   localStorage.setItem(storageKey,JSON.stringify(entries));
   showSaved();
  }catch(error){el('result').replaceChildren();status.textContent=error.message;}
  finally{busy=false;el('sport').disabled=false;el('generate').disabled=!active?.games.length;}
 }
 function exportLedger(){
  if(!active)return;
  try{
   const tickets=readSaved().filter(x=>x.sport===active.sport);
   const ids=new Set(tickets.flatMap(x=>x.legs.map(l=>l.gameId)));
   const finals=Object.fromEntries([...active.finals].filter(([id])=>ids.has(id)));
   const report={version:1,sport:active.sport,exportedAt:Date.now(),resultSource:active.resultSource,tickets,finals};
   const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}));
   const link=node('a');link.href=url;link.download='prop-shop-'+active.sport.toLowerCase()+'-game-parlays.json';link.click();
   setTimeout(()=>URL.revokeObjectURL(url),1000);
  }catch(error){status.textContent=error.message;}
 }
 function syncPriceSource(){
  const board=el('price-source').value==='board';
  el('manual-entries').hidden=el('price-source').value!=='manual';
  el('simulation-method').hidden=el('price-source').value!=='simulation';
  el('board-status').hidden=!board;
  if(board&&active)el('board-status').textContent=active.board.bookmaker+' · Full-game quotes · Updated '+new Date(active.board.generatedAt).toLocaleString();
 }
 el('price-source').onchange=syncPriceSource;
 fields.onchange=()=>{el('joint-price').value='';};
 el('export').onclick=exportLedger;
 el('push-rule').onchange=()=>{el('push-prices').hidden=el('push-rule').value!=='reprice';};
 el('add').onclick=addCandidate;el('generate').onclick=generate;el('sport').onchange=load;
 el('mode').onchange=()=>{
  const mode=el('mode').value;
  el('custom').hidden=mode!=='custom';
  for(const option of el('size').options)option.disabled=mode==='same'&&option.value!=='2';
  if(mode==='same')el('size').value='2';
 };
 const requested=new URLSearchParams(location.search).get('sport')?.toUpperCase();
 if(['NFL','NBA'].includes(requested))el('sport').value=requested;
 load();
})();
