/* Run: node test_nfl_scenario_ui.js. Missing simulations must never become 0%. */
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync('index.html','utf8');
const code=html.slice(html.indexOf('function loadNFLPlayerScenarios(details)'),html.indexOf(' const propLineUI='));
assert(code.startsWith('function loadNFLPlayerScenarios'));
async function load(result,quotes){
 const output={textContent:''};
 const details={open:true,dataset:{game:'NYG|WAS',playerId:'mccarthy',scenarioMarket:'passYards',postedLine:'175',projection:'220',loading:'0',loaded:'0'},
  querySelector:selector=>selector==='.pv-scenario-result'?output:selector==='.pv-scenario-body'?{insertAdjacentHTML(){}}:null};
 const requests=[];let index=0;
 const context={autoRecords:[{player_id:'mccarthy',team:'NYG',opp:'WAS'}],gameKey:r=>[r.team,r.opp].sort().join('|'),
  nflResearchMain:()=>quotes[Math.min(index++,quotes.length-1)]??null,
  runNFLPlayerScenario:async(...args)=>{requests.push(args);return result},
  nflScenarioInputs:()=>'<div class="pv-scenario-evidence"></div>',PropShopNFLBookReview:require('./nfl_book_review'),console};
 vm.createContext(context);vm.runInContext(code,context);
 context.loadNFLPlayerScenarios(details);
 await new Promise(resolve=>setImmediate(resolve));
 return {details,output,context,requests};
}
(async()=>{
 const settlement={id:'mccarthy',market:'passYards',count:10000,bins:[[174,6000],[175,1000],[176,3000]]};
 const missing=await load({markets:[]},[null]);
 assert.equal(missing.output.textContent,'Hard Rock main line unavailable or changed. Refresh the matchup.');
 assert.deepEqual(missing.requests,[],'missing main quote must not run a simulation');
 assert.equal(missing.details.dataset.loaded,'0');
 const wrong=await load({markets:[],settlements:[settlement]},[{line:176}]);
 assert.equal(wrong.output.textContent,'Hard Rock main line unavailable or changed. Refresh the matchup.');
 assert.deepEqual(wrong.requests,[],'moved main quote must not run a simulation');
 const valid=await load({markets:[],settlements:[settlement]},[{line:175},{line:175}]);
 assert.deepEqual(valid.requests,[['NYG|WAS','mccarthy',false]],'request the displayed player, not only the game');
 assert.equal(valid.output.textContent,'Hard Rock main line 175 · Over 30.0% · Push 10.0% · Under 60.0% across 10,000 runs.');
 assert.equal(valid.details.dataset.loaded,'1');
 const moved=await load({markets:[],settlements:[settlement]},[{line:175},{line:176}]);
 assert.equal(moved.output.textContent,'Hard Rock main line changed. Refresh the matchup.');
 assert.equal(moved.details.dataset.loaded,'0','a moved line during the run must not mark the scenario loaded');
 const noExact=await load({markets:[]},[{line:175},{line:175}]);
 assert.equal(noExact.output.textContent,'Exact-line simulation unavailable.');
 // Different quarterback scenarios for one game must not share a cached run.
 const workerRequests=[];
 class Worker{
  postMessage(request){workerRequests.push(request);setImmediate(()=>this.onmessage({data:{result:{options:request.options}}}))}
  terminate(){}
 }
 const players=[{player_id:'mccarthy',team:'NYG',pos:'QB',market:'ATD'},
  {player_id:'winston',team:'NYG',pos:'QB',market:'ATD'},
  {player_id:'receiver',team:'WAS',pos:'WR',market:'ATD'}];
 const cacheContext={autoRecords:players,gameKey:()=>'NYG|WAS',Worker,propVaultGameFeed:null,window:{}};
 vm.createContext(cacheContext);
 vm.runInContext(html.slice(html.indexOf(' const nflScenarioCache='),html.indexOf(' function nflScenarioInputs(')),cacheContext);
 const [jj,winston]=await Promise.all([cacheContext.runNFLPlayerScenario('NYG|WAS','mccarthy'),cacheContext.runNFLPlayerScenario('NYG|WAS','winston')]);
 assert.equal(jj.options.quarterbacks.NYG,'mccarthy');
 assert.equal(winston.options.quarterbacks.NYG,'winston');
 assert.equal(workerRequests.length,2);
 assert.strictEqual(await cacheContext.runNFLPlayerScenario('NYG|WAS','mccarthy'),jj);
 assert.equal(workerRequests.length,2,'repeat request reuses only the same quarterback scenario');
 assert(!players.some(p=>p.qbRole),'scenario choice must not rewrite sourced starter status');
 console.log('NFL scenarios require a fresh Hard Rock main line and reject missing or moved quotes');
})().catch(error=>{console.error(error);process.exitCode=1});
