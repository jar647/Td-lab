/* Private market context alongside the independent simulation. */
(function(root,factory){
 const api=factory(root);
 if(typeof module==='object'&&module.exports)module.exports=api;
 root.PropShopGameMarket=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(root){
 'use strict';
 const NUMERIC_FIELDS=['homeML','awayML','homeATS','awayATS','homeSpread','total','over','under'];
 const validPrice=p=>Number.isSafeInteger(p)&&Math.abs(p)>=100&&Math.abs(p)<=100000;
 const validLine=n=>Number.isFinite(n)&&Number.isInteger(2*n);
 const stamp=x=>Date.parse(x);
 const fresh=(q,event,now)=>q?.bookmaker==='hardrockbet'&&String(q.provider_event_id)===String(event.provider_event_id)&&
  stamp(q.commence_time)===stamp(event.commence_time)&&stamp(event.commence_time)>now&&Number.isFinite(stamp(q.observed_at))&&
  stamp(q.observed_at)<=now&&now-stamp(q.observed_at)<=900000&&validPrice(q.american_odds)&&q.line_type==='main'&&!q.player_name;

 function mainMarkets(event,quotes,now=Date.now()){
  if(!event?.home||!event?.away||event.home===event.away||!Number.isFinite(stamp(event.commence_time))||stamp(event.commence_time)<=now)return null;
  const raw={},used=[],labels={};
  const pair=(market,sides,validate)=>{
   const list=(quotes||[]).filter(q=>q.market===market&&fresh(q,event,now));
   const groups=sides.map(s=>list.filter(q=>q.side===s));
   // An ambiguous side/line or price is never resolved by preference.
   if(groups.some(group=>group.length!==1))return null;
   const [a,b]=groups.map(g=>g[0]);
   if(!validate(a,b))return null;
   used.push(a,b);return [a,b];
  };
  const ml=pair('h2h',[event.home,event.away],(a,b)=>a.line==null&&b.line==null);
  if(ml){raw.homeML=ml[0].american_odds;raw.awayML=ml[1].american_odds;labels.homeML=event.home+' ML';labels.awayML=event.away+' ML'}
  const ats=pair('spreads',[event.home,event.away],(a,b)=>validLine(a.line)&&validLine(b.line)&&a.line===-b.line);
  if(ats){raw.homeSpread=ats[0].line;raw.homeATS=ats[0].american_odds;raw.awayATS=ats[1].american_odds;
   labels.homeATS=event.home+' '+(ats[0].line>0?'+':'')+ats[0].line;labels.awayATS=event.away+' '+(ats[1].line>0?'+':'')+ats[1].line}
  const total=pair('totals',['Over','Under'],(a,b)=>validLine(a.line)&&a.line>0&&a.line===b.line);
  if(total){raw.total=total[0].line;raw.over=total[0].american_odds;raw.under=total[1].american_odds;labels.over='Over '+raw.total;labels.under='Under '+raw.total}
  if(!used.length)return null;
  return {raw,labels,observedAt:Math.min(...used.map(q=>stamp(q.observed_at))),
   expiresAt:Math.min(stamp(event.commence_time),...used.map(q=>stamp(q.observed_at)+900000))};
 }
 // Market-constrained reference distribution, not an independent edge.
 // The old 50/50 spread-mean adjustment retained the independent model's
 // systematic margin compression and never constrained cover probability.
 // Instead, iteratively project complete score outcomes onto the prices'
 // conditional probabilities. Each projection preserves its push mass,
 // then subsequent projections reconcile the other available markets.
 // This is conditional probability raking on the original score support;
 // fail closed on poor support or conflicting constraints.
 function marketProjection(result,snapshot,now=Date.now()){
  const raw=snapshot?.raw,sim=result?.simulated;
  if(!raw||!sim||!Number.isFinite(snapshot.expiresAt)||snapshot.expiresAt<=now||result.runCount!==100000||result.audit?.passed!==true||
     ![sim.home,sim.away,raw.homeSpread].every(Number.isFinite)||!validLine(raw.homeSpread)||!validPrice(raw.homeATS)||!validPrice(raw.awayATS))return null;
  const implied=p=>p<0?-p/(100-p):100/(p+100);
  const constraints=[];
  function add(key,price1,price2,outcome){
   if(!validPrice(price1)||!validPrice(price2))return false;
   const h=implied(price1),a=implied(price2);
   constraints.push({key,target:h/(h+a),outcome});return true;
  }
  add('ats',raw.homeATS,raw.awayATS,(h,a)=>Math.sign(h-a+raw.homeSpread));
  if(Object.hasOwn(raw,'homeML')||Object.hasOwn(raw,'awayML')){
   if(!add('ml',raw.homeML,raw.awayML,(h,a)=>Math.sign(h-a)))return null;
  }
  if(['total','over','under'].some(k=>Object.hasOwn(raw,k))){
   if(!validLine(raw.total)||raw.total<=Math.abs(raw.homeSpread)||!add('total',raw.over,raw.under,(h,a)=>Math.sign(h+a-raw.total)))return null;
  }
  const rows=[];let count=0,hm=0,am=0;
  for(const [key,n] of Object.entries(result.scoreBins?.joint||{})){
   if(!/^\d+,\d+$/.test(key)||!Number.isSafeInteger(n)||n<=0)return null;
   const [h,a]=key.split(',').map(Number);
   if(!Number.isSafeInteger(h)||!Number.isSafeInteger(a))return null;
   rows.push({h,a,n,w:n,outcomes:constraints.map(c=>c.outcome(h,a))});count+=n;hm+=h*n;am+=a*n;
  }
  if(count!==result.runCount||Math.abs(hm/count-sim.home)>.051||Math.abs(am/count-sim.away)>.051)return null;
  const tol=1e-6;
  function totals(j){
   let win=0,loss=0,push=0;
   for(const r of rows){const o=r.outcomes[j];if(o>0)win+=r.w;else if(o<0)loss+=r.w;else push+=r.w;}
   return {win,loss,push,decided:win+loss};
  }
  function error(){
   let max=0;
   for(let j=0;j<constraints.length;j++){const s=totals(j);if(!(s.win>0&&s.loss>0))return Infinity;max=Math.max(max,Math.abs(s.win/s.decided-constraints[j].target));}
   return max;
  }
  // Each update makes one conditional market exactly match while leaving
  // its push weight unchanged. Repeated sweeps converge to compatible
  // constraints. A contradictory book snapshot cannot manufacture support.
  let err=error();
  for(let k=0;k<250&&err>tol;k++){
   for(let j=0;j<constraints.length;j++){
    const s=totals(j),p=constraints[j].target;
    if(!(s.win>0&&s.loss>0))return null;
    const up=p*s.decided/s.win,down=(1-p)*s.decided/s.loss;
    for(const r of rows){const o=r.outcomes[j];r.w*=o>0?up:o<0?down:1;}
   }
   err=error();
   if(!Number.isFinite(err))return null;
  }
  if(err>tol)return null;
  let z=0,ss=0,h=0,a=0,win=0,loss=0,tie=0;
  for(const r of rows){
   if(!Number.isFinite(r.w)||r.w<0)return null;
   z+=r.w;ss+=r.w*r.w/r.n;h+=r.h*r.w;a+=r.a*r.w;
   if(r.h>r.a)win+=r.w;else if(r.h<r.a)loss+=r.w;else tie+=r.w;
  }
  const effective=z*z/ss;
  if(!Number.isFinite(effective)||effective<count*.25||!(z>0))return null;
  const markets={};
  for(let j=0;j<constraints.length;j++){
   const s=totals(j);markets[constraints[j].key]={win:s.win/z,loss:s.loss/z,push:s.push/z,
    conditionalWin:s.win/s.decided,marketFair:constraints[j].target};
  }
  return {method:'market-constrained-score-reference-v1',expiresAt:snapshot.expiresAt,margin:(h-a)/z,total:(h+a)/z,home:h/z,away:a/z,
   homeWin:win/z,awayWin:loss/z,tie:tie/z,effectiveSamples:effective,markets,
   marginDifference:(hm-am)/count+raw.homeSpread,totalDifference:Number.isFinite(raw.total)?(hm+am)/count-raw.total:null};
 }
 // Adapt the private odds client snapshot used by the inline NFL/NBA pages.
 // No manual or expired input is upgraded to a verified market reference.
 function fromGameMarket(result,snapshot,gameDate,now=Date.now()){
  const observed=stamp(snapshot?.observedAt),start=stamp(gameDate);
  if(!snapshot?.groups?.includes('spreads')||!Number.isFinite(observed)||observed>now||!Number.isFinite(start)||start<=now)return null;
  const raw=snapshot.market;
  if(!raw||result?.market?.homeSpread!==raw.homeSpread)return null;
  if(!Array.isArray(result.markets)||!['homeATS','awayATS'].every(k=>result.markets.some(m=>m.key===k&&m.price===raw[k])))return null;
  return marketProjection(result,{raw,expiresAt:Math.min(start,observed+900000)},now);
 }
 // Prior-only NFL odds-assisted margin model. The independent score simulation,
 // odds reference, player props and selection gates are not changed.
 // Features and ridge penalty fixed in 2021–22; 2023–26 replay is diagnostic.
 const assistVersion='nfl-odds-assisted-margin-v1';
 const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
 const features=(candidate,book)=>[1,(candidate-book)/10,book/10];
 const roundEven=x=>{const f=Math.floor(x);return x-f===.5?(f%2===0?f:f+1):Math.round(x)};
 const ridgeFit=(A,b)=>{
  const m=A.map((r,i)=>[...r,b[i]]);
  for(let i=0;i<3;i++){
   const pivot=m[i][i];if(!Number.isFinite(pivot)||Math.abs(pivot)<1e-12)return null;
   for(let k=i;k<=3;k++)m[i][k]/=pivot;
   for(let j=0;j<3;j++)if(j!==i){const v=m[j][i];for(let k=i;k<=3;k++)m[j][k]-=v*m[i][k];}
  }
  return m.map(r=>r[3]);
 };
 function oddsAssistedNFL(model,result,snapshot,audit,now=Date.now()){
  const id=/^(\d{4})_(\d{2})_/.exec(String(model?.id||''));
  const raw=snapshot?.raw,candidate=model?.scoreCandidate?.margin;
  if(model?.sport!=='NFL'||!id||model.lineupScenario?.available!==true||model.scoreCandidate?.version!=='opponent-score-ridge-v1'||
     !Number.isFinite(candidate)||Math.abs(candidate)>60||!raw||!validLine(raw.homeSpread)||Math.abs(raw.homeSpread)>60||
     !validPrice(raw.homeATS)||!validPrice(raw.awayATS)||!Number.isFinite(snapshot.expiresAt)||now>=snapshot.expiresAt||
     !Number.isFinite(stamp(model.date))||now>=stamp(model.date)||result?.runCount!==100000||result.audit?.passed!==true||
     audit?.model_version!=='opponent-score-ridge-v1'||!Array.isArray(audit.records))return null;
  const season=Number(id[1]),week=Number(id[2]),before=r=>r.season<season||r.season===season&&r.week<week;
  const records=audit.records.filter(r=>Number.isInteger(r.season)&&Number.isInteger(r.week)&&before(r));
  if(records.length<400||records.some(r=>!r.game_id||r.game_id===model.id||!Number.isFinite(r.market_margin)||
     Math.abs(r.market_margin)>60||!Number.isFinite(r.candidate_margin)||!Number.isInteger(r.actual_margin))||
     new Set(records.map(r=>r.game_id)).size!==records.length)return null;
  records.sort((a,b)=>a.season-b.season||a.week-b.week||String(a.game_id).localeCompare(String(b.game_id)));
  const A=[[50,0,0],[0,50,0],[0,0,50]],b=[0,0,0],residuals=[];
  let seen=0;
  const correction=(candidate,book,beta)=>clamp(features(candidate,book).reduce((sum,x,i)=>sum+x*beta[i],0),-2,2);
  for(let i=0;i<records.length;){
   let j=i+1;while(j<records.length&&records[j].season===records[i].season&&records[j].week===records[i].week)j++;
   const beta=seen>=150?ridgeFit(A,b):[0,0,0];if(!beta)return null;
   // Forecast the whole week before any of its final scores enter the fit.
   for(let k=i;k<j;k++){const r=records[k];residuals.push(r.actual_margin-r.market_margin-correction(r.candidate_margin,r.market_margin,beta));}
   for(let k=i;k<j;k++){const r=records[k],x=features(r.candidate_margin,r.market_margin),y=r.actual_margin-r.market_margin;
    for(let u=0;u<3;u++){b[u]+=x[u]*y;for(let v=0;v<3;v++)A[u][v]+=x[u]*x[v];}seen++;
   }
   i=j;
  }
  const beta=ridgeFit(A,b);if(!beta)return null;
  const book=-raw.homeSpread,delta=correction(candidate,book,beta),margin=book+delta;
  const average=residuals.reduce((a,b)=>a+b,0)/residuals.length;
  let wins=0,losses=0,pushes=0;
  for(const e of residuals){const settle=roundEven(margin+e-average)+raw.homeSpread;
   if(settle>0)wins++;else if(settle<0)losses++;else pushes++;
  }
  if(!(wins+losses))return null;
  return {version:assistVersion,status:'RESEARCH_ONLY',margin,bookMargin:book,adjustment:delta,
   homeCover:wins/(wins+losses),awayCover:losses/(wins+losses),push:pushes/residuals.length,trainingGames:seen,
   expiresAt:Math.min(snapshot.expiresAt,stamp(model.date))};
 }
 async function loadNFLAssist(model,result,snapshot,now=Date.now(),fetchImpl=root.fetch){
  if(model?.sport!=='NFL'||model.lineupScenario?.available!==true||!snapshot?.raw||typeof fetchImpl!=='function')return null;
  // The optional assistance must never strand already-computed independent results.
  // Race both response headers and JSON body against the same deadline.
  const controller=typeof AbortController==='function'?new AbortController():null;
  let timer;
  try{
   const timeout=new Promise(resolve=>{timer=setTimeout(()=>{resolve(null);controller?.abort();},2500);});
   const request=(async()=>{try{
    const r=await fetchImpl('./data/nfl_score_model_audit.json',{cache:'no-store',...(controller?{signal:controller.signal}:{})});
    if(!r.ok)return null;
    const audit=await r.json();return oddsAssistedNFL(model,result,snapshot,audit,now);
   }catch{return null;}})();
   return await Promise.race([request,timeout]);
  }finally{clearTimeout(timer);}
 }
 function inlineNFLAssist(model,result,snapshot,now=Date.now(),fetchImpl=root.fetch){
  const observed=stamp(snapshot?.observedAt),start=stamp(model?.date),raw=snapshot?.market;
  if(!snapshot?.groups?.includes('spreads')||!Number.isFinite(observed)||observed>now||!Number.isFinite(start)||start<=now||
     !raw||result?.market?.homeSpread!==raw.homeSpread||!Array.isArray(result.markets)||
     !['homeATS','awayATS'].every(k=>result.markets.some(m=>m.key===k&&m.price===raw[k])))return Promise.resolve(null);
  return loadNFLAssist(model,result,{raw,expiresAt:Math.min(start,observed+900000)},now,fetchImpl);
 }
 // In inline simulators, all odds-dependent rows share the oldest quote's
 // expiration. Hide them at expiry rather than presenting stale prices as fresh.
 const inlineTimers=new WeakMap();
 function cancelInlineQuote(host){
  if(!host)return;
  const previous=inlineTimers.get(host);
  if(previous){root.clearTimeout?.(previous.timer);inlineTimers.delete(host);}
 }
 function trackInlineQuote(host,status,snapshot,gameDate,clock=Date.now){
  if(!host)return;
  cancelInlineQuote(host);
  if(!snapshot?.groups?.length||host.dataset?.privateGameResult!=='true')return;
  const expiresAt=Math.min(stamp(gameDate),stamp(snapshot.observedAt)+900000);
  const entry={timer:null};
  inlineTimers.set(host,entry);
  const expire=()=>{
   if(inlineTimers.get(host)!==entry)return;
   if(host.dataset?.privateGameResult!=='true'){inlineTimers.delete(host);return;}
   if(Number.isFinite(expiresAt)&&clock()<expiresAt){entry.timer=root.setTimeout(expire,expiresAt-clock());return;}
   inlineTimers.delete(host);
   delete host.dataset.privateGameResult;
   host.textContent='Private game odds expired. Run the simulation again for current prices.';
   if(status)status.textContent='Pregame odds snapshot expired.';
  };
  expire();
 }
 function compare(model,result,snapshot,now=Date.now(),analyze=root.CookGameOddsManualReview?.analyze){
  if(!model||!Number.isFinite(stamp(model.date))||!snapshot||!Number.isFinite(snapshot.expiresAt)||now>=snapshot.expiresAt||now>=stamp(model.date)||result?.runCount!==100000||result?.audit?.passed!==true||typeof analyze!=='function')return null;
  // Use only the already-completed score distribution. No simulated PLAY labels.
  const input=Object.fromEntries(NUMERIC_FIELDS.filter(k=>Object.hasOwn(snapshot.raw,k)).map(k=>[k,String(snapshot.raw[k])]));
  const reviewed=analyze(model,result,input,now);
  if(!Array.isArray(reviewed?.rows))return null;
  const rows=reviewed.rows.filter(r=>Object.hasOwn(input,r.key)&&Number(r.price)===snapshot.raw[r.key]&&
   Number.isFinite(r.win)&&r.win>=0&&r.win<=1&&Number.isFinite(r.breakEven)&&r.breakEven>=0&&r.breakEven<=1&&Number.isFinite(r.push)&&r.push>=0&&r.push<=1)
   .map(r=>{
    const ats=r.key==='homeATS'||r.key==='awayATS';
    const row={label:snapshot.labels[r.key],price:Number(r.price),win:r.win,push:r.push,breakEven:r.breakEven,edge:r.win-r.breakEven};
    if(!ats)return row;
    // Mutually exclusive cover probabilities conditional on a decided game.
    // The price-derived reference is not a calibrated prediction.
    const implied=p=>p<0?-p/(100-p):100/(p+100);
    const a=snapshot.raw.homeATS,b=snapshot.raw.awayATS;
    const ns=validPrice(a)&&validPrice(b)?implied(a)+implied(b):0;
    return {...row,ats:true,marketFair:ns?implied(snapshot.raw[r.key])/ns:null,
      conditionalCover:r.push<1&&r.win<=1-r.push+1e-9?r.win/(1-r.push):null};
   });
  return rows.length?{rows,observedAt:snapshot.observedAt,expiresAt:Math.min(snapshot.expiresAt,stamp(model.date))}:null;
 }
 function mount(host,{getCurrent,clock=Date.now,auth=()=>root.CookGameCaptureConfig,oddsAPI=root.PropShopPrivateOdds}={}){
  if(!host||typeof getCurrent!=='function'||!oddsAPI)return {refresh:async()=>{},reset:()=>{}};
  const status=document.createElement('p');status.className='muted';status.setAttribute('role','status');
  const refreshButton=document.createElement('button');refreshButton.type='button';refreshButton.textContent='Refresh Hard Rock prices';
  const output=document.createElement('div');output.style.overflowX='auto';
  host.append(refreshButton,status,output);
  const client=oddsAPI.createClient({credential:()=>auth()?.credential()});
  let revision=0,shown=null;
  const reset=()=>{
   revision++;shown=null;output.replaceChildren();refreshButton.disabled=!auth()?.signedIn?.()||!getCurrent()?.model;
   status.textContent=auth()?.signedIn?.()?'Run a pregame simulation to compare fresh Hard Rock lines.':'Sign in using your existing account to view private odds.';
  };
  const current=(context,token)=>{const c=getCurrent();return token===revision&&auth()?.signedIn?.()===true&&c?.model===context.model&&c?.result===context.result};
  async function refresh(){
   reset();const context=getCurrent();
   if(!auth()?.signedIn?.()||!context?.model||!context.result||stamp(context.model.date)<=clock())return;
   const token=revision,model=context.model,sport=model.sport==='NFL'?'football_nfl':model.sport==='NBA'?'basketball_nba':null;
   if(!sport)return;
   refreshButton.disabled=true;status.textContent='Reading private pregame prices…';
   try{
    const starts=stamp(model.date);
    const events=(await client.events(sport)).filter(e=>Math.abs(stamp(e.commence_time)-starts)<=1800000);
    if(!current(context,token))return;
    const fixture={home:model.home,away:model.away,...(model.sport==='NFL'?{kickoff_at:model.date}:{date:model.date})};
    const event=oddsAPI.matchEvent(fixture,events);
    if(!event){status.textContent='No uniquely matched fresh Hard Rock fixture.';return}
    const quotes=await client.board(sport,event.provider_event_id);
    if(!current(context,token))return;
    const snapshot=mainMarkets(event,quotes,clock());
    const comparison=compare(model,context.result,snapshot,clock());
    const contextProjection=marketProjection(context.result,snapshot,clock());
    const assisted=await loadNFLAssist(model,context.result,snapshot,clock());
    if(!current(context,token))return;
    if(snapshot&&clock()>=snapshot.expiresAt){status.textContent='Pregame odds snapshot expired.';return;}
    if(!comparison){status.textContent='No complete fresh main-market price pairs available.';return}
    shown={context,expiresAt:comparison.expiresAt};
    const f=p=>(100*p).toFixed(1)+'%';
    status.textContent='Fresh Hard Rock main lines · observed '+new Date(comparison.observedAt).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})+'. Independent simulation and market-informed research shown below.';
    const table=document.createElement('table');table.style.width='100%';table.setAttribute('aria-label','Private Hard Rock market comparison');
    const head=document.createElement('tr');
    for(const title of ['Selection','Odds','Simulated win','Break-even*','Difference']){const cell=document.createElement('th');cell.scope='col';cell.textContent=title;head.append(cell)}
    table.append(head);
    for(const row of comparison.rows.filter(r=>!r.ats)){const tr=document.createElement('tr');for(const value of [row.label,row.price>0?'+'+row.price:String(row.price),f(row.win),f(row.breakEven),(row.edge>=0?'+':'')+(100*row.edge).toFixed(1)+' pp']){
     const cell=document.createElement('td');cell.textContent=value;tr.append(cell);
    }table.append(tr)}
    const note=document.createElement('p');note.className='muted';note.textContent='*Break-even accounts for simulated pushes. Differences are uncalibrated research, not verified edges. Confirm line availability and price in your Hard Rock app.';
    if(comparison.rows.some(r=>!r.ats))output.append(table,note);
    const atsRows=comparison.rows.filter(r=>r.ats);
    if(atsRows.length){
     const title=document.createElement('h3');title.textContent='ATS · independent simulator vs book';
     const atsTable=document.createElement('table');atsTable.style.width='100%';atsTable.setAttribute('aria-label','Spread reference, no ATS selection');
     const hr=document.createElement('tr');
     for(const label of ['Spread','Simulator cover (research)*','Book fair cover*','Push','Odds']){const th=document.createElement('th');th.scope='col';th.textContent=label;hr.append(th)}
     atsTable.append(hr);
     for(const row of atsRows){const tr=document.createElement('tr');
      const ats=contextProjection?.markets?.ats;
      const ref=ats?(row.label===snapshot.labels.homeATS?ats.conditionalWin:1-ats.conditionalWin):null;
      for(const value of [row.label,row.conditionalCover===null?'—':f(row.conditionalCover),ref===null?'—':f(ref),f(row.push),row.price>0?'+'+row.price:String(row.price)]){const td=document.createElement('td');td.textContent=value;tr.append(td)}
      atsTable.append(tr);
     }
     const explanation=document.createElement('p');explanation.className='warn';explanation.textContent=contextProjection?'HOLD both sides · *Conditional on a non-push result. Simulator cover is from independent outcomes. Book fair removes the bookmaker margin. Simulator ATS is unvalidated.':'HOLD both sides · A coherent market-conditioned distribution could not be constructed from these score outcomes and quotes. Independent cover is unvalidated; no spread selection.';
     output.append(title,atsTable,explanation);
    }
    if(assisted){
     const title=document.createElement('h3');title.textContent='NFL odds-assisted spread forecast';
     const details=document.createElement('p');details.textContent='Projected home margin '+assisted.margin.toFixed(1)+' · '+model.home+' cover '+f(assisted.homeCover)+' · '+model.away+' cover '+f(assisted.awayCover)+' · push '+f(assisted.push)+'.';
     const caution=document.createElement('p');caution.className='muted';caution.textContent='Historical margin model, '+assisted.trainingGames+' earlier games. Cover excludes pushes; research only. Does not establish an edge or change the independent simulation.';
     output.append(title,details,caution);
    }
    if(contextProjection){
     const title=document.createElement('h3');title.textContent='Market-conditioned game score reference';
     const scores=document.createElement('p');
     scores.textContent=model.away+' '+contextProjection.away.toFixed(1)+' at '+model.home+' '+contextProjection.home.toFixed(1)+
      ' · Home margin '+contextProjection.margin.toFixed(1)+' · Total '+contextProjection.total.toFixed(1)+
      ' · Home win '+f(contextProjection.homeWin)+' · Away win '+f(contextProjection.awayWin);
     const method=document.createElement('p');method.className='muted';
     method.textContent='Complete score outcomes reweighted to reconcile the available no-vig spread, moneyline and total probabilities. Scores and win probabilities use the same distribution. This is a market reference, not an independently validated forecast or betting edge. Player props and ATS eligibility are unchanged. Independent model minus book: home margin '+
      contextProjection.marginDifference.toFixed(1)+(contextProjection.totalDifference===null?'':', total '+contextProjection.totalDifference.toFixed(1))+'.';
     output.append(title,scores,method);
    }
   }catch(_){if(current(context,token))status.textContent='Private market comparison unavailable. Refresh or sign in again.'}
   finally{if(current(context,token))refreshButton.disabled=false}
  }
  refreshButton.addEventListener('click',()=>{client.clear();refresh()});
  root.addEventListener?.('prop-shop-auth-change',()=>{client.clear();reset();if(auth()?.signedIn?.()&&getCurrent()?.model)refresh()});
  root.addEventListener?.('pagehide',()=>{client.clear();reset()});
  root.setInterval?.(()=>{if(shown&&(!current(shown.context,revision)||clock()>=shown.expiresAt)){reset();if(auth()?.signedIn?.()&&getCurrent()?.model)status.textContent='Stored quote expired. Refresh for current prices.'}},1000);
  reset();
  return {refresh,reset};
 }
 return {mainMarkets,compare,marketProjection,fromGameMarket,oddsAssistedNFL,inlineNFLAssist,trackInlineQuote,cancelInlineQuote,mount};
});

