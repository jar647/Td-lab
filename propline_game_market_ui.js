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
 // Exponential reweighting of complete score outcomes. No scores are
 // fabricated and no price-backed selection is authorized. Both score means
 // and all probabilities come from the same distribution.
 function marketProjection(result,snapshot,now=Date.now()){
  const raw=snapshot?.raw,sim=result?.simulated;
  if(!raw||!sim||!Number.isFinite(snapshot.expiresAt)||snapshot.expiresAt<=now||result.runCount!==100000||result.audit?.passed!==true||
     ![sim.home,sim.away,raw.homeSpread,raw.total].every(Number.isFinite)||!validLine(raw.homeSpread)||!validLine(raw.total)||raw.total<=Math.abs(raw.homeSpread)||
     !validPrice(raw.homeML)||!validPrice(raw.awayML)||![raw.homeATS,raw.awayATS,raw.over,raw.under].every(validPrice))return null;
  const rows=[];let count=0,hm=0,am=0;
  for(const [key,n] of Object.entries(result.scoreBins?.joint||{})){
   if(!/^\d+,\d+$/.test(key)||!Number.isSafeInteger(n)||n<=0)return null;
   const [h,a]=key.split(',').map(Number);
   if(!Number.isSafeInteger(h)||!Number.isSafeInteger(a))return null;
   rows.push({h,a,n,m:(h-a)/20,t:(h+a)/20});count+=n;hm+=h*n;am+=a*n;
  }
  if(count!==result.runCount||Math.abs(hm/count-sim.home)>.051||Math.abs(am/count-sim.away)>.051)return null;
  const marketWeight=.5,indMargin=(hm-am)/count,indTotal=(hm+am)/count;
  const targetM=(indMargin-raw.homeSpread)/40,targetT=(indTotal+raw.total)/40;
  // Center features for numerical stability. Newton steps use the covariance
  // of the tilted score distribution; reject insufficient support and extreme weights.
  for(const r of rows){r.m-=targetM;r.t-=targetT;}
  function stats(alpha,beta){
   let z=0,m=0,t=0,mm=0,tt=0,mt=0,ss=0,h=0,a=0,win=0,loss=0,tie=0,cover=0,push=0;
   for(const r of rows){
    const w=Math.exp(alpha*r.m+beta*r.t),v=w*r.n;
    z+=v;ss+=w*v;m+=v*r.m;t+=v*r.t;mm+=v*r.m*r.m;tt+=v*r.t*r.t;mt+=v*r.m*r.t;
    h+=v*r.h;a+=v*r.a;if(r.h>r.a)win+=v;else if(r.h<r.a)loss+=v;else tie+=v;
    const edge=r.h-r.a+raw.homeSpread;if(edge>0)cover+=v;else if(edge===0)push+=v;
   }
   if(!Number.isFinite(z)||z<=0||!Number.isFinite(ss)||ss<=0)return null;
   m/=z;t/=z;
   return {m,t,mm:mm/z-m*m,tt:tt/z-t*t,mt:mt/z-m*t,home:h/z,away:a/z,homeWin:win/z,awayWin:loss/z,tie:tie/z,
    homeCover:cover/z,push:push/z,effective:z*z/ss};
  }
  let a=0,b=0,s=stats(a,b);
  for(let i=0;s&&i<15&&Math.hypot(s.m,s.t)>.0025;i++){
   const det=s.mm*s.tt-s.mt*s.mt;if(!(det>1e-8))return null;
   const da=(s.tt*s.m-s.mt*s.t)/det,db=(s.mm*s.t-s.mt*s.m)/det;
   let next=null;
   for(let step=1;step>=1/64;step/=2){
    const na=a-da*step,nb=b-db*step;
    if(Math.abs(na)>3||Math.abs(nb)>3)continue;
    const trial=stats(na,nb);
    if(trial&&Math.hypot(trial.m,trial.t)<Math.hypot(s.m,s.t)){a=na;b=nb;next=trial;break;}
   }
   if(!next)return null;s=next;
  }
  if(!s||Math.hypot(s.m,s.t)>.0025||s.effective<count*.25)return null;
  const implied=price=>price<0?-price/(100-price):100/(price+100),mh=implied(raw.homeML),ma=implied(raw.awayML);
  return {marketWeight,margin:s.home-s.away,total:s.home+s.away,home:s.home,away:s.away,
   homeWin:s.homeWin,awayWin:s.awayWin,tie:s.tie,marketHome:mh/(mh+ma),effectiveSamples:s.effective,
   marginDifference:indMargin+raw.homeSpread,totalDifference:indTotal-raw.total};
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
    const comparison=compare(model,context.result,mainMarkets(event,quotes,clock()),clock());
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
     const title=document.createElement('h3');title.textContent='ATS · calibration pending';
     const atsTable=document.createElement('table');atsTable.style.width='100%';atsTable.setAttribute('aria-label','Spread reference, no ATS selection');
     const hr=document.createElement('tr');
     for(const label of ['Spread','Odds','Market fair*','Simulated cover*']){const th=document.createElement('th');th.scope='col';th.textContent=label;hr.append(th)}
     atsTable.append(hr);
     for(const row of atsRows){const tr=document.createElement('tr');
      for(const value of [row.label,row.price>0?'+'+row.price:String(row.price),row.marketFair===null?'—':f(row.marketFair),row.conditionalCover===null?'—':f(row.conditionalCover)]){const td=document.createElement('td');td.textContent=value;tr.append(td)}
      atsTable.append(tr);
     }
     const explanation=document.createElement('p');explanation.className='warn';explanation.textContent='HOLD both sides · The model can compress favorite margins. *Market fair removes bookmaker margin; simulated cover is the independent frequency among non-push outcomes. Neither is a verified ATS edge. No spread selection until validation.';
     output.append(title,atsTable,explanation);
    }
    const contextProjection=marketProjection(context.result,mainMarkets(event,quotes,clock()),clock());
    if(contextProjection){
     const title=document.createElement('h3');title.textContent='Market-assisted game simulation';
     const scores=document.createElement('p');
     scores.textContent=model.away+' '+contextProjection.away.toFixed(1)+' at '+model.home+' '+contextProjection.home.toFixed(1)+
      ' · Home margin '+contextProjection.margin.toFixed(1)+' · Total '+contextProjection.total.toFixed(1)+
      ' · Home win '+f(contextProjection.homeWin)+' · Away win '+f(contextProjection.awayWin);
     const method=document.createElement('p');method.className='muted';
     method.textContent='Game-only research forecast: complete simulated score outcomes reweighted to a 50/50 independent/market spread and total. Win probabilities use the same reweighted score outcomes. No player props or ATS eligibility change. Independent model minus book: home margin '+
      contextProjection.marginDifference.toFixed(1)+', total '+contextProjection.totalDifference.toFixed(1)+'. Not prospectively calibrated; not an independent sportsbook edge.';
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
 return {mainMarkets,compare,marketProjection,mount};
});

