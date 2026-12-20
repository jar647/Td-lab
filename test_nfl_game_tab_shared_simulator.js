'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const api=require('./game_odds_engine.js');
const html=fs.readFileSync('index.html','utf8');
assert(!html.includes('ATS PICK:'),'Raw ATS differences must not appear as picks');
assert(!html.includes("make('ATS',"),'Unvalidated ATS must not enter legacy SGP');
assert(!html.includes("type:'ATS'"),'Unvalidated ATS must not enter best selection');
assert(html.includes('ATS COMPARISON ONLY'));
const workerCode=fs.readFileSync('game_odds_worker.js','utf8');
const start=html.indexOf('   // Game-only simulator: use the same sourced model');
const listener="   run.addEventListener('click',simulateGame);";
const end=html.indexOf(listener,start)+listener.length;
assert(start>=0&&end>start,'shared NFL game tab simulator missing');
assert(html.includes('./nfl_matchup_scenario.js?')&&html.includes('./game_odds_engine.js?'));
class Element{
 constructor(){this.children=[];this.textContent='';this.disabled=false;this.dataset={};}
 appendChild(x){this.children.push(x);}
 append(...xs){this.children.push(...xs);}
 replaceChildren(){this.children=[];this.textContent='';}
 setAttribute(){}
 addEventListener(k,fn){this[k]=fn;}
}
const game={game_id:'2026_14_A_H',home:'H',away:'A',kickoff_at:new Date(Date.now()+86400000).toISOString(),projected_home_points:24,projected_away_points:21,model_inputs:{home:{games:10},away:{games:10}}};
const feed={season:2026,week:14,generated_at:new Date().toISOString(),games:[game]};
const history={records:Array.from({length:120},(_,i)=>({season:2025,week:1+i%17,actual_home:20+i%15,actual_away:16+i%13,projected_home:24,projected_away:21}))};
const field=value=>({input:{value}});
let workerCalls=0,lastResult,terminated=0;
class WorkerMock{
 constructor(path){assert.match(path,/game_odds_worker\.js\?v=/);const self={CookGameOdds:api,postMessage:data=>{if(data.result)lastResult=data.result;this.onmessage({data});}};vm.runInNewContext(workerCode,{self,importScripts:()=>{}});this.self=self;}
 postMessage(data){workerCalls++;assert.equal(data.count,100000);this.self.onmessage({data});}
 terminate(){terminated++;}
}
const harness=new Function('document','card','game','spread','total','homeML','awayML','autoOdds','oddsSource','homeATS','awayATS','over','under','window','CookGameOdds','fetch','Worker','setTimeout','clearTimeout','let margin=null,projectedTotal=null; const projected=document.createElement("div"),ml=document.createElement("p"); function update(){};\n'+html.slice(start,end)+'\nreturn {run,simResults,projected,ml,getForecast:()=>({margin,projectedTotal})};');
function makeHarness(activeFeed=feed,automatic=false,snapshot=null,session={epoch:0,changeDuringRun:false}){
 const fetchMock=async path=>{if(session.changeDuringRun)session.epoch++;return ({ok:path!=='./data/nfl_score_model_audit.json',json:async()=>path.endsWith('game_picks.json')?activeFeed:history});};
 return harness({createElement:()=>new Element()},new Element(),game,field('-3.5'),field('44.5'),field('-150'),field('+130'),{checked:automatic},new Element(),field(''),field(''),field(''),field(''),{PropShopPrivateOdds:{gameSessionEpoch:()=>session.epoch,loadGameMarket:async()=>snapshot,gameMarketNote:()=> 'test quote snapshot'},CookGameCaptureConfig:{signedIn:()=>true}},api,fetchMock,WorkerMock,()=>1,()=>{});
}
(async()=>{
 const h=makeHarness();await h.run.click();
 assert.equal(lastResult?.runCount,100000);
 assert.equal(lastResult.audit.passed,true);
 assert.equal(workerCalls,1);
 assert.equal(terminated,1);
 assert.equal(h.getForecast().margin,Number((lastResult.simulated.home-lastResult.simulated.away).toFixed(1)));
 assert.equal(h.getForecast().projectedTotal,Number((lastResult.simulated.home+lastResult.simulated.away).toFixed(1)));
 assert.match(h.projected.textContent,/100,000 simulated games/);
 assert.match(h.ml.textContent,/Simulated win probabilities/);
 assert.equal(h.run.disabled,false);
 const rows=h.simResults.children[0].children.map(r=>r.children.map(x=>x.textContent));
 assert(rows.some(r=>r[0]==='H scoring range (middle 80%)'));
 assert(rows.some(r=>r[0]==='A scoring range (middle 80%)'));
 assert(rows.some(r=>r[0]==='Over 44.5'));
 const ats=rows.find(r=>r[0]==='H -3.5');
 const marketRow=lastResult.markets.find(m=>m.key==='homeATS');
 assert.ok(ats);
 assert.ok(ats[1].startsWith('Simulator cover: '+(100*marketRow.win/(1-marketRow.push)).toFixed(1)+'% · Book fair: — · Push: '));
 const model=api.nflGame(game,history,{season:2026,week:14,generatedAt:feed.generated_at,live:true});
 const repriced=api.simulate(model,{homeSpread:7.5,total:55.5,homeML:'+200'},100000,6472026);
 assert.deepEqual(repriced.simulated,lastResult.simulated);
 assert.deepEqual(repriced.scoreBins,lastResult.scoreBins);
 const snapshot={groups:['h2h','spreads','totals'],market:{homeSpread:-4.5,total:45.5,homeML:-160,awayML:140,homeATS:-105,awayATS:-115,over:-110,under:-110}};
 const auto=makeHarness(feed,true,snapshot);await auto.run.click();
 assert.equal(lastResult.market.homeSpread,-4.5);assert.equal(lastResult.market.total,45.5);
 assert.equal(lastResult.markets.find(m=>m.key==='homeATS').price,-105);
 assert.deepEqual(lastResult.simulated,repriced.simulated);
 globalThis.PropShopGameMarket={cancelInlineQuote:()=>{},fromGameMarket:()=>null,trackInlineQuote:()=>{},inlineNFLAssist:async()=>({margin:4.9,homeCover:.61,awayCover:.39,push:.02,trainingGames:500,expiresAt:Date.now()+10000})};
 try{
  const assisted=makeHarness(feed,true,snapshot);await assisted.run.click();
  const rows=assisted.simResults.children[0].children.map(r=>r.children.map(x=>x.textContent));
  assert.ok(rows.some(r=>r[0]==='Odds-assisted home margin'&&r[1]==='4.9'));
  assert.ok(rows.some(r=>r[0]==='H -4.5'&&r[1].includes('Odds-assisted: 61.0%')));
  assert.deepEqual(lastResult.simulated,repriced.simulated);
 }finally{delete globalThis.PropShopGameMarket;}
 const absent=makeHarness(feed,true,{groups:[],market:{}});await absent.run.click();
 assert.equal(lastResult.market.homeSpread,null);assert.equal(lastResult.market.total,null);
 assert.equal(lastResult.markets.length,2);
 const switched=makeHarness(feed,true,snapshot,{epoch:0,changeDuringRun:true});await switched.run.click();
 assert.match(switched.simResults.textContent,/Private odds session ended/);
 assert.equal(switched.getForecast().margin,null);
 assert.equal(switched.run.disabled,false);
 const secureSession={epoch:0};
 globalThis.CookGameCaptureConfig={};globalThis.CookGameCapture={createClient:()=>({run:async()=>{secureSession.epoch+=2;return {result:lastResult,model:{date:game.kickoff_at},receipt:{ticketId:'test'}};}})};
 try{const secure=makeHarness(feed,true,snapshot,secureSession);await secure.run.click();assert.match(secure.simResults.textContent,/Private odds session ended/);assert.equal(secure.run.disabled,false);}
 finally{delete globalThis.CookGameCaptureConfig;delete globalThis.CookGameCapture;}
 const stale=makeHarness({...feed,generated_at:new Date(Date.now()-48*3600000).toISOString()});await stale.run.click();
 assert.match(stale.simResults.textContent,/Simulation unavailable: Fresh pregame NFL inputs/);
 assert.equal(stale.run.disabled,false);
 assert.equal(stale.getForecast().margin,null);
 assert.equal(stale.getForecast().projectedTotal,null);
 const missing=makeHarness({...feed,games:[]});await missing.run.click();
 assert.match(missing.simResults.textContent,/no longer present/);
 assert.equal(missing.run.disabled,false);
 console.log('NFL game tab shared engine: 100,000 draws, team ranges, price independence, stale/missing source guards passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
