'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {mainMarkets,compare,marketProjection}=require('../propline_game_market_ui');
const now=Date.parse('2026-12-17T18:00:00Z'),start='2026-12-18T01:15:00Z',observed='2026-12-17T17:55:00Z';
const event={provider_event_id:'1',home:'Los Angeles Rams',away:'Dallas Cowboys',commence_time:start};
function q(market,side,line,price=-110){return {provider_event_id:'1',bookmaker:'hardrockbet',market,side,line,line_type:'main',american_odds:price,commence_time:start,observed_at:observed}}
const quotes=[q('h2h',event.home,null,-150),q('h2h',event.away,null,130),q('spreads',event.home,-3.5),q('spreads',event.away,3.5),q('totals','Over',45.5),q('totals','Under',45.5)];
test('requires both main market sides, correct signs and exact full-game price',()=>{
 const s=mainMarkets(event,quotes,now);
 assert.deepEqual(s.raw,{homeML:-150,awayML:130,homeSpread:-3.5,homeATS:-110,awayATS:-110,total:45.5,over:-110,under:-110});
 assert.equal(s.expiresAt,Date.parse(observed)+900000);
 assert.equal(s.labels.awayATS,'Dallas Cowboys +3.5');
 assert.equal(mainMarkets(event,[q('spreads',event.home,-3.5),q('spreads',event.away,4)],now),null);
 assert.equal(mainMarkets(event,[...quotes.slice(4),{...quotes[4],american_odds:-120}],now),null);
});
test('no stale, alternate, wrong event, or unmatched half-pairs',()=>{
 for(const changes of [{observed_at:'2026-12-17T17:40:00Z'},{line_type:'alternate'},{provider_event_id:'other'},{commence_time:'2026-12-18T02:00:00Z'},{player_name:'Foo'}]){
  assert.equal(mainMarkets(event,quotes.map(x=>({...x,...changes})),now),null);
 }
 assert.equal(mainMarkets(event,[quotes[0]],now),null);
 assert.equal(mainMarkets(event,quotes,Date.parse(start)),null);
});
test('compare reads sealed 100k result and only exact book prices, not model decision labels',()=>{
 const s=mainMarkets(event,quotes,now),model={sport:'NFL',date:start},result={runCount:100000,audit:{passed:true}};
 const rows=[{key:'homeML',price:-150,win:.66,push:.02,breakEven:.588,decision:'PLAY'},{key:'awayML',price:125,win:.32,push:.02,breakEven:.4}];
 function review(m,r,input,t){assert.equal(m,model);assert.equal(r,result);assert.equal(input.homeML,'-150');assert.equal(input.homeSpread,'-3.5');assert.equal(t,now);return {rows}}
 const c=compare(model,result,s,now,review);
 assert.equal(c.rows.length,1);assert.equal(c.rows[0].win,.66);assert.equal('decision' in c.rows[0],false);
 assert.equal(compare(model,result,s,s.expiresAt,review),null);
 assert.equal(compare(model,{runCount:99999,audit:{passed:true}},s,now,review),null);
 assert.equal(compare({date:'bad'},result,s,now,review),null);
});
test('standalone simulator connects private comparison only after completed result, separate from manual persisted fields',()=>{
 const html=fs.readFileSync(require('node:path').join(__dirname,'../game-odds.html'),'utf8');
 assert.match(html,/id="privateGameMarket"/);
 assert.match(html,/propline_private_client\.js/);
 assert.match(html,/propline_game_market_ui\.js/);
 assert.equal((html.match(/render\(result,model\);\$\('quoteCard'\)\.hidden=false;liveMarket\.refresh\(\);/g)||[]).length,2);
 assert.match(html,/lastSimulation=null;lastSimulationModel=null;liveMarket\.reset\(\);/);
 assert.match(html,/const liveMarket=globalThis\.PropShopGameMarket\?\.mount/);
});
test('sign-out clears private rendered rows and invalidates in-flight reads',async()=>{
 const {mount}=require('../propline_game_market_ui');
 const old={document:global.document,addEventListener:global.addEventListener,setInterval:global.setInterval,CookGameOddsManualReview:global.CookGameOddsManualReview};
 const listeners={};
 function el(){return {children:[],textContent:'',style:{},append(...x){this.children.push(...x)},replaceChildren(){this.children=[];this.textContent=''},setAttribute(){},addEventListener(){}}}
 global.document={createElement:el};global.addEventListener=(type,f)=>{listeners[type]=f};global.setInterval=()=>0;
 global.CookGameOddsManualReview={analyze:()=>({rows:[{key:'homeML',price:-150,win:.61,push:0,breakEven:.60}]})};
 let signed=true,release=null,slow=false;
 const model={sport:'NFL',home:'LA',away:'DAL',date:start},result={runCount:100000,audit:{passed:true}};
 const api={createClient:()=>({events:async()=>[event],board:()=>slow?new Promise(r=>{release=r}):Promise.resolve(quotes),clear(){}}),matchEvent:()=>event};
 try{
  const host=el(),ui=mount(host,{getCurrent:()=>({model,result}),clock:()=>now,auth:()=>({signedIn:()=>signed}),oddsAPI:api});
  await ui.refresh();
  assert.equal(host.children[2].children.length,2);
  slow=true;const pending=ui.refresh();await Promise.resolve();await Promise.resolve();
  signed=false;listeners['prop-shop-auth-change']();
  assert.equal(host.children[2].children.length,0);
  assert.equal(typeof release,'function');release(quotes);await pending;
  assert.equal(host.children[2].children.length,0);
  assert.match(host.children[1].textContent,/Sign in/);
 }finally{for(const [k,v] of Object.entries(old)){if(v===undefined)delete global[k];else global[k]=v;}}
});
test('real comparison engine evaluates exact current spread and total from sealed histograms',()=>{
 const manual=require('../game_odds_manual_review');
 const model={sport:'NFL',home:'LA',away:'DAL',date:start,sample:{homeGames:7,awayGames:7,residualGames:150}};
 const result={runCount:100000,audit:{passed:true},scoreBins:{margin:{'-4':20000,'0':10000,'4':70000},total:{'42':40000,'46':60000}}};
 const before=JSON.stringify(result),data=compare(model,result,mainMarkets(event,quotes,now),now,manual.analyze);
 assert.equal(data.rows.length,6);
 const ml=data.rows.find(x=>x.label==='Los Angeles Rams ML'),ats=data.rows.find(x=>x.label==='Los Angeles Rams -3.5'),over=data.rows.find(x=>x.label==='Over 45.5');
 assert.equal(ml.win,.7);assert.equal(ml.push,.1);assert.ok(Math.abs(ml.breakEven-.54)<1e-9);
 assert.equal(ats.win,.7);assert.equal(ats.ats,true);assert.equal(ats.marketFair,.5);assert.equal(ats.conditionalCover,.7);assert.equal(over.win,.6);assert.equal(JSON.stringify(result),before);
});
test('market-constrained game reference matches actual no-vig prices for all three markets',()=>{
 const result={runCount:100000,audit:{passed:true},scoreBins:{}};
 // Three margin classes (favorite cover, favorite win/non-cover, away win)
 // crossed with both totals, independent support and exact weighted means.
 result.scoreBins.joint={'30,28':10000,'18,16':10000,'30,22':20000,'20,12':20000,'22,30':20000,'12,20':20000};
 result.simulated={home:21.6,away:21.2};
 const snapshot=mainMarkets(event,quotes,now),prior=JSON.stringify(result);
 const contextual=marketProjection(result,snapshot,now);
 assert.ok(contextual);
 const implied=p=>p<0?-p/(100-p):100/(p+100);
 assert.ok(Math.abs(contextual.markets.ats.conditionalWin-.5)<1e-6);
 assert.ok(Math.abs(contextual.markets.ml.conditionalWin-implied(-150)/(implied(-150)+implied(130)))<1e-6);
 assert.ok(Math.abs(contextual.markets.total.conditionalWin-.5)<1e-6);
 assert.ok(Math.abs(contextual.home+contextual.away-contextual.total)<1e-9);
 assert.ok(contextual.effectiveSamples>=25000);
 assert.equal(JSON.stringify(result),prior);
 assert.equal(marketProjection({...result,scoreBins:{joint:{'22,20':100000}}},snapshot,now),null);
 assert.equal(marketProjection({...result,scoreBins:{joint:{'32,30':1}}},snapshot,now),null);
 assert.equal(marketProjection(result,{...snapshot,raw:{...snapshot.raw,total:400}},now),null);
 assert.equal(marketProjection(result,{...snapshot,raw:{...snapshot.raw,over:null}},now),null);
 assert.ok(Math.abs(contextual.homeWin+contextual.awayWin+contextual.tie-1)<1e-12);
 assert.equal(marketProjection(result,snapshot,snapshot.expiresAt),null);
 assert.equal(marketProjection({...result,runCount:1000},snapshot,now),null);
});
test('ATS-only input changes both favorite orientations to asymmetric price reference and preserves integer pushes',()=>{
 const result={runCount:100000,audit:{passed:true},simulated:{home:21.2,away:21.2},scoreBins:{joint:{'24,20':20000,'20,24':20000,'20,20':60000}}};
 for(const line of [-4,4,0]){
  const snapshot=mainMarkets(event,[q('spreads',event.home,line,-125),q('spreads',event.away,-line,105)],now);
  // +/-4 require winning and losing support beyond the push. Include larger wins.
  const r={...result,simulated:{home:21.2,away:21.2},scoreBins:{joint:{'26,20':20000,'20,26':20000,'24,20':10000,'20,24':10000,'19,19':40000}}};
  r.simulated={home:21.2,away:21.2}; // mean 21.2 each
  const ref=marketProjection(r,snapshot,now);
  assert.ok(ref);
  assert.ok(Math.abs(ref.markets.ats.conditionalWin-ref.markets.ats.marketFair)<1e-6);
  assert.ok(Math.abs(ref.markets.ats.win+ref.markets.ats.loss+ref.markets.ats.push-1)<1e-9);
  assert.ok(ref.markets.ats.push>0);
  assert.notEqual(ref.markets.ats.marketFair,.5);
 }
});
test('incompatible moneyline and spread constraints fail rather than fabricate outcomes',()=>{
 const r={runCount:100000,audit:{passed:true},simulated:{home:23,away:23},scoreBins:{joint:{'26,20':50000,'20,26':50000}}};
 const s=mainMarkets(event,quotes.slice(0,4),now);
 // All home wins also cover -3.5, so distinct ML and ATS targets conflict.
 assert.equal(marketProjection(r,s,now),null);
});

test('private ATS references normalize opposing odds, handle pushes and both favorite orientations',()=>{
 const manual=require('../game_odds_manual_review');
 for(const [sport,line] of [['NFL',-4],['NBA',4]]){
  const model={sport,home:'HOME',away:'AWAY',date:start,sample:{homeGames:7,awayGames:7,residualGames:150}};
  const result={runCount:100000,audit:{passed:true},scoreBins:{margin:{'-4':20000,'0':10000,'4':70000},total:{'42':100000}}};
  const snapshot=mainMarkets(event,[q('spreads',event.home,line,-125),q('spreads',event.away,-line,105)],now);
  const rows=compare(model,result,snapshot,now,manual.analyze).rows;
  assert.equal(rows.length,2);assert.ok(rows.every(r=>r.ats));
  assert.ok(Math.abs(rows[0].marketFair+rows[1].marketFair-1)<1e-12);
  assert.ok(Math.abs(rows[0].conditionalCover+rows[1].conditionalCover-1)<1e-12);
  assert.ok(rows[0].push>0&&rows[1].push>0);
 }
});


test('inline NFL and NBA adapter requires fresh, identical paired sportsbook quotes',()=>{
 const {fromGameMarket}=require('../propline_game_market_ui');
 const result={runCount:100000,audit:{passed:true},simulated:{home:22,away:22},scoreBins:{joint:{'26,18':50000,'18,26':50000}},market:{homeSpread:-3.5},
  markets:[{key:'homeATS',price:-125},{key:'awayATS',price:105}]};
 const snapshot={market:{homeSpread:-3.5,homeATS:-125,awayATS:105},groups:['spreads'],observedAt:observed};
 const ref=fromGameMarket(result,snapshot,start,now);
 assert.ok(ref);
 assert.ok(Math.abs(ref.markets.ats.conditionalWin-ref.markets.ats.marketFair)<1e-6);
 assert.equal(fromGameMarket(result,{...snapshot,observedAt:'2026-12-17T17:30:00Z'},start,now),null);
 assert.equal(fromGameMarket(result,{...snapshot,market:{...snapshot.market,homeATS:-110}},start,now),null);
 assert.equal(fromGameMarket(result,snapshot,start,Date.parse(start)),null);
 assert.equal(fromGameMarket(result,{...snapshot,market:{...snapshot.market,homeSpread:3.5}},start,now),null);
 for(const file of ['index.html','nba.html']){
  const html=fs.readFileSync(require('node:path').join(__dirname,'../'+file),'utf8');
  assert.match(html,/propline_game_market_ui\.js\?v=nfl-odds-assist-v1/);
  assert.match(html,/PropShopGameMarket\?\.fromGameMarket\(result,snapshot,/);
 }
 const nfl=fs.readFileSync(require('node:path').join(__dirname,'../index.html'),'utf8');
 assert.doesNotMatch(nfl,/\(raw model direction\)/);
 const nba=fs.readFileSync(require('node:path').join(__dirname,'../nba.html'),'utf8');
 assert.equal((nba.match(/PropShopGameMarket\?\.fromGameMarket\(result,snapshot,/g)||[]).length,2);
});

test('inline private odds expire at the earliest quote deadline and never clear a newer result',()=>{
 const {trackInlineQuote,cancelInlineQuote}=require('../propline_game_market_ui');
 const snapshot={groups:['spreads'],observedAt:observed};
 const host={dataset:{privateGameResult:'true'},textContent:'Fresh result'},status={textContent:'Fresh prices'};
 let clock=now;
 const originalSet=global.setTimeout,originalClear=global.clearTimeout,tasks=[];
 try{
  global.setTimeout=(cb,ms)=>{const t={cb,ms};tasks.push(t);return t};
  global.clearTimeout=t=>{t.cancelled=true};
  trackInlineQuote(host,status,snapshot,start,()=>clock);
  assert.equal(tasks[0].ms,Date.parse(observed)+900000-now);
  cancelInlineQuote(host);
  assert.ok(tasks[0].cancelled);
  clock=Date.parse(observed)+900000;
  tasks[0].cb();
  assert.equal(host.textContent,'Fresh result');
  trackInlineQuote(host,status,snapshot,start,()=>clock);
  assert.match(host.textContent,/expired/i);
  assert.match(status.textContent,/expired/i);
  assert.equal(host.dataset.privateGameResult,undefined);
  host.dataset.privateGameResult='true';host.textContent='New result';
  const next={groups:['spreads'],observedAt:new Date(clock).toISOString()};
  trackInlineQuote(host,status,next,new Date(clock+60000).toISOString(),()=>clock);
  assert.equal(tasks.at(-1).ms,60000);
  clock+=60000;tasks.at(-1).cb();
  assert.match(host.textContent,/expired/i);
 }finally{global.setTimeout=originalSet;global.clearTimeout=originalClear;}
});

test('NFL odds-assisted forecast uses prior weeks, preserves independent outcomes and never authorizes a pick',async()=>{
 const {oddsAssistedNFL,inlineNFLAssist}=require('../propline_game_market_ui');
 const model={sport:'NFL',id:'2026_15_DAL_LA',date:start,lineupScenario:{available:true},scoreCandidate:{version:'opponent-score-ridge-v1',margin:6}};
 const result={runCount:100000,audit:{passed:true},market:{homeSpread:-3.5},markets:[{key:'homeATS',price:-115},{key:'awayATS',price:-105}]};
 const snapshot={raw:{homeSpread:-3.5,homeATS:-115,awayATS:-105},expiresAt:now+900000};
 const records=Array.from({length:500},(_,i)=>({game_id:'historic-'+i,season:2023+Math.floor(i/170),week:1+Math.floor(i%170/10),
  market_margin:(i%13)-6,candidate_margin:(i%13)-6+(i%7-3),actual_margin:(i%13)-6+(i%5)-1}));
 const audit={model_version:'opponent-score-ridge-v1',records},unchanged=JSON.stringify({model,result,audit});
 const a=oddsAssistedNFL(model,result,snapshot,audit,now);
 assert.ok(a);assert.equal(a.status,'RESEARCH_ONLY');assert.equal(a.trainingGames,500);
 assert.ok(Math.abs(a.adjustment)<=2);assert.ok(Math.abs(a.homeCover+a.awayCover-1)<1e-12);assert.ok(a.push>=0&&a.push<1);
 assert.equal(JSON.stringify({model,result,audit}),unchanged);
 const leak={game_id:'2026_15_DAL_LA',season:2026,week:15,candidate_margin:55,market_margin:60,actual_margin:-100};
 assert.deepEqual(oddsAssistedNFL(model,result,snapshot,{...audit,records:[leak,...records].reverse()},now),a);
 assert.equal(oddsAssistedNFL(model,result,snapshot,{...audit,records:[...records,records[0]]},now),null);
 assert.equal(oddsAssistedNFL({...model,sport:'NBA'},result,snapshot,audit,now),null);
 assert.equal(oddsAssistedNFL({...model,lineupScenario:{available:false}},result,snapshot,audit,now),null);
 assert.equal(oddsAssistedNFL(model,result,snapshot,audit,snapshot.expiresAt),null);
 assert.equal(oddsAssistedNFL(model,result,snapshot,{...audit,records:records.slice(0,399)},now),null);
 const privateSnapshot={groups:['spreads'],observedAt:observed,market:snapshot.raw};
 const fakeFetch=async()=>({ok:true,json:async()=>audit});
 assert.deepEqual(await inlineNFLAssist(model,result,privateSnapshot,now,fakeFetch),{...a,expiresAt:Date.parse(observed)+900000});
 assert.equal(await inlineNFLAssist(model,result,{...privateSnapshot,groups:[]},now,fakeFetch),null);
 assert.equal(await inlineNFLAssist(model,result,{...privateSnapshot,market:{...snapshot.raw,homeATS:-120}},now,fakeFetch),null);
 assert.equal(await inlineNFLAssist(model,result,{...privateSnapshot,observedAt:'2026-12-17T17:30:00Z'},now,fakeFetch),null);
 assert.equal(await inlineNFLAssist(model,result,privateSnapshot,now,async()=>{throw Error('offline')}),null);
 // Even a stalled response body must not hold the completed independent run.
 let signal;
 const stalled=await inlineNFLAssist(model,result,privateSnapshot,now,async(_url,opts)=>{signal=opts.signal;return {ok:true,json:()=>new Promise(()=>{})};});
 assert.equal(stalled,null);assert.equal(signal.aborted,true);

});
