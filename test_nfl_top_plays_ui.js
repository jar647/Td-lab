'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const ui=require('./nfl_top_plays_ui.js'),top=require('./nfl_top_plays.js');
const html=fs.readFileSync('index.html','utf8');
assert(html.includes('src="./nfl_top_plays_ui.js?v=20261228-main-discovery-v1"'));
for(const [rate,text]of [[0,'0.0%'],[.12345,'12.3%'],[1,'100.0%']])assert.equal(ui.simulationPercent(rate),text);
for(const rate of [null,undefined,'0.8','',NaN,Infinity,-.1,1.01,false])assert.equal(ui.simulationPercent(rate),null,'missing or malformed rates are never displayed as zero');
assert.match(html,/<button class="chip active" onclick="setMainCategory\('ALL',this\)">TOP PLAYS/);
assert.doesNotMatch(html,/<(?:div|section)[^>]*id="(?:propRankings|simpleRankings|yardageSection|tdSection)"/,'full roster boards are removed from the main NFL view');
// Each tab is a full-board entry point, even after an optional game filter.
const navNodes=new Map(),navElement=id=>{if(!navNodes.has(id))navNodes.set(id,{value:'CAR|NO',hidden:false,scrollIntoView(){}});return navNodes.get(id)};
const navState={document:{getElementById:navElement,querySelectorAll:()=>[]},nflTopPlaysCategory:'ALL',propCategory:'PASS',renderNFLTopPlays(){assert.equal(navElement('gameFilter').value,'ALL')},renderSelectedGamePick(){},loadBacktestLab(){}};
vm.createContext(navState);const navStart=html.indexOf('function setMainCategory('),navEnd=html.indexOf('\nfunction setPropCategory(',navStart);vm.runInContext(html.slice(navStart,navEnd),navState);
for(const category of ['ALL','PASS','PTD','RUSH','RUSHREC','REC','CATCH','TD']){navElement('gameFilter').value='CAR|NO';navState.setMainCategory(category,null);assert.equal(navElement('gameFilter').value,'ALL',category+' opens the complete board');assert.equal(navState.nflTopPlaysCategory,category)}
for(const category of ['GAME','BACKTEST']){navElement('gameFilter').value='CAR|NO';navState.setMainCategory(category,null);assert.equal(navElement('gameFilter').value,'CAR|NO','other navigation behavior is preserved')}
const now=Date.parse('2026-11-13T14:00:00Z'),stamp=new Date(now).toISOString();
const fixtures=[{game_id:'AB',home:'A',away:'B',kickoff_at:new Date(now+3600000).toISOString()},
 {game_id:'CD',home:'C',away:'D',kickoff_at:new Date(now+7200000).toISOString()}];
function player(id,team='A',pos='RB',extra={}){
 return {player_id:id,player:'Player '+id,team,opp:{A:'B',B:'A',C:'D',D:'C'}[team],pos,market:'ATD',games:5,seasonGamesPlayed:5,last5GamesPlayed:5,
  playerAppearancesVerified:true,availability:'ROSTER_ACTIVE',injuryReportStatus:'NOT_REPORTED',
  playerRushYards:100,playerCarries:20,recent3RushYards:100,recent3Carries:20,defRushYardsAllowed:100,defRushAttemptsAllowed:20,
  playerRecYards:100,playerTargets:10,playerReceptions:8,recent3RecYards:100,recent3Receptions:8,recent3Targets:10,defRecYardsAllowed:130,defTargetsAllowed:13,defReceptionsAllowed:9,
  tdallowed:0,rzallowed:0,playerRz:0,rzshare:0,playerAnytimeTDs:0,recent3AnytimeTDs:0,
  last5GameStats:Array.from({length:5},()=>({rushYards:100,recYards:100,receptions:8,rushTDs:0,recTDs:0})),...extra};
}
const records=[player('rb'),player('wr','B','WR'),player('third','A','TE'),
 player('low','B','RB',{playerRushYards:44,playerCarries:5,defRushAttemptsAllowed:10,recent3Carries:5,
  playerTargets:0,playerRecYards:0,playerReceptions:0,defRecYardsAllowed:0,defReceptionsAllowed:0,defTargetsAllowed:0}),
 player('out','A','WR',{availability:'OUT'}),player('other','C','RB',{injuryReportStatus:'ACTIVE',defenseOpponentRatio:{RUSH:1.3},defenseLeagueRanks:{RUSH:{rank:32,total:32,tied:1,games:5,lookback:17,scope:'full_season',value:100}},playerTargets:0,playerRecYards:0,playerReceptions:0})];
function simulation(players){return {markets:players.flatMap(p=>top.defs.filter(d=>d.positions.includes(p.pos)).flatMap(d=>d.steps.map(line=>{const rate=.9-line*.0005;return {id:p.player_id,market:d.key,line,modeledMean:d.key==='receptions'?8:110,scenarioRate:rate,hits:Math.round(rate*10000)}}))),
  ...(players.some(p=>p.pos==='QB')?{settlements:players.filter(p=>p.pos==='QB').map(p=>({id:p.player_id,market:'passTDs',count:10000,bins:[[0,3000],[1,2000],[2,3000],[3,2000]]}))}:{})}}
function node(){return {innerHTML:'',textContent:'',listeners:{},addEventListener(e,f){this.listeners[e]=f},removeEventListener(e){delete this.listeners[e]}}}
function mount(priceOptions={}){
 let selected='ALL',time=now,scheduled;const host=node(),heading=node(),status=node(),jobs=[],picks=[];
 const state={records,fixtures,feedGeneratedAt:stamp,fixturesGeneratedAt:stamp};
 const controller=ui.create({root:host,heading,status,getState:()=>state,getGame:()=>selected,now:()=>time,
  quickSlip:{add(p){picks.push(p)}},setTimeout:fn=>{scheduled=fn;return 1},clearTimeout:()=>{},workerFactory:()=>{
   const worker={terminate(){this.terminated=true},postMessage(message){this.message=message}};jobs.push(worker);return worker;
  },...priceOptions});
 return {controller,host,heading,status,state,jobs,picks,select(value){selected=value;return controller.refresh()},setTime(value){time=value},tick:()=>scheduled?.(),finish(job){job.onmessage({data:{result:simulation(job.message.players)}})}};
}
(async()=>{
 const view=mount(),pending=view.controller.refresh();assert.equal(view.jobs.length,2,'all-game rankings start without choosing a matchup');
 assert.match(view.host.innerHTML,/best plays across all games/);assert.match(view.heading.textContent,/All games/);
 for(const job of view.jobs){assert.equal(job.message.count,10000);assert.equal(job.message.seed,982451653);assert.equal(new Set(job.message.players.map(p=>[p.team,p.opp].sort().join('|'))).size,1,'each simulation keeps one matchup');}
 const filtered=view.controller.setCategory('RUSH');assert.equal(view.jobs.length,2,'changing category reuses pending games');
 view.finish(view.jobs[0]);assert.equal((view.host.innerHTML.match(/data-top-add=/g)||[]).length,0,'partial rankings are not presented as final full-board leaders');
 view.finish(view.jobs[1]);await pending;await filtered;
 assert.match(view.heading.textContent,/Best rushing plays · All games/);assert.match(view.host.innerHTML,/D @ C/);assert.match(view.host.innerHTML,/B @ A/);
 assert.doesNotMatch(view.host.innerHTML,/Player (?:low|out)/);
 const rushing=top.select(view.controller.getResult(),'RUSH');assert.equal(rushing[0].p.player_id,'other','strongest supported rushing play can come from another game');
 const row=rushing[0],alternate=row.alternatives.find(a=>a.line!==row.line);assert(alternate);
 const originalScore=row.researchScore,originalKeys=top.select(view.controller.getResult(),'RUSH').map(c=>c.key);
 assert(view.host.innerHTML.includes(row.line+'+ '+row.d.label+' · '+ui.simulationPercent(row.scenarioRate)+' simulated'),'each alternate option shows its own model frequency');
 assert.match(view.host.innerHTML,new RegExp('At '+row.line+'\\+: '+ui.simulationPercent(row.scenarioRate)+' simulated hit frequency'));
 assert.notEqual(alternate.scenarioRate,row.scenarioRate,'line changes exercise different simulated frequencies');
 assert(view.controller.setLine(row.key,alternate.line));assert(view.controller.add(row.key));assert.equal(view.picks[0].line,alternate.line);assert.equal(view.picks[0].researchScore,row.researchScore);assert.equal(view.picks[0].side,'at_least');
 assert.equal(view.picks[0].scenarioRate,alternate.scenarioRate);assert(view.host.innerHTML.includes('At '+alternate.line+'+: '+ui.simulationPercent(alternate.scenarioRate)+' simulated hit frequency'));assert.match(view.host.innerHTML,/Uncalibrated model frequency/);
 assert.equal(top.select(view.controller.getResult(),'RUSH')[0].researchScore,originalScore);assert.deepEqual(top.select(view.controller.getResult(),'RUSH').map(c=>c.key),originalKeys,'displaying another line percentage never changes matchup scores or ranking');
 assert.equal(view.picks[0].gameId,'CD');assert.equal(view.picks[0].game,'D @ C','all-game Quick Slip uses the selected play fixture');
 assert(view.picks[0].notes.includes('Cleared '+alternate.line+'+'));assert(view.picks[0].notes.includes((alternate.scenarioRate*100).toFixed(1)+'% at '+alternate.line+'+'));
 assert.equal(view.controller.setLine(row.key,9999),false);assert.equal(view.controller.add('unknown'),false);
 await view.controller.setCategory('ALL');assert.equal((view.host.innerHTML.match(/class="matchrow nfl-top-play"/g)||[]).length,2);assert.equal((view.host.innerHTML.match(/>BEST SINGLE<\/span>/g)||[]).length,2);assert.match(view.heading.textContent,/Best single from each game/);assert.match(view.host.innerHTML,/89<small>\/100/,'rank-32 fixture must show the new independently computed score');assert.doesNotMatch(view.host.innerHTML,/100<small>\/100/,'role and hit rates must not inflate scores to a perfect rating');assert.match(view.host.innerHTML,/Hit frequencies do not contribute to this score/);assert.match(view.host.innerHTML,/Why this play/);
 const scores=top.select(view.controller.getResult()).map(r=>r.researchScore);assert(scores.every((v,i)=>!i||v<=scores[i-1]));
 await view.controller.setCategory('REC');assert.equal(view.jobs.length,2,'completed game simulations are reused across categories');assert.doesNotMatch(view.host.innerHTML,/100\+ rushing yards/);
 await view.controller.setCategory('TD');assert.match(view.host.innerHTML,/PASS/);assert.equal((view.host.innerHTML.match(/data-top-add=/g)||[]).length,0);
 await view.controller.setCategory('ALL');await view.select('A|B');assert.match(view.heading.textContent,/B @ A/);assert.doesNotMatch(view.host.innerHTML,/Player other/);assert.equal(view.jobs.length,2,'optional game filter uses the same cached draws');
 const oldGameRow=top.select(view.controller.getResult())[0];await view.select('ALL');assert.match(view.host.innerHTML,/Player other/);
 view.setTime(now+3600001);await view.controller.refresh();assert.doesNotMatch(view.host.innerHTML,/Player rb/);assert.equal(view.controller.add(oldGameRow.key),false,'a started game is removed from all-board actions');
 await view.select('A|B');assert.match(view.host.innerHTML,/PASS/);view.controller.destroy();
 // Old workers cannot leak into another optional game filter.
 const race=mount(),first=race.select('A|B'),second=race.select('C|D');assert(race.jobs[0].terminated);race.finish(race.jobs[0]);await first;assert.doesNotMatch(race.host.innerHTML,/Player rb/);race.finish(race.jobs[1]);await second;assert.match(race.heading.textContent,/D @ C/);assert.match(race.host.innerHTML,/Player other/);assert.doesNotMatch(race.host.innerHTML,/Player wr/);
 race.state.feedGeneratedAt='2020-01-01T00:00:00Z';await race.controller.refresh();assert.match(race.host.innerHTML,/PASS/);assert.equal((race.host.innerHTML.match(/data-top-add=/g)||[]).length,0);race.controller.destroy();
 // Replacement source rows invalidate pending draws even if feed timestamps match.
 const reload=mount(),original=reload.select('A|B');reload.state.records=records.map(p=>({...p,availability:p.player_id==='rb'?'OUT':p.availability}));
 const replacement=reload.controller.refresh();assert.equal(reload.jobs.length,2);assert(reload.jobs[0].terminated);reload.finish(reload.jobs[0]);await original;
 assert.doesNotMatch(reload.host.innerHTML,/Player rb/);reload.finish(reload.jobs[1]);await replacement;assert.doesNotMatch(reload.host.innerHTML,/Player rb/);reload.controller.destroy();
 // Complete a longer slate with at most two active workers.
 const queue=mount();queue.state.fixtures=[...fixtures,{game_id:'EF',home:'E',away:'F',kickoff_at:new Date(now+10800000).toISOString()}];queue.state.records=[...records,player('third-game','E','RB',{opp:'F'})];
 const batch=queue.controller.refresh();assert.equal(queue.jobs.length,2);queue.finish(queue.jobs[0]);assert.equal(queue.jobs.length,3);assert(queue.jobs[0].terminated);queue.finish(queue.jobs[1]);queue.finish(queue.jobs[2]);await batch;assert.equal(queue.controller.getResult().games.length,3);assert.equal((queue.host.innerHTML.match(/class="matchrow nfl-top-play"/g)||[]).length,3,'three games produce three best singles');queue.controller.destroy();
 const failed=mount(),work=failed.controller.refresh();failed.jobs[0].onerror();failed.jobs[1].onerror();await work;assert.match(failed.status.textContent,/simulations unavailable/);assert.equal((failed.host.innerHTML.match(/data-top-add=/g)||[]).length,0);
 await failed.controller.setCategory('RUSH');assert.equal(failed.jobs.length,2,'category changes do not hammer failed workers');
 const recovery=failed.tick();assert.equal(failed.jobs.length,4,'the timed refresh retries transient failures');failed.finish(failed.jobs[2]);failed.finish(failed.jobs[3]);await recovery;assert.match(failed.host.innerHTML,/Player other/);failed.controller.destroy();
 const duplicate=mount();duplicate.state.fixtures=[fixtures[0],{...fixtures[1],game_id:fixtures[0].game_id}];await duplicate.select('A|B');assert.equal(duplicate.jobs.length,0);assert.match(duplicate.host.innerHTML,/PASS/);duplicate.controller.destroy();
 // All ten TD leaders, including the last card, remain actionable even
 // while unrelated yardage simulations are still being prepared.
 const td=mount();td.state.records=Array.from({length:12},(_,i)=>player('ten-'+i,i<6?'A':'C','RB',{
  tdallowed:1.2,rzallowed:3.5,playerRz:2.5,rzshare:35,goalLine5:.8,snapShare:.85,playerAnytimeTDs:1,recent3AnytimeTDs:1,
  last5GameStats:Array.from({length:5},()=>({rushYards:100,recYards:100,receptions:8,rushTDs:1,recTDs:0}))}));
 const tdWork=td.controller.setCategory('TD');const tdLeaders=top.select(td.controller.getResult(),'TD');
 assert.equal((td.host.innerHTML.match(/class="matchrow nfl-top-play"/g)||[]).length,10);assert.match(td.heading.textContent,/Top 10 anytime TD scorers/);assert.match(td.status.textContent,/10 qualifying plays/);assert.match(td.host.innerHTML,/>#10<\/span>/);
 assert.doesNotMatch(td.host.innerHTML,/nfl-top-simulation|% simulated|simulated hit frequency/,'TD cards have no supported simulation percentage');
 assert(td.controller.add(tdLeaders[9].key),'the tenth visible TD can be added');assert.equal(td.picks[0].player,tdLeaders[9].p.player);assert.equal(td.picks[0].gameId,tdLeaders[9].fixture.game_id);assert.equal(td.picks[0].scenarioRate,null);assert.equal(td.picks[0].side,'winner');
 const outside=td.controller.getResult().candidates.find(c=>c.category==='TD'&&!tdLeaders.some(visible=>visible.key===c.key));assert(outside);assert.equal(td.controller.add(outside.key),false,'undisplayed lower-ranked TDs are not added through the page');
 td.finish(td.jobs[0]);td.finish(td.jobs[1]);await tdWork;await td.controller.setCategory('ALL');assert.equal((td.host.innerHTML.match(/class="matchrow nfl-top-play"/g)||[]).length,2,'Top Plays shows one best single from each of the two games');
 await td.controller.setCategory('RUSH');assert.equal((td.host.innerHTML.match(/class="matchrow nfl-top-play"/g)||[]).length,3,'other category limits are unchanged');td.controller.destroy();
 // Verify the newly versioned price-aware presentation without changing the research rank.
 let active=true,quotedLine=null,requestedFixtures=[],quoteRequests=0;
 const priced=mount({getLiveQuote:(row,alt,fixture)=>active&&row.p.player_id==='other'&&alt.line===quotedLine?
  {american_odds:-115,display_selection:alt.line+'+ rushing yards'}:null,
  reviewLiveQuote:()=>({breakEven:115/215,estimatedEv:.12}),
  requestLiveQuotes:fixtures=>{requestedFixtures=fixtures;quoteRequests++}});
 const priceWork=priced.controller.setCategory('RUSH');priced.jobs.forEach(job=>priced.finish(job));await priceWork;
 const pRow=top.select(priced.controller.getResult(),'RUSH')[0];
 quotedLine=pRow.line;assert(priced.controller.setLine(pRow.key,quotedLine));
 assert.match(priced.host.innerHTML,/Hard Rock: .*rushing yards -115/);
 assert.match(priced.host.innerHTML,/model EV \+12\.0% \(uncalibrated research\)/);
 assert(requestedFixtures.some(f=>f.game_id==='CD'));
 const requestsBeforeRefresh=quoteRequests;
 global.window={PropShopValue:require('./prop_value')};
 try{priced.controller.refreshPrices()}finally{delete global.window}
 assert.equal(quoteRequests,requestsBeforeRefresh,'a quote-triggered redraw cannot request another quote refresh');
 const otherLine=pRow.alternatives.find(a=>a.line!==quotedLine).line;
 assert(priced.controller.setLine(pRow.key,otherLine));
 assert.doesNotMatch(priced.host.innerHTML,/rushing yards -115/,'a price cannot follow a different alternative');
 active=false;assert(priced.controller.setLine(pRow.key,quotedLine));
 assert.doesNotMatch(priced.host.innerHTML,/rushing yards -115/,'signed-out price does not appear');
 assert.equal(top.select(priced.controller.getResult(),'RUSH')[0].researchScore,pRow.researchScore);
 priced.controller.destroy();
 // Passing TDs show an existing point projection, Hard Rock main line and truthful quote states without a simulated percentage.
 let passState={status:'fresh'},passQuote={line:1.5,line_type:'main',american_odds:-120,display_selection:'over 1.5',side:'over',bookmaker:'hardrockbet'};
 const passQb=player('pass-qb','A','QB',{player:'Pass Qb',pos:'QB',playerPassAttempts:40,recent3PassAttempts:40,
  playerPassTDs:2,recent3PassTDs:2,defPassTDsAllowed:1.5,defPassAttemptsAllowed:40,
  last5GameStats:[2,1,3,2,1].map(passTDs=>({passTDs,passYards:250}))});
 const passing=mount({getMainQuote:()=>passState.status==='fresh'?passQuote:null,
  getMainQuoteState:()=>passState.status==='fresh'?{status:'fresh',quote:passQuote}:passState,getLiveQuote:()=>null,
  reviewLiveQuote:(_row,alt,_fixture,q)=>{const p=alt.scenarioRate,be=q.american_odds>0?100/(100+q.american_odds):-q.american_odds/(100-q.american_odds);return {estimatedEv:p/be-1,probabilityEdge:p-be}}});
 passing.state.records=[passQb];passing.state.fixtures=[{...fixtures[0],game_id:'AB'}];
 const passWork=passing.controller.setCategory('PTD');
 assert(passing.jobs.length>=1,'passing TD simulation worker starts');
 assert(passing.jobs.some(job=>job.message.options?.optionalPlayerOutcomes===true&&job.message.options.collectPlayerOutcomes?.some(r=>r.market==='passTDs'&&r.id==='pass-qb')),'shared game worker requests passing-TD outcomes');
 passing.jobs.forEach(job=>passing.finish(job));await passWork;
 assert.match(passing.heading.textContent,/Matchup research/);
 assert.match(passing.host.innerHTML,/Projection: 2\.00 passing touchdowns\./);
 assert.match(passing.host.innerHTML,/At OVER 1\.5: 50\.0% simulated hit frequency/);
 assert.match(passing.host.innerHTML,/data-scenario-rate="0\.5"/);
 assert.doesNotMatch(passing.host.innerHTML,/No passing-TD simulation frequency is available|cannot simulate/);
 assert.match(passing.host.innerHTML,/OVER 1\.5 passing touchdowns/);assert.match(passing.host.innerHTML,/Hard Rock: over 1\.5 -120/);
 const passRow=top.select(passing.controller.getResult(),'PTD')[0];assert(passRow);
 assert.match(passing.host.innerHTML,/PASS · non-positive estimated value/);assert.equal(passing.controller.add(passRow.key),false,'50% at -120 is negative EV');
 passQuote={...passQuote,american_odds:120};passing.controller.refreshPrices();assert.match(passing.host.innerHTML,/PRICE-SCREENED RESEARCH/);
 assert(passing.controller.add(passRow.key),'positive exact-price research can be added to a draft');
 assert.equal(passing.picks[0].marketKey,'passTDs');assert.equal(passing.picks[0].line,1.5);assert.equal(passing.picks[0].side,'over');
 assert.equal(passing.picks[0].scenarioRate,.5);assert.equal(passing.picks[0].researchMethod,'passing-td-simulation');
 passState={status:'stale',ageMinutes:18};await passing.controller.refresh();
 assert.match(passing.host.innerHTML,/Saved Hard Rock price is 18 minutes old\./);assert.match(passing.host.innerHTML,/data-top-add="[^"]+" disabled/);
 assert.equal(passing.controller.add(passRow.key),false,'stale Hard Rock price blocks adding a passing TD');
 passState={status:'signed_out'};await passing.controller.refresh();
 assert.match(passing.host.innerHTML,/Sign in to see saved Hard Rock prices\./);assert.match(passing.host.innerHTML,/data-top-add="[^"]+" disabled/);
 assert.equal(passing.controller.add(passRow.key),false);
 passing.controller.destroy();
 let labelState={status:'missing'};
 const mainLabels=mount({getMainQuote:()=>null,getMainQuoteState:()=>labelState,getLiveQuote:()=>null});
 const mainWork=mainLabels.controller.refresh();mainLabels.jobs.forEach(job=>mainLabels.finish(job));await mainWork;
 assert.match(mainLabels.host.innerHTML,/No matching Hard Rock main line for this pick right now\. This pick cannot be added yet\./);
 assert.match(mainLabels.host.innerHTML,/data-top-add="[^"]+" disabled/);
 assert.equal(mainLabels.controller.add(top.select(mainLabels.controller.getResult(),'RUSH')[0].key),false);
 labelState={status:'stale',ageMinutes:18};await mainLabels.controller.refresh();
 assert.match(mainLabels.host.innerHTML,/Saved Hard Rock price is 18 minutes old\./);
 assert.match(mainLabels.host.innerHTML,/The saved Hard Rock price is 18 minutes old, so it is out of date\. This pick cannot be added yet\./);
 assert.match(mainLabels.host.innerHTML,/data-top-add="[^"]+" disabled/);
 assert.equal(mainLabels.controller.add(top.select(mainLabels.controller.getResult(),'RUSH')[0].key),false);
 labelState={status:'signed_out'};await mainLabels.controller.refresh();
 assert.match(mainLabels.host.innerHTML,/Sign in to see saved Hard Rock prices\./);
 assert.match(mainLabels.host.innerHTML,/Hard Rock prices need a signed-in session\. Sign in to check the price and add this pick\./);
 assert.match(mainLabels.host.innerHTML,/data-top-add="[^"]+" disabled/);
 mainLabels.controller.destroy();
 // A genuine main line is assessed even when every legacy ladder row is absent.
 let q={line:91.5,line_type:'main',american_odds:-110,bookmaker:'hardrockbet',observed_at:stamp,commence_time:fixtures[0].kickoff_at,display_selection:'OVER 91.5'};
 const direct=mount({getMainQuote:()=>q,getLiveQuote:()=>q,reviewLiveQuote:(row,alt,_fixture,quote)=>require('./prop_value').evaluate({matchupScore:row.researchScore,minScore:60,forecast:{signature:row.key,winProbability:alt.scenarioRate,pushProbability:alt.pushRate},quote:{...quote,signature:row.key},now})});
 direct.state.records=[records[0]];direct.state.fixtures=[fixtures[0]];
 const directWork=direct.controller.setCategory('RUSH');direct.jobs[0].onmessage({data:{result:{markets:[],settlements:[{id:'rb',market:'rushYards',count:10000,bins:[[70,3000],[105,7000]]}]}}});await directWork;
 const directRow=direct.controller.getResult().candidates.find(c=>c.market==='rushYards');assert(directRow?.mainResearch);assert.match(direct.host.innerHTML,/PRICE-SCREENED RESEARCH/);assert.match(direct.host.innerHTML,/At OVER 91\.5: 70\.0%/);assert(direct.controller.add(directRow.key));assert.equal(direct.picks[0].line,91.5);
 q={...q,american_odds:-400};direct.controller.refreshPrices();assert.match(direct.host.innerHTML,/PASS · non-positive estimated value/);assert.equal(direct.controller.add(directRow.key),false);
 q={...q,line:104.5,american_odds:-110};direct.controller.refreshPrices();assert.match(direct.host.innerHTML,/PASS · exact line fails simulation rules/);assert.equal(direct.controller.add(directRow.key),false);direct.controller.destroy();
 console.log('NFL all-game category UI: one best single per game, unchanged category leaders, optional game filter, bounded cached simulations, fixture-specific Quick Slip and freshness/race safeguards PASS');
})().catch(error=>{console.error(error);process.exitCode=1});
