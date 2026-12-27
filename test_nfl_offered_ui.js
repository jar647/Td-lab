'use strict';
const assert=require('node:assert/strict'),engine=require('./nfl_game_engine'),ui=require('./nfl_parlay_ui');
const now=Date.parse('2026-11-19T16:00:00Z'),fixture={game_id:'AB',home:'A',away:'B',kickoff_at:new Date(now+3600000).toISOString()};
const records=[];for(const [team,opp]of [['A','B'],['B','A']])for(const pos of ['QB','WR','RB','TE'])records.push({player_id:team+pos,player:team+pos,team,opp,pos,market:'ATD',availability:'ROSTER_ACTIVE',injuryReportStatus:'ACTIVE',playerAppearancesVerified:true,last5GamesPlayed:5,
 seasonGameStats:Array.from({length:5},(_,i)=>({gameId:team+i,week:i+1,passAttempts:32,passYards:250,rushAttempts:pos==='RB'?16:2,rushYards:60,targets:8,receptions:6,recYards:90})),last5GameStats:Array.from({length:5},()=>({targets:8,receptions:6,recYards:90,rushAttempts:16,rushYards:60}))});
const candidates=records.filter(p=>p.pos!=='QB').map((p,i)=>({p,key:'AB|'+p.player_id+'|recYards',fixture,market:'recYards',side:'at_least',line:60,scenarioRate:.7,researchScore:85-i,score:100,d:{key:'recYards',label:'receiving yards'}}));
const base=engine.simulate(records,10000,982451653,[],{collectSettlements:true});
function mount(optimizerWorkerFactory,options={}){
 const host={innerHTML:'',listeners:{},addEventListener(k,v){this.listeners[k]=v},removeEventListener(k){delete this.listeners[k]}};
 const state={ready:true,signature:'fresh-1',candidates:candidates.slice(0,1),offeredCandidates:candidates,fixtures:[fixture],records,simulations:new Map([['AB',base]]),quotes:{}};
 const jobs=[],saved=[{sport:'NBA',player:'Saved existing'}],timers=new Map();let serial=0;
 const controller=ui.create({optimizerWorkerFactory,root:host,getState:()=>state,now:()=>now,quickSlip:{add:p=>saved.push(p)},setTimeout(fn){timers.set(++serial,fn);return serial},clearTimeout(id){timers.delete(id)},workerFactory(){const job={terminate(){this.terminated=true},postMessage(m){this.message=m}};jobs.push(job);return job},...options});
 const change=(key,value)=>host.listeners.change({target:{dataset:{[key]:''},value:String(value)}}),input=(key,value)=>host.listeners.input({target:{dataset:{[key]:''},value:String(value)}});
 function finish(job){const m=job.message,result=engine.simulate(m.players,m.count,m.seed,m.selected,m.options);job.onmessage({data:{requestId:m.requestId,result}})}
 return {host,state,jobs,saved,timers,controller,change,input,finish};
}
(async()=>{
 const view=mount();view.change('parlayMode','same');view.change('parlayGame','AB');view.change('parlayCount',2);
 assert.match(view.host.innerHTML,/Compare my options/);assert.match(view.host.innerHTML,/Generate 2 research legs/);
 assert.equal(await view.controller.optimize(),null);assert.equal(view.jobs.length,0,'no invented book offers');
 const a=candidates.find(c=>c.p.player_id==='AWR'),b=candidates.find(c=>c.p.player_id==='BWR');
 assert(view.controller.addOffer(a.key,{line:49.5,odds:'-110'}));assert(view.controller.addOffer(a.key,{line:74.5,odds:'+100'}));assert(view.controller.addOffer(b.key,{line:74.5,odds:'-120'}));
 assert.equal(view.controller.getOffers().length,3);assert.equal(view.controller.addOffer(b.key,{line:50.1,odds:'-90'}),false);
 const pending=view.controller.optimize();assert.equal(view.jobs.length,1);const job=view.jobs[0];assert.equal(job.message.options.collectPlayerOutcomes.length,2,'multiple offered lines reuse one aligned player-market outcome array');
 view.controller.refresh();assert(!job.terminated,'ordinary same-source refresh cannot cancel comparison');view.finish(job);const selected=await pending;
 assert(selected.available,selected.reason);assert.equal(view.controller.getDraft().length,2);assert(selected.legs.some(c=>c.key===b.key),'selection may use supported players outside the default visible cards');
 assert.match(view.host.innerHTML,/Selected book OVER/);assert.match(view.host.innerHTML,/All legs win:/);assert.match(view.host.innerHTML,/Model expected profit on \$1/);assert.match(view.host.innerHTML,/Uncalibrated research only/);assert.match(view.host.innerHTML,/Pushes and void legs are not credited/);assert.match(view.host.innerHTML,/readonly/);assert.match(view.host.innerHTML,/Individual prices are not multiplied/);
 assert.equal(view.controller.setQuote(a.key,{line:'79.5'}),false,'changing an optimized line must rerank the alternatives');
 const selectedFirst=view.controller.getDraft()[0];assert(view.controller.setQuote(selectedFirst.key,{odds:'+120'}));assert.equal(view.controller.getOffers().find(o=>o.id===selectedFirst.offerId).odds,'+120','a revised selected price must persist into the next comparison');
 view.input('parlayCombined','+500');assert.match(view.host.innerHTML,/returns \$60\.00/);assert.equal(view.controller.add(),true);assert.equal(view.saved.length,3);assert.equal(view.saved[0].sport,'NBA');
 for(const p of view.saved.slice(1)){assert.equal(p.side,'over');assert([49.5,74.5].includes(p.line));assert(p.scenarioRate>=.5&&p.scenarioRate<=.75);assert([-110,-120,100,120].includes(p.americanOdds))}
 const id=view.controller.getOffers()[0].id;assert(view.controller.removeOffer(id));assert.equal(view.controller.getDraft().length,0);assert.equal(view.controller.add(),false,'changing the offered pool invalidates the previous selected ticket');
 const stale=mount();stale.change('parlayMode','same');stale.change('parlayCount',2);stale.controller.addOffer(a.key,{line:49.5,odds:'-110'});stale.controller.addOffer(b.key,{line:49.5,odds:'-110'});const awaiting=stale.controller.optimize();stale.state.signature='changed';stale.finish(stale.jobs[0]);assert.equal(await awaiting,null);assert.equal(stale.controller.getDraft().length,0);
 const failure=mount();failure.change('parlayMode','same');failure.change('parlayCount',2);failure.controller.addOffer(a.key,{line:49.5,odds:'-110'});failure.controller.addOffer(b.key,{line:49.5,odds:'-110'});const bad=failure.controller.optimize();failure.jobs[0].onmessage({data:{requestId:999,result:{count:10000}}});assert.equal(await bad,null);assert.equal(failure.controller.getDraft().length,0);assert.match(failure.host.innerHTML,/aligned outcomes/);
 const optimizer=require('./nfl_parlay_optimizer');
 const research=mount(()=>({terminate(){},postMessage(m){
  assert.equal(m.options.research,true);
  assert(m.offers.every(o=>o.odds===undefined));
  this.onmessage({data:{requestId:m.requestId,result:optimizer.optimize(m.candidates,m.offers,new Map(m.simulations),m.options)}});
 }}));
 research.change('parlayMode','same');research.change('parlayCount',2);
 research.state.candidates=candidates.map(c=>({...c,line:80,scenarioRate:base.markets.find(row=>row.id===c.p.player_id&&row.market===c.market&&row.line===80).scenarioRate}));
 research.state.offeredCandidates=research.state.candidates;
 const researchPending=research.controller.generate();
 assert.equal(research.jobs.length,1);
 research.finish(research.jobs[0]);
 const researchResult=await researchPending;
 assert(researchResult.available,researchResult.reason);
 assert.match(research.host.innerHTML,/Joint research hit frequency/);
 assert.equal(research.controller.getDraft().length,2);
 assert.equal(research.controller.getOffers().length,0);
 const qualifying=research.state.candidates.filter(c=>c.scenarioRate>=.5&&c.scenarioRate<=.75);
 assert.ok(qualifying.length>=2);
 research.state.offeredCandidates=[...qualifying.slice(0,2),{...qualifying.at(-1),researchScore:69}];
 research.change('parlayCount',10);
 const shortPending=research.controller.generate();
 research.finish(research.jobs.at(-1));
 const short=await shortPending;
 assert.equal(short.shortfall,8);
 assert.equal(research.controller.getDraft().length,2);
 assert.match(research.host.innerHTML,/2 compatible qualifying legs of 10 requested/);
 const addResearchButton={dataset:{parlayAddResearch:''},closest(){return this;}};
 research.host.listeners.click({target:addResearchButton});
 const {verdict}=require('./quick_slip_smart');
 assert.deepEqual(research.saved.slice(1).map(p=>verdict(p).label),['KEEP','KEEP']);
 research.controller.destroy();
 view.controller.destroy();stale.controller.destroy();failure.controller.destroy();
 console.log('NFL offered UI: exact options before selection, broader pool, real shared simulation, refresh/race guards, actual payout, quote edits and preserved Quick Slip PASS');
})().catch(error=>{console.error(error);process.exitCode=1});

(async()=>{
 const book=require('./nfl_book_review');
 const quotes=new Map();
 for(const c of candidates){
  const settlement=base.settlements.find(r=>r.id===c.p.player_id&&r.market===c.market);
  for(let line=40;line<=150;line+=.5){
   const exact=book.settleLine(settlement,line);
   if(exact&&exact.winRate>=.55&&exact.winRate<=.7){quotes.set(c.key,{line_type:'main',line,american_odds:-110,display_selection:'Over '+line,bookmaker:'hardrockbet',observed_at:new Date(now-60000).toISOString(),commence_time:fixture.kickoff_at,side:'Over'});break;}
  }
 }
 assert(quotes.size>=2);
 const view=mount(undefined,{getMainQuote:c=>quotes.get(c.key)||null,prepareLiveOdds:async()=>{},canUseLiveOdds:()=>true,enablePriceScreen:true,uniqueResearch:true});
 view.change('parlayMode','same');view.change('parlayCount',2);
 assert.doesNotMatch(view.host.innerHTML,/Add offered alternative|Compare my options|Explore mixed research/);
 const pending=view.controller.generate();await new Promise(r=>setImmediate(r));
 assert(view.jobs.length>0,view.host.innerHTML);view.finish(view.jobs.at(-1));
 const result=await pending;assert(result.available,result.reason);
 const draft=view.controller.getDraft();assert.equal(draft.length,2);assert(draft.every(c=>c.mainLine===quotes.get(c.key).line&&c.valueGap>0));
 assert.match(view.host.innerHTML,/Hard Rock main line OVER [\d.]+ at -110: model [\d.]+% chance; price needs [\d.]+%/);assert.match(view.host.innerHTML,/fair price would pay \$[\d.]+/);
 assert.match(view.host.innerHTML,/Total odds \+\d+/);assert.match(view.host.innerHTML,/stake pays \$[\d.]+/);assert.match(view.host.innerHTML,/Fair price for the model.s [\d.]+% chance would pay \$[\d.]+/);
 assert.equal(view.controller.setQuote(draft[0].key,{line:'50.5'}),false);
 assert(view.controller.add());assert(view.saved.slice(1).every(p=>draft.some(c=>c.p.player_id===p.playerId&&p.line===c.mainLine&&p.side==='over')));
 quotes.delete(draft[0].key);assert.equal(view.controller.add(),false);assert.equal(view.controller.getDraft().length,0);
 for(const [key,q] of quotes)quotes.set(key,{...q,american_odds:-400});
 assert.equal(await view.controller.generate(),null);assert.match(view.host.innerHTML,/No value legs/);assert.match(view.host.innerHTML,/model chance above the price chance/);assert.equal(view.controller.getDraft().length,0);
 quotes.clear();assert.equal(await view.controller.generate(),null);assert.equal(view.controller.getDraft().length,0);
 view.controller.destroy();console.log('NFL main-only generator: value filter, payout math, strict lines, exact joint outcomes, missing quote rejection PASS');
})().catch(e=>{console.error(e);process.exitCode=1});
