'use strict';const assert=require('node:assert/strict'),fs=require('fs'),vm=require('vm'),engine=require('../nba_matchup_discovery'),source=fs.readFileSync('nba.html','utf8'),script=source.match(/<script>([\s\S]*?)<\/script>/)[1];
const elements=new Map(),el=id=>{if(!elements.has(id))elements.set(id,{value:'',textContent:'',innerHTML:'',append(x){elements.set(x.id,x);this.innerHTML+=x.innerHTML}});return elements.get(id)};
const game={id:'g',home:'A',away:'B',date:new Date(Date.now()+6*3600000).toISOString(),status:'STATUS_SCHEDULED'},row={key:'g|c|rebounds',game,playerId:'c',name:'Center <example>',team:'A',opponent:'B',position:'C',market:'rebounds',history:[4,5,6,7,8],playerAverage:6,peerAverage:4,recentMinutes:30,projectedMinutes:30,paceEstimate:null,restDays:null,backToBack:false,venueAverage:null,venueGames:0,researchScore:85,status:'NOT LISTED',side:'over',baseline:4,thresholds:[4,5,6,7,8],weakness:{team:'B',allowed:16,leagueAverage:12,games:7}};let saved;
const context={document:{getElementById:el,createElement:()=>({innerHTML:'',id:'',className:''})},fetch:async()=>({ok:false}),console,Date,Math,Number,String,Object,Array,Set,Map,JSON,Promise,Intl,CookNBAPropLines:require('../nba_prop_lines.js'),CookNBAMatchups:{...engine,analyze:()=>({weaknesses:[],topThree:[row],candidates:[row],bestSingle:row,method:'Recorded data'})},CookItUpQuickSlip:{add:x=>{saved=x}}};vm.createContext(context);vm.runInContext(script,context);
context.row=row;vm.runInContext('nbaMatchupCard(row);nbaMatchupSelect(row.key,"6");addNBAMatchupPick(row.key)',context);
assert.equal(saved.recommendationLine,6);assert.equal(saved.sampleHits,3);assert.equal(saved.sampleSize,5);assert.equal(saved.line,null);assert.equal(saved.recommendation,'6+ rebounds');assert(!('scenarioRate' in saved));assert(el('matchup-rate-g-c-rebounds').innerHTML.includes('3/5 (60%)'));
const card=vm.runInContext('nbaMatchupCard(row)',context);assert(card.includes('Center &lt;example&gt;'));assert(card.includes('16.0 rebounds'));assert(card.includes('OVER rebounds'),'Research card shows the side and market');assert(card.includes('12.0 league average'));assert(!card.includes('Over odds'));assert(!card.includes('<select')&&!card.includes('Historical results for'),'Public alternate-threshold controls are retired');assert.equal(engine.rate(row.history,6,5,row.side).hits,3,'Historical alternate research remains available as internal data');assert.match(el('matchup-rate-g-c-rebounds').innerHTML,/6\+ rebounds.*3\/5 \(60%\)/,'Historical rate rendering remains intact for internal use');assert(source.includes('onclick="scanNBAMatchups()"'));assert(!script.includes('renderNBAMatchups(g)'),'Retired historical panel must not be rendered');assert(!source.includes('Where to look &amp; why'));assert(!script.includes('Earlier projection tools'),'Retired earlier projection tools panel must not be rendered');assert.match(script,/renderGameSimulator\(g\);renderNBAGameFirst\(g\);/,'Simulator and player research must render without the retired legacy tools panel');
console.log('NBA primary matchup UI: exact threshold hit rates, selected baseline in Quick Slip, no forecast probability or odds fields PASS');
context.row={...row,researchScore:74};assert.equal(vm.runInContext('nbaMatchupCard(row)',context),'');
context.row={...row,researchScore:79};assert.equal(vm.runInContext('nbaMatchupCard(row)',context),'');
context.row={...row,researchScore:85};assert(vm.runInContext('nbaMatchupCard(row)',context).includes('85/100'));
context.row={...row,key:'g|c|rebounds|under',side:'under',researchScore:79};assert.equal(vm.runInContext('nbaMatchupCard(row)',context),'');
context.row={...context.row,researchScore:85,baseline:6.5,thresholds:[5.5,6.5,7.5]};
const priorSaved=saved;
for(const candidate of [context.row,{...row,key:'g|c|threes',side:'over',market:'threes',researchScore:85}]){
 context.row=candidate;context.CookNBAMatchups.analyze=()=>({candidates:[candidate]});
 assert.equal(vm.runInContext('nbaMatchupCard(row)',context),'');
 vm.runInContext('nbaMatchupCache.clear();nbaMatchupRows.set(row.key,row);addNBAMatchupPick(row.key)',context);
 assert.equal(saved,priorSaved,'Retired props cannot enter Quick Slip');
}

for(const side of ['over','under'])for(const researchScore of [74,74.99,79.99,100.01,NaN,Infinity,null,'85']){context.row={...row,side,researchScore};assert.equal(vm.runInContext('nbaMatchupCard(row)',context),'');}

// Private prices are authoritative; stale legacy public status must not leak into this label.
const now=Date.now();
context.window={CookGameCaptureConfig:{signedIn:()=>false},PropShopPrivateOdds:require('../propline_private_client.js')};
context.now=now;
vm.runInContext("nbaMarketStatus={status:'unavailable',reason_code:'provider_rate_limit'};renderNBAMarketStatus(now)",context);
assert.match(el('nba-market-status').textContent,/sign in to check current prices/);
assert(!source.includes("fetch('./data/nba_market_status.json'"));
context.window.CookGameCaptureConfig.signedIn=()=>true;
context.game=game;el('games').value='0';
vm.runInContext("games=[game];renderNBAMarketStatus(now)",context);
assert.match(el('nba-market-status').textContent,/No fresh prices confirmed for the selected game/);
context.snapshot={gameId:game.id,tipoff:game.date,groups:['spreads','totals'],observedAt:new Date(now-120000).toISOString()};
vm.runInContext("nbaPrivateGameSnapshot=snapshot;renderNBAMarketStatus(now)",context);
assert.match(el('nba-market-status').textContent,/spread, total · oldest paired quote 2 min old/);
assert(!el('nba-market-status').textContent.includes('429'));
vm.runInContext("renderNBAMarketStatus(now+900000)",context);
assert.match(el('nba-market-status').textContent,/No fresh prices confirmed/);
context.window.CookGameCaptureConfig.signedIn=()=>false;
vm.runInContext("renderNBAMarketStatus(now)",context);
assert.match(el('nba-market-status').textContent,/sign in to check current prices/);
console.log('NBA private odds status: signed-out, unconfirmed, selected fresh and expired prices PASS');
