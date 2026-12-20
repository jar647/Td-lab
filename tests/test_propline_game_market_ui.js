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
test('market context adjusts a separate forecast only for a fresh audited simulation',()=>{
 const result={runCount:100000,audit:{passed:true},simulated:{home:22,away:20,homeWin:.5,awayWin:.5,tie:0},scoreBins:{joint:{'32,30':25000,'12,10':25000,'32,10':25000,'12,30':25000}}};
 const snapshot=mainMarkets(event,quotes,now);
 const prior=JSON.stringify(result),contextual=marketProjection(result,snapshot,now);
 assert.ok(contextual);
 assert.ok(Math.abs(contextual.margin-2.75)<.05);
 assert.ok(Math.abs(contextual.total-43.75)<.05);
 assert.ok(Math.abs(contextual.home+contextual.away-contextual.total)<1e-9);
 assert.ok(contextual.effectiveSamples>=25000);
 assert.equal(JSON.stringify(result),prior);
 assert.equal(marketProjection({...result,scoreBins:{joint:{'22,20':100000}}},snapshot,now),null);
 assert.equal(marketProjection({...result,scoreBins:{joint:{'32,30':1}}},snapshot,now),null);
 assert.equal(marketProjection(result,{...snapshot,raw:{...snapshot.raw,total:400}},now),null);
 assert.equal(marketProjection(result,{...snapshot,raw:{...snapshot.raw,over:null}},now),null);
 assert.ok(Math.abs(contextual.homeWin+contextual.awayWin+contextual.tie-1)<1e-12);
 assert.equal(result.simulated.home,22);
 assert.equal(marketProjection(result,snapshot,snapshot.expiresAt),null);
 assert.equal(marketProjection({...result,runCount:1000},snapshot,now),null);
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

