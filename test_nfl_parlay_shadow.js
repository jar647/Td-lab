'use strict';
const assert=require('node:assert/strict'),{search}=require('./nfl_parlay_shadow');
const now=1796644800000,g={"game_id":"g","home":"A","away":"B","kickoff_at":"2026-12-07T23:00:00Z"};
const create=(id,score)=>({p:{player_id:id,player:id,team:'A',opp:'B',pos:'WR',availability:'ROSTER_ACTIVE',playerAppearancesVerified:true,last5GamesPlayed:5,last5GameStats:Array.from({length:5},()=>({targets:5,receptions:3,recYards:40}))},fixture:g,market:'receptions',side:'at_least',line:3,scenarioRate:.6,researchScore:score,score});
const a=create('a',90),b=create('b',95),c=create('c',85);
const arr=f=>Array.from({length:1000},(_,i)=>f(i)?3:0),sim={count:1000,outcomeSetId:'batch',playerOutcomes:[{id:'a',market:'receptions',values:arr(i=>i<600),outcomeSetId:'batch'},{id:'b',market:'receptions',values:arr(i=>i>=400),outcomeSetId:'batch'},{id:'c',market:'receptions',values:arr(i=>i<600),outcomeSetId:'batch'}]};
const sims=new Map([['g',sim]]),opts={count:2,mode:'same',gameId:'g',now},r=search([a,b,c],sims,opts);
assert.equal(r.jointProbability,.6);assert.deepEqual(r.legs.map(x=>x.p.player_id).sort(),['a','c']);
assert.equal(search([a,a],sims,opts).shortfall,1);
assert.equal(search([{...a,scenarioRate:.7},b],sims,opts).shortfall,1);
assert.equal(search([a,b,c],sims,{...opts,mode:'across'}).shortfall,1);
assert.equal(search([a,b,c],sims,{...opts,mode:'custom',gameIds:['other']}).shortfall,2);
assert.equal(search([a,b,c],sims,{...opts,now:Date.parse(g.kickoff_at)}).shortfall,2);
assert.equal(search([{...a,market:'anytime_td'},b],sims,opts).shortfall,1);
assert.deepEqual(search([c,b,a],sims,opts).legs.map(x=>x.p.player_id),r.legs.map(x=>x.p.player_id));
console.log('NFL shadow combination search tests passed');

{
 const adapter=require('./nfl_parlay_provisional');const cs=[a,b,c].map(x=>({...x,key:x.p.player_id})),offers=cs.map(x=>({id:x.key,candidateKey:x.key,line:x.line-.5}));
 const selected=adapter.select(cs,offers,sims,{...opts,research:true,provisional:true});assert.equal(selected.algorithm,'nfl-exact-profit-v1');assert.equal(selected.jointFrequency,.6);assert.equal(selected.groups[0].parlay.allWinCount,600);assert.equal(new Set(selected.legs.map(l=>l.p.player_id)).size,2);
 for(const provisional of [false,true])assert.equal(adapter.select(cs,offers,sims,{...opts,research:true,provisional}).algorithm,'nfl-exact-profit-v1');
 assert.equal(adapter.select(cs,offers,sims,{...opts,research:false,provisional:true}).algorithm,'nfl-exact-profit-v1');
 const missingOffer=adapter.select(cs,offers.slice(1),sims,{...opts,research:true,provisional:true});assert.equal(missingOffer.algorithm,'nfl-exact-profit-v1');assert(!missingOffer.legs.some(l=>l.key==='a'),'offers without a quote are not invented');
}

{
 const adapter=require('./nfl_parlay_provisional');
 const cs=Array.from({length:12},(_,i)=>({...create('long-'+i,90-i),key:'long-'+i}));
 const simLong={count:1000,outcomeSetId:'long-batch',playerOutcomes:cs.map(c=>({id:c.p.player_id,market:c.market,values:arr(i=>i<600),outcomeSetId:'long-batch'}))};
 const longSims=new Map([['g',simLong]]),offers=cs.map(c=>({id:c.key,candidateKey:c.key,line:c.line-.5}));
 for(const count of [6,7,8,9,10]){
  const result=adapter.select(cs,offers,longSims,{...opts,count,research:true,provisional:true});
  assert.equal(result.algorithm,'nfl-exact-profit-v1');assert.equal(result.legs.length,count);assert.equal(new Set(result.legs.map(c=>c.p.player_id)).size,count);assert.equal(result.groups[0].parlay.allWinCount,600);assert.equal(result.groups[0].parlay.legs,count);assert.equal(result.jointFrequency,.6);
 }
 const limited=adapter.select(cs.slice(0,7),offers.slice(0,7),longSims,{...opts,count:10,research:true,provisional:true});assert.equal(limited.algorithm,'nfl-exact-profit-v1');assert.equal(limited.shortfall,3);assert.match(limited.reason,/7 compatible qualifying legs of 10/);
 assert.equal(search(cs,longSims,{...opts,count:11}).requested,0);
}

// A fallback must not bypass the same distinct-player rule as the weighted search.
{
 const adapter=require('./nfl_parlay_provisional'),optimizer=require('./nfl_parlay_optimizer');
 const original=[a,b].flatMap(x=>[{...x,key:x.p.player_id+'-catch'},{...x,key:x.p.player_id+'-yards',market:'recYards',line:30}]);
 const allRows=original.map(c=>({id:c.p.player_id,market:c.market,values:Array.from({length:1000},(_,i)=>i<600?c.line:0),outcomeSetId:'duplicates'}));
 const batches=new Map([['g',{count:1000,outcomeSetId:'duplicates',playerOutcomes:allRows}]]),offers=original.map(c=>({id:c.key,candidateKey:c.key,line:c.line-.5}));
 const config={...opts,count:4,research:true};
 assert.equal(optimizer.optimize(original,offers,batches,config).legs.length,2,'one prop per player is enforced across all tickets');
 for(const provisional of [true,false]){const result=adapter.select(original,offers,batches,{...config,provisional});assert.equal(result.available,true);assert.equal(result.legs.length,2);assert.equal(result.shortfall,2);assert.equal(new Set(result.legs.map(c=>c.p.player_id)).size,2);assert.match(result.reason,/compatible qualifying legs/);}
 const expanded=[...original,...['d','e'].map(id=>({...create(id,80),key:id}))];
 const expandedBatches=new Map([['g',{count:1000,outcomeSetId:'duplicates',playerOutcomes:[...allRows,...expanded.slice(4).map(c=>({id:c.p.player_id,market:c.market,values:arr(i=>i<600),outcomeSetId:'duplicates'}))]}]]);
 const expandedOffers=expanded.map(c=>({id:c.key,candidateKey:c.key,line:c.line-.5}));
 const fallback=adapter.select(expanded,expandedOffers,expandedBatches,{...config,provisional:false});assert.equal(fallback.available,true);assert.equal(new Set(fallback.legs.map(c=>c.p.player_id)).size,4);
 const manuallyPriced=optimizer.optimize(original,offers.map(o=>({...o,odds:-110})),batches,{...config,research:false,onePlayer:true});assert.equal(manuallyPriced.available,false,'manual count-four comparison cannot repeat a player across markets');
 const manualTwo=optimizer.optimize(original,offers.map(o=>({...o,odds:-110})),batches,{...config,count:2,research:false,onePlayer:true});assert.equal(manualTwo.available,true);assert.equal(manualTwo.legs.length,2);assert.equal(new Set(manualTwo.legs.map(c=>c.p.player_id)).size,2,'manual book comparison also uses one prop per player');
}
