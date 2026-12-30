'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs');
const ui=require('./nfl_parlay_ui.js'),topUI=require('./nfl_top_plays_ui.js'),top=require('./nfl_top_plays.js');
const now=Date.parse('2026-11-14T18:00:00Z'),stamp=new Date(now).toISOString();
const labels={recYards:'receiving yards',rushYards:'rushing yards',passYards:'passing yards',receptions:'receptions'};
function candidate(id,game='AB',score=80,market='recYards'){
 const home=game[0],away=game.slice(1),history=Array.from({length:5},()=>({recYards:100,rushYards:100,passYards:300,receptions:8,rushTDs:0,recTDs:0}));
 return {key:game+'|'+id+'|'+market,market,category:market==='receptions'?'CATCH':'REC',side:'at_least',line:market==='receptions'?5:60,scenarioRate:.55,researchScore:score,score:100,d:{key:market,label:labels[market]},
  fixture:{game_id:game,home,away,kickoff_at:new Date(now+3600000).toISOString()},
  p:{player_id:id,player:'Player '+id,team:home,opp:away,pos:'WR',market:'ATD',availability:'ROSTER_ACTIVE',injuryReportStatus:'ACTIVE',playerAppearancesVerified:true,last5GamesPlayed:5,games:5,seasonGamesPlayed:5,last5GameStats:history,seasonGameStats:history,
   playerRushYards:100,playerCarries:20,recent3RushYards:100,recent3Carries:20,defRushYardsAllowed:100,defRushAttemptsAllowed:20,
   playerRecYards:100,playerTargets:10,playerReceptions:8,recent3RecYards:100,recent3Receptions:8,recent3Targets:10,defRecYardsAllowed:130,defTargetsAllowed:13,defReceptionsAllowed:9,
   tdallowed:0,rzallowed:0,playerRz:0,rzshare:0,playerAnytimeTDs:0,recent3AnytimeTDs:0}};
}
function candidates(){return [candidate('a','AB',99),candidate('b','AB',98),candidate('c','AB',97),candidate('a','AB',96,'receptions'),candidate('d','CD',90),candidate('e','EF',85),candidate('f','GH',80)]}
function node(){return {innerHTML:'',listeners:{},addEventListener(name,fn){this.listeners[name]=fn},removeEventListener(name){delete this.listeners[name]}}}
function settlement(c){return {id:c.p.player_id,market:c.market,count:10000,bins:c.market==='receptions'?[[0,1000],[4,2000],[5,3000],[8,4000]]:[[0,1000],[40,1000],[50,2000],[54,1000],[55,1000],[60,2000],[100,2000]]}}
function mount(priceOptions={}){
 let clock=now,maxActive=0,timerId=0;const host=node(),pool=candidates(),jobs=[],timers=new Map(),existing={sport:'NBA',player:'Existing saved pick',line:6},picks=[existing];
 const fixtures=[...new Map(pool.map(c=>[c.fixture.game_id,c.fixture])).values()],records=[...new Map(pool.map(c=>[c.p.player_id,c.p])).values()];
 const simulations=new Map(fixtures.map(g=>[g.game_id,{settlements:pool.filter(c=>c.fixture.game_id===g.game_id).map(settlement)}]));
 const state={ready:true,signature:'source-1',candidates:pool,fixtures,records,simulations,quotes:{}};
 const controller=ui.create({root:host,getState:()=>state,now:()=>clock,quickSlip:{add(pick){picks.push(pick)}},
  setTimeout(fn,delay){const id=++timerId;timers.set(id,{fn,delay});return id},clearTimeout(id){timers.delete(id)},workerFactory(){
   const job={terminated:false,terminate(){this.terminated=true},postMessage(message){this.message=message;maxActive=Math.max(maxActive,jobs.filter(j=>!j.terminated).length)}};jobs.push(job);return job;
  },...priceOptions});
 function finish(job,counts={},override={}){
  const win=counts.win??6000,push=counts.push??0,count=10000;
  const parlay={count,legs:job.message.options.parlayLegs.length,allWinCount:win,nonLossCount:win+push,pushOnlyCount:push,lossCount:count-win-push,allWinRate:win/count,nonLossRate:(win+push)/count,pushOnlyRate:push/count,lossRate:(count-win-push)/count};
  job.finished=true;job.onmessage({data:{requestId:job.message.requestId,result:{count,parlay},...override}});
 }
 function finishAll(byGame={}){for(const job of jobs){if(job.finished||job.terminated)continue;const id=job.message.options.parlayLegs[0].id,game=pool.find(c=>c.p.player_id===id).fixture.game_id;finish(job,byGame[game]||{})}}
 return {host,state,controller,jobs,timers,picks,existing,finish,finishAll,maxActive:()=>maxActive,setTime(time){clock=time},
  change(name,value){host.listeners.change({target:{dataset:{[name]:''},value:String(value)}})},input(name,value){host.listeners.input({target:{dataset:{[name]:''},value:String(value)}})}};
}
function fill(view,line='53.5',odds='-110'){for(const c of view.controller.getDraft())assert(view.controller.setQuote(c.key,{line,odds}))}
function inputValue(view,key,attribute){const tag=(view.host.innerHTML.match(/<input\b[^>]*>/g)||[]).find(t=>t.includes(attribute+'="'+key+'"'));assert(tag);return /\bvalue="([^"]*)"/.exec(tag)?.[1]??''}
function visibleResult(view){const start=view.host.innerHTML.indexOf('data-parlay-result');return start<0?'':view.host.innerHTML.slice(start,view.host.innerHTML.indexOf('data-parlay-add',start))}
async function complete(view,counts={}){const pending=view.controller.simulate();view.finishAll(counts);return pending}
(async()=>{
 const partial=mount();
 partial.state.candidates=[candidate('keep1','AB',70),candidate('discard','CD',67),candidate('keep2','EF',85)];
 partial.change('parlayCount',10);
 assert.equal(partial.controller.generate().length,2);
 assert.match(partial.host.innerHTML,/2 compatible qualifying legs of 10 requested/);
 const researchButton={dataset:{parlayAddResearch:''},closest(){return this;}};
 partial.host.listeners.click({target:researchButton});
 const {verdict}=require('./quick_slip_smart.js');
 assert.equal(partial.picks.length,3);
 assert.deepEqual(partial.picks.slice(1).map(p=>verdict(p).label),['KEEP','KEEP']);
 assert.equal(verdict({sport:'NFL',researchScore:67,scenarioRate:.75}).label,'LEAVE OUT');
 partial.controller.destroy();
 const pass=mount();
 pass.state.candidates=[candidate('keep','AB',70),candidate('exclude','CD',69)];
 assert.equal(pass.controller.generate().length,0);
 assert.match(pass.host.innerHTML,/Fewer than two compatible legs/);
 pass.controller.destroy();
 const html=fs.readFileSync('index.html','utf8');assert.match(html,/src="\.\/nfl_parlay_ui\.js\?v=/);assert.match(html,/id="nflParlayBuilder"/);
 const mixed=mount(), prior=mixed.state.candidates[0];
 const td={...prior,key:'anytime',market:'anytime_td',category:'TD',side:'winner',line:null,scenarioRate:null,
  researchScore:100,d:{key:'anytime_td',label:'Anytime TD'},p:{...prior.p,games:5}};
 mixed.state.candidates=[td,...mixed.state.candidates];
 assert.equal(mixed.controller.generate()[0].market,'anytime_td');
 assert.match(mixed.host.innerHTML,/Full-ticket simulation is unavailable/);
 assert.doesNotMatch(mixed.host.innerHTML,/data-parlay-simulate|Research target: null/);
 assert.equal(await mixed.controller.simulate(),null);
 assert.equal(mixed.jobs.length,0);
 mixed.host.listeners.click({target:{closest:()=>({dataset:{parlayAddResearch:''}})}});
 assert.equal(mixed.picks[1].side,'winner');assert.equal(mixed.picks[1].line,null);
 assert.equal(mixed.picks[1].scenarioRate,null);
 for(const injury of ['QUESTIONABLE','Q','OUT']) {
  mixed.state.candidates=[{...td,p:{...td.p,injuryReportStatus:injury}},...mixed.state.candidates.slice(1)];
  assert(!mixed.controller.generate().some(c=>c.market==='anytime_td'));
 }
 mixed.controller.destroy();
 const view=mount();view.state.records.push({...view.state.records[0],player_id:'invalid-same-team-pair',player:'Invalid opponent pair',opp:view.state.records[0].team});let draft=view.controller.generate();assert.deepEqual(draft.map(c=>c.p.player_id),['a','d','e'],'generator uses supported full pool beyond the first three cards');assert.equal(view.controller.getDraft().length,3);assert.equal(view.controller.add(),false);assert.equal(await view.controller.simulate(),null);assert.equal(view.jobs.length,0,'missing prices do not trigger an assumed ticket');
 assert.match(view.host.innerHTML,/every leg/);assert.equal(view.controller.setQuote('unknown',{line:'53.5',odds:'-110'}),false);
 const imported=draft[0];view.state.quotes[imported.key]={line:'54.5',odds:'+150'};view.controller.generate();assert.equal(inputValue(view,imported.key,'data-parlay-line'),'54.5');assert.equal(inputValue(view,imported.key,'data-parlay-odds'),'+150','main-board quotes import into a generated draft');assert.doesNotMatch(view.host.innerHTML,/<p\b[^>]*data-parlay-result/,'result container must allow payout paragraphs without the browser moving them outside its updater');
 fill(view);assert(view.controller.setQuote(imported.key,{odds:'-90'}));assert.equal(await view.controller.simulate(),null);assert.equal(view.jobs.length,0,'one malformed leg price blocks the complete ticket');
 fill(view);const preserved=view.controller.getDraft().map(c=>({key:c.key,score:c.researchScore,line:c.line}));
 const pending=view.controller.simulate();assert.equal(view.jobs.length,2);assert.equal(view.maxActive(),2);assert.doesNotMatch(view.host.innerHTML,/All legs win:/,'partial games have no ticket percentage');
 for(const job of view.jobs){assert.equal(job.message.count,10000);assert.equal(job.message.seed,982451653);assert.deepEqual(job.message.selected,[]);assert(job.message.options.parlayLegs.every(leg=>leg.side==='over'&&leg.line===53.5));assert.equal(new Set(job.message.players.map(p=>[p.team,p.opp].sort().join('|'))).size,1);assert(job.message.players.every(p=>p.team!==p.opp&&p.player_id!=='invalid-same-team-pair'),'same-team opponent rows never enter a ticket game simulation')}
 view.finishAll({AB:{win:8000},CD:{win:5000},EF:{win:4000}});const rates=await pending;assert.equal(view.jobs.length,3);assert.equal(view.maxActive(),2);assert(Math.abs(rates.allWinRate-.16)<1e-12);assert.match(view.host.innerHTML,/All legs win: 16\.0% simulated/);assert.match(view.host.innerHTML,/separate games are assumed independent/);assert.match(view.host.innerHTML,/Individual prices are not multiplied/);assert.doesNotMatch(view.host.innerHTML,/Book’s combined price:/);
 view.input('parlayCombined','+500');assert.match(view.host.innerHTML,/Book’s combined price: \+500/);assert.match(view.host.innerHTML,/returns \$60\.00/);assert.match(view.host.innerHTML,/Price requires 16\.7% wins/);view.input('parlayStake','20');assert.match(view.host.innerHTML,/returns \$120\.00/);
 assert.equal(view.controller.add(),true);assert.equal(view.picks.length,4);assert.equal(view.picks[0],view.existing,'saving a ticket retains existing Quick Slip picks');
 for(const pick of view.picks.slice(1)){assert.equal(pick.side,'over');assert.equal(pick.line,53.5);assert.equal(pick.recommendationLine,53.5);assert.equal(pick.americanOdds,-110);assert.equal(pick.overOdds,-110);assert.equal(pick.scenarioRate,.6);assert.match(pick.recommendation,/^OVER 53\.5/);assert.equal(pick.researchScore,preserved.find(c=>c.key.includes('|'+pick.playerId+'|')).score)}
 const oldJobs=view.jobs.length;assert(view.controller.setQuote(draft[0].key,{odds:'+120'}));assert.equal(view.jobs.length,oldJobs,'odds changes reuse outcome counts');assert.match(visibleResult(view),/All legs win: 16\.0%/);assert.doesNotMatch(visibleResult(view),/Book’s combined price:/,'new leg price invalidates the prior combined quote');assert.deepEqual(view.controller.getDraft().map(c=>({key:c.key,score:c.researchScore,line:c.line})),preserved,'prices do not change research scores or defaults');
 view.state.candidates=[...view.state.candidates];view.controller.refresh();assert.equal(inputValue(view,draft[0].key,'data-parlay-odds'),'+120','same source refresh/category navigation preserves exact entry');
 assert(view.controller.setQuote(draft[0].key,{line:'54.5'}));assert.doesNotMatch(visibleResult(view),/All legs win:/);assert.equal(view.controller.add(),false,'changed book line requires a fresh joint simulation');
 const replaced=view.controller.generate(draft[0].key);assert.equal(replaced.length,3);assert(!replaced.some(c=>c.p.player_id===draft[0].p.player_id),'replacement excludes the previous player across all markets');assert.equal(inputValue(view,replaced.find(c=>c.p.player_id==='d').key,'data-parlay-line'),'53.5','replacement retains other legs’ quotes');view.controller.generate();
 view.change('parlayCount',4);draft=view.controller.generate();assert.equal(draft.length,4);fill(view);await complete(view);assert.equal(view.maxActive(),2,'four-game queue remains bounded at two workers');
 view.change('parlayCount',3);view.change('parlayMode','same');view.change('parlayGame','AB');draft=view.controller.generate();assert.equal(draft.length,3);assert(draft.every(c=>c.fixture.game_id==='AB'));assert.equal(new Set(draft.map(c=>c.p.player_id)).size,3);fill(view);const sameStart=view.jobs.length,samePending=view.controller.simulate();assert.equal(view.jobs.length,sameStart+1);assert.equal(view.jobs.at(-1).message.options.parlayLegs.length,3);view.finish(view.jobs.at(-1),{win:3700});await samePending;assert.match(visibleResult(view),/All legs win: 37\.0% simulated/,'actual joint outcomes replace an independent product of leg rates');assert.match(visibleResult(view),/same simulated games/);assert.doesNotMatch(visibleResult(view),/assumed independent/);
 fill(view,'54');const pushPending=view.controller.simulate();view.finish(view.jobs.at(-1),{win:3000,push:2000});await pushPending;view.input('parlayCombined','+500');assert.match(view.host.innerHTML,/at least one push: 20\.0%/);assert.match(view.host.innerHTML,/reduced-ticket rules/);assert.doesNotMatch(visibleResult(view),/Price requires|percentage points/,'whole-line refunds suppress unsupported price-gap math');
 // Targeted input updates retain the existing DOM and exact typed values.
 const sameDraft=view.controller.getDraft(),first=sameDraft[0],originalHTML=view.host.innerHTML,resultNode={innerHTML:''},reviews=sameDraft.map(c=>({dataset:{parlayReview:c.key},innerHTML:''})),combinedNode={value:'+500'};
 view.host.querySelectorAll=selector=>selector==='[data-parlay-review]'?reviews:[];view.host.querySelector=selector=>selector==='[data-parlay-result]'?resultNode:selector==='[data-parlay-combined]'?combinedNode:null;
 view.host.listeners.input({target:{dataset:{parlayLine:first.key},value:'54.0'}});assert.equal(view.host.innerHTML,originalHTML,'typing does not recreate active input nodes');assert.match(resultNode.innerHTML,/Enter each leg/);assert.match(reviews[0].innerHTML,/10\.0% pushes/);assert.equal(combinedNode.value,'');
 view.input('parlayCombined','+700');view.input('parlayStake','15');assert.equal(view.host.innerHTML,originalHTML,'combined odds and stake also preserve focus');view.controller.refresh();assert.equal(view.host.innerHTML,originalHTML,'unchanged periodic refresh does not replace an active input');delete view.host.querySelector;delete view.host.querySelectorAll;
 view.controller.generate();assert.equal(inputValue(view,first.key,'data-parlay-line'),'54.0','regeneration preserves the entered line string for the same player');
 view.change('parlayGame','CD');assert.equal(view.controller.generate().length,0);assert.match(view.host.innerHTML,/Fewer than two compatible legs/);assert.equal(await view.controller.simulate(),null);assert.equal(view.controller.add(),false,'short tickets cannot be saved as a complete parlay');view.controller.destroy();assert.deepEqual(view.host.listeners,{});
 // A changed local line cancels current workers and rejects their late output.
 const race=mount();race.controller.generate();fill(race);const oldRun=race.controller.simulate(),oldWorkers=[...race.jobs];assert(race.controller.setQuote(race.controller.getDraft()[0].key,{line:'54.5'}));assert(oldWorkers.every(j=>j.terminated));assert.equal(await oldRun,null);for(const job of oldWorkers)race.finish(job,{win:10000});assert.doesNotMatch(race.host.innerHTML,/All legs win:/);assert.equal(race.controller.add(),false);race.controller.destroy();
 // Imported main-board lines require the same protection, even without a
 // local input event between starting and completing the old simulation.
 for(const explicitRefresh of [false,true]){const importedRace=mount();draft=importedRace.controller.generate();for(const c of draft)importedRace.state.quotes[c.key]={line:'53.5',odds:'-110'};const run=importedRace.controller.simulate();importedRace.state.quotes[draft[0].key]={line:'54.5',odds:'-110'};if(explicitRefresh)importedRace.controller.refresh();importedRace.finishAll();assert.equal(await run,null);assert.doesNotMatch(importedRace.host.innerHTML,/All legs win:/,'old group counts cannot be assigned the new imported line fingerprint');assert.equal(importedRace.controller.add(),false);importedRace.controller.destroy()}
 const importedUpdate=mount();draft=importedUpdate.controller.generate();for(const c of draft)importedUpdate.state.quotes[c.key]={line:'53.5',odds:'-110'};await complete(importedUpdate);importedUpdate.input('parlayCombined','+500');const importedJobs=importedUpdate.jobs.length;importedUpdate.state.quotes[draft[0].key]={line:'53.5',odds:'-125'};importedUpdate.controller.refresh();assert.equal(importedUpdate.jobs.length,importedJobs);assert.match(visibleResult(importedUpdate),/All legs win:/,'imported price edits retain valid outcome counts');assert.equal(inputValue(importedUpdate,draft[0].key,'data-parlay-odds'),'-125');assert.doesNotMatch(visibleResult(importedUpdate),/Book’s combined price:/);importedUpdate.state.quotes[draft[0].key]={line:'54.5',odds:'-125'};importedUpdate.controller.refresh();assert.doesNotMatch(visibleResult(importedUpdate),/All legs win:/,'imported line edits invalidate completed outcomes');importedUpdate.controller.destroy();
 for(const change of ['source','kickoff','removed']){const changed=mount();changed.controller.generate();fill(changed);const run=changed.controller.simulate(),jobs=[...changed.jobs];if(change==='source')changed.state.signature='source-2';if(change==='kickoff')changed.setTime(now+3600000);if(change==='removed')changed.state.candidates=changed.state.candidates.filter(c=>c.key!==changed.controller.getDraft()[0].key);changed.controller.refresh();assert.equal(await run,null);assert(jobs.every(j=>j.terminated));for(const job of jobs)changed.finish(job,{win:10000});assert.equal(changed.controller.getDraft().length,0);assert.doesNotMatch(changed.host.innerHTML,/All legs win:/);assert.equal(changed.controller.add(),false);changed.controller.destroy()}
 for(const malformed of ['request','count','inner-count','partition','error']){const bad=mount();bad.change('parlayMode','same');bad.controller.generate();fill(bad);const run=bad.controller.simulate(),job=bad.jobs[0];if(malformed==='request')bad.finish(job,{}, {requestId:-1});else if(malformed==='count')bad.finish(job,{}, {result:{count:1000,parlay:{}}});else if(malformed==='inner-count'){const count=1000;bad.finish(job,{}, {result:{count:10000,parlay:{count,legs:3,allWinCount:600,nonLossCount:600,pushOnlyCount:0,lossCount:400,allWinRate:.6,nonLossRate:.6,pushOnlyRate:0,lossRate:.4}}})}else if(malformed==='partition'){const count=10000;bad.finish(job,{}, {result:{count,parlay:{count,legs:3,allWinCount:6000,nonLossCount:6000,pushOnlyCount:0,lossCount:1,allWinRate:.6,nonLossRate:.6,pushOnlyRate:0,lossRate:.4}}})}else job.onerror();assert.equal(await run,null);assert.doesNotMatch(bad.host.innerHTML,/All legs win:/);assert.equal(bad.controller.add(),false);bad.controller.destroy()}
 const timeout=mount();timeout.controller.generate();fill(timeout);const timed=timeout.controller.simulate();assert([...timeout.timers.values()].every(t=>t.delay===45000));timeout.timers.values().next().value.fn();assert.equal(await timed,null);assert.match(timeout.host.innerHTML,/timed out/);timeout.controller.destroy();
 const missing=mount();missing.controller.generate();fill(missing);missing.state.simulations=new Map();assert.equal(await missing.controller.simulate(),null);assert.equal(missing.jobs.length,0);assert.equal(missing.controller.add(),false);missing.controller.destroy();
 const two=mount();two.change('parlayCount',2);assert.equal(two.controller.generate().length,2);fill(two);await complete(two);assert.equal(two.controller.add(),true);assert.equal(two.picks.length,3);two.controller.destroy();
 // The Top Plays handoff exposes all supported categories and clones manual
 // quotes while retaining its simulation cache and source/freshness guards.
 const topHost=node(),topJobs=[],sourcePool=candidates(),topFixtures=[...new Map(sourcePool.map(c=>[c.fixture.game_id,c.fixture])).values()],topRecords=[...new Map(sourcePool.map(c=>[c.p.player_id,c.p])).values()];
 const topState={records:topRecords,fixtures:topFixtures,feedGeneratedAt:stamp,fixturesGeneratedAt:stamp,excluded:()=>false};
 const board=topUI.create({root:topHost,heading:{textContent:''},status:{textContent:''},now:()=>now,getState:()=>topState,getGame:()=> 'ALL',setTimeout:()=>1,clearTimeout(){},quickSlip:{add(){}},workerFactory(){const worker={terminate(){},postMessage(message){this.message=message}};topJobs.push(worker);return worker}});
 const topPending=board.refresh();assert.equal(board.getBuilderState().ready,false);for(const worker of topJobs){const players=worker.message.players,markets=players.flatMap(p=>top.defs.filter(d=>d.positions.includes(p.pos)).flatMap(d=>d.steps.map(line=>({id:p.player_id,market:d.key,line,scenarioRate:.9-line*.0005,modeledMean:d.key==='receptions'?8:110}))));worker.onmessage({data:{result:{markets,settlements:[]}}})}await topPending;
 let supplied=board.getBuilderState();assert.equal(supplied.ready,true);assert(supplied.candidates.length>3);assert(supplied.candidates.every(c=>c.fixture?.game_id));assert.equal(supplied.fixtures.length,4);assert(supplied.simulations instanceof Map);const signature=supplied.signature;
 await board.setCategory('REC');assert.equal(board.getBuilderState().signature,signature,'category selection does not discard the builder source');const mainRow=top.select(board.getResult(),'REC')[0];assert(board.setBookQuote(mainRow.key,{line:'54.5',odds:'-115'}));supplied=board.getBuilderState();assert.deepEqual(supplied.quotes[mainRow.key],{line:'54.5',odds:'-115'});supplied.quotes[mainRow.key].odds='-999';assert.equal(board.getBuilderState().quotes[mainRow.key].odds,'-115','builder cannot mutate the main card quote snapshot');topState.records=topState.records.map(p=>({...p}));assert.equal(board.getBuilderState().ready,false,'changed feed content blocks stale builder state before refresh');board.destroy();
 let signed=true;
 const priced=mount({uniqueResearch:true,enablePriceScreen:true,canUseLiveOdds:()=>signed,prepareLiveOdds:async()=>{},getLiveQuote:c=>signed&&['d','e','f'].includes(c.p.player_id)?{display_selection:c.line+'+ receiving yards',american_odds:110}:null,reviewLiveQuote:()=>({estimatedEv:.10})});
 const pricedWork=priced.controller.generatePriceScreened();
 await Promise.resolve();await Promise.resolve();
 for(let i=0;i<priced.jobs.length;i++){
  const worker=priced.jobs[i],request=worker.message;
  const outcomeSetId='priced-'+i;
  const playerOutcomes=request.options.collectPlayerOutcomes.map(m=>({id:m.id,market:m.market,outcomeSetId,values:Array.from({length:10000},(_,k)=>k<5500?70:40)}));
  worker.onmessage({data:{requestId:request.requestId,result:{count:10000,seed:982451653,outcomeSetId,playerOutcomes}}});
 }
 await pricedWork;
 assert.deepEqual(new Set(priced.controller.getDraft().map(c=>c.p.player_id)),new Set(['d','e','f']));
 assert.match(priced.host.innerHTML,/Price-screened research/);assert.match(priced.host.innerHTML,/individual leg only/);
 signed=false;await priced.controller.generatePriceScreened();assert.equal(priced.controller.getDraft().length,0);assert.match(priced.host.innerHTML,/Sign in/);
 priced.controller.destroy();
 const diagnostics=mount({uniqueResearch:true,enablePriceScreen:true,canUseLiveOdds:()=>true,prepareLiveOdds:async()=>{},
  getLiveQuote:c=>['a','b','c'].includes(c.p.player_id)?{american_odds:c.p.player_id==='b'?-250:110,display_selection:'exact'}:null,
  reviewLiveQuote:c=>({estimatedEv:c.p.player_id==='c'?-.1:.1})});
 diagnostics.state.candidates=[{...candidate('a'),scenarioRate:.80},candidate('b'),candidate('c'),candidate('d','CD')];
 assert.equal(await diagnostics.controller.generatePriceScreened(),null);
 assert.equal(diagnostics.controller.getDraft().length,0);
 assert.match(diagnostics.host.innerHTML,/3 fresh exact quotes matched eligible research. 1 failed the simulation rules, 1 failed the price rules, and 1 lacked positive model-estimated value/);
 assert.doesNotMatch(diagnostics.host.innerHTML,/Sign in or retry/);
 assert.equal(diagnostics.jobs.length,0);
 diagnostics.controller.destroy();
 // Main candidates can reach price review without any hidden alternate line/rate.
 const main=mount({uniqueResearch:true,canUseLiveOdds:()=>true,prepareLiveOdds:async()=>{},
  getMainQuote:c=>({line:c.p.player_id==='c'?39.5:53.5,line_type:'main',american_odds:c.p.player_id==='b'?-200:110,bookmaker:'hardrockbet',observed_at:stamp,commence_time:c.fixture.kickoff_at})});
 main.state.candidates=[...main.state.candidates.slice(0,3),{...main.state.candidates[4],researchScore:69}].map(c=>({...c,mainResearch:true,line:null,scenarioRate:null,alternatives:[]}));
 assert.equal(await main.controller.generatePriceScreened(),null);assert.equal(main.jobs.length,0);assert.equal(main.controller.getDraft().length,0);
 assert.match(main.host.innerHTML,/3 fresh Hard Rock main-line quotes matched\. 1 failed the simulation rules, 0 failed the price rules, and 1 lacked positive model value/);
 main.controller.destroy();
 const stress=mount({uniqueResearch:true,marketStressSport:'NFL',canUseLiveOdds:()=>true,prepareLiveOdds:async()=>{},getMainQuote:c=>({line:53.5,line_type:'main',american_odds:110,opposite_american_odds:-130,bookmaker:'hardrockbet',observed_at:stamp,opposite_observed_at:stamp,commence_time:c.fixture.kickoff_at})});
 stress.state.candidates=stress.state.candidates.filter(c=>c.market==='recYards').map(c=>({...c,mainResearch:true,line:null,scenarioRate:null,alternatives:[]}));
 assert.equal(await stress.controller.generatePriceScreened(),null);assert.equal(stress.jobs.length,0);assert.equal(stress.controller.getDraft().length,0);assert.match(stress.host.innerHTML,/locked no-vig market stress test/);stress.controller.destroy();
 console.log('NFL parlay UI: full-pool drafts, exact quoted lines, joint game outcomes, bounded workers, price/push handling, saved legs, input persistence and stale-result guards PASS');
})().catch(error=>{console.error(error);process.exitCode=1});
