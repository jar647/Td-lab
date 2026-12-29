/* Run: node test_nfl_top_plays.js. Main NFL picks and public capture share this contract. */
'use strict';
const assert=require('node:assert/strict');
const api=require('./nfl_top_plays.js'),goal=require('./nfl_goal1.js');
const now=Date.parse('2026-11-13T14:00:00Z'),stamp=new Date(now).toISOString();
const fixture={game_id:'2026_10_A_B',home:'A',away:'B',kickoff_at:new Date(now+86400000).toISOString()};
const options={now,fixtures:[fixture],feedGeneratedAt:stamp,fixturesGeneratedAt:stamp};
function player(id,pos='RB',team='A',extra={}){
 const stats={passYards:300,rushYards:100,recYards:100,receptions:8,rushTDs:0,recTDs:0,passTDs:3};
 return {player:id,player_id:id,team,opp:team==='A'?'B':'A',pos,season:2026,market:'ATD',availability:'ROSTER_ACTIVE',injuryReportStatus:'NOT_REPORTED',playerAppearancesVerified:true,games:5,last5GamesPlayed:5,
  playerPassYards:300,playerPassAttempts:40,recent3PassYards:300,recent3PassAttempts:40,defPassYardsAllowed:300,defPassAttemptsAllowed:40,
  playerRushYards:100,playerCarries:20,recent3RushYards:100,recent3Carries:20,defRushYardsAllowed:100,defRushAttemptsAllowed:20,
  playerRecYards:100,playerTargets:10,recent3RecYards:100,recent3Targets:10,defRecYardsAllowed:130,defTargetsAllowed:13,
  playerReceptions:8,recent3Receptions:8,defReceptionsAllowed:9,
  tdallowed:0,rzallowed:0,playerRz:0,rzshare:0,playerAnytimeTDs:0,recent3AnytimeTDs:0,
  last5GameStats:Array.from({length:5},()=>({...stats})),seasonGameStats:Array.from({length:5},()=>({...stats})),
  defenseOpponentRatio:{PASS:1,RUSH:1,REC:1,CATCH:1},...extra};
}
function simulation(records){return {markets:records.flatMap(p=>api.defs.filter(d=>d.positions.includes(p.pos)).flatMap(d=>d.steps.map(line=>({id:p.player_id,market:d.key,line,scenarioRate:.8,modeledMean:p[d.season]}))))};}
const full=[player('rb'),player('wr','WR','B'),player('qb','QB'),player('te','TE','B'),player('rb2','RB','B')];
// Every consumer must pass the same model-input pool, including historyless
// roster/depth evidence. Verified feed rows always take precedence.
const firstUnit={sourceStatus:'ok',unit:'first',order:1,position:'QB',source:'https://example.com/depth',observedAt:stamp,season:2026};
const rosterQB=player('new-qb','QB','A',{displayOnly:true,playerAppearancesVerified:false,games:0,seasonGamesPlayed:0,last5GamesPlayed:0,
 playerPassYards:null,recent3PassYards:null,playerPassAttempts:null,seasonGameStats:[],last5GameStats:[],depthChart:firstUnit});
const staleSidecar={...full[0],displayOnly:true,playerAppearancesVerified:false,playerRushYards:null};
const namedSidecar={...rosterQB,player_id:null,player:'Name-only roster identity'};
const extras=[staleSidecar,rosterQB,{...rosterQB,player:'Duplicate metadata'},namedSidecar,{...namedSidecar},
 {...rosterQB,team:'C',opp:'D'}];
const preservedFeed=JSON.stringify(full),preservedExtras=JSON.stringify(extras);
const merged=api.mergeRecords(full,extras);
assert.notEqual(merged,full,'merging returns a new array');
assert.equal(merged.length,full.length+3,'verified identities win and repeated extra identities are appended once');
assert.equal(merged.find(r=>r.player_id==='rb'),full[0]);
assert.equal(merged.find(r=>r.player_id==='new-qb'&&r.team==='A'),rosterQB);
assert.equal(merged.find(r=>r.player_id==='new-qb'&&r.team==='A').depthChart,firstUnit,'sourced first-unit metadata is retained without alteration');
assert.deepEqual(merged.find(r=>r.player_id==='new-qb'&&r.team==='A').seasonGameStats,[]);
assert.equal(merged.find(r=>r.player_id==='new-qb'&&r.team==='A').playerAppearancesVerified,false);
assert.equal(JSON.stringify(full),preservedFeed);assert.equal(JSON.stringify(extras),preservedExtras);
assert.deepEqual(api.mergeRecords(null,null),[]);
const rosterModel=simulation(merged);
for(const d of api.defs)for(const line of d.steps)rosterModel.markets.push({id:'new-qb',market:d.key,line,scenarioRate:.9,modeledMean:300});
const mergedBuild=api.build(merged,fixture,rosterModel,options);
assert(!mergedBuild.candidates.some(c=>c.p.player_id==='new-qb'),'depth evidence cannot fabricate player history or make a historyless QB recommendable');
const built=api.build(full,fixture,simulation(full),options);
assert.equal(built.ready,true);assert.equal(built.status,'ok');assert(built.candidates.length>3);
assert.equal(built.topThree.length,3);assert.equal(new Set(built.topThree.map(c=>c.p.player_id)).size,3);
assert.equal(built.bestSingle.key,built.topThree[0].key);
assert(built.candidates.every(c=>c.researchScore>=60&&c.researchScore<=100&&c.side==='at_least'));
assert(built.candidates.every((c,i,a)=>!i||a[i-1].researchScore>=c.researchScore));
for(const category of ['ALL','PASS','RUSH','REC','CATCH']){
 const selected=api.select(built,category);assert(selected.length,category+' has supported plays');
 assert(selected.every(c=>category==='ALL'||c.category===category));
 assert.equal(new Set(selected.map(c=>c.p.player_id)).size,selected.length);
}
assert.deepEqual(api.select(built,'PTD'),[],'players without passing-TD inputs are not recommended for passing TDs');
assert.equal(api.select(built,'ALL',1).length,1);assert.deepEqual(api.select(built,'ALL',0),[]);
assert.deepEqual(api.select({candidates:[null,{},false]}),[],'unknown candidate shapes cannot produce a selection');
assert.deepEqual(new Set(built.visible.map(c=>c.key)),new Set(api.categories.flatMap(category=>api.select(built,category)).map(c=>c.key)));
assert(built.visible.some(c=>c.category==='PASS'),'capture includes reachable market-filter plays outside the overall top three');
assert.equal(new Set(built.visible.map(c=>c.key)).size,built.visible.length);
const ranked=api.select({candidates:[{...built.candidates[0],p:{...full[0],player_id:'one'},key:'one',researchScore:60,score:9999},{...built.candidates[0],p:{...full[1],player_id:'two'},key:'two',researchScore:61,score:1}]});
assert.equal(ranked[0].key,'two','bounded matchup score takes precedence over line utility');

// Exact score boundary stays independent of the old unbounded line-selection score.
const boundary=player('boundary','RB','A',{playerRushYards:39,playerCarries:10,recent3RushYards:39,recent3Carries:10,defRushAttemptsAllowed:10,
 playerRecYards:null,playerReceptions:null,playerTargets:null,recent3Targets:null,
 last5GameStats:[40,50,60,70,0].map(rushYards=>({rushYards}))});
assert.equal(goal.matchupScore(boundary,'RUSH'),60);
const boundaryBuilt=api.build([boundary],fixture,simulation([boundary]),options);
assert.equal(boundaryBuilt.candidates.length,1);assert.equal(boundaryBuilt.bestSingle.researchScore,60);
const below={...boundary,playerRushYards:38};assert.equal(goal.matchupScore(below,'RUSH'),59);
assert.equal(api.build([below],fixture,simulation([below]),options).candidates.length,0);
const alt=boundaryBuilt.bestSingle.alternatives;
assert(alt.some(a=>a.default&&a.line===boundaryBuilt.bestSingle.line));
assert(alt.every(a=>Number.isFinite(a.scenarioRate)&&Number.isFinite(a.modeledMean)&&a.sample===5));
assert.equal(alt.find(a=>a.line===40).hits,4,'alternate history uses actual >= threshold outcomes');
const changedSimulation=simulation([boundary]);changedSimulation.markets.find(r=>r.market==='rushYards'&&r.line===60).scenarioRate=.3;
const supported=api.build([boundary],fixture,changedSimulation,options).bestSingle.alternatives;
assert.equal(supported.find(a=>a.line===60).scenarioRate,.3,'alternate frequency comes from the matching actual simulation market');

// Default lines balance meaningful production with the generated frequency;
// easier 90%+ thresholds cannot win just because their hit count is higher.
function lineLookup(record,market,modeledMean,rates){
 return new Map(Object.entries(rates).map(([line,scenarioRate])=>[
  record.player_id+'|'+market+'|'+line,{id:record.player_id,market,line:Number(line),scenarioRate,modeledMean}]));
}
const rushDefinition=api.defs.find(d=>d.key==='rushYards');
const cook=player('james-cook','RB','A',{player:'James Cook'});
const cookModel=lineLookup(cook,'rushYards',112.9,{25:.9996,40:.9935,50:.9789,60:.9486,70:.8914,80:.807,100:.597});
const cookOriginal=JSON.stringify({record:cook,lookup:[...cookModel]});
const cookDefault=api.choose(cook,rushDefinition,cookModel);
assert.equal(cookDefault.line,80,'Cook selects 80+ instead of the easier 60+ default');
assert.equal(cookDefault.scenarioRate,.807);assert.equal(cookDefault.modeledMean,112.9);
assert.equal(cookDefault.researchScore,goal.matchupScore(cook,'RUSH'),'line selection cannot change the matchup rating');
assert(cookDefault.reasons.some(reason=>reason.includes('closest to 75% simulated frequency')));
assert(cookDefault.reasons.some(reason=>reason.includes('Book availability and price require verification')));
assert.equal(JSON.stringify({record:cook,lookup:[...cookModel]}),cookOriginal,'choosing a default never edits sourced player inputs or simulation outcomes');
const pricedCook={...cook,odds:-10000,americanOdds:99999,impliedWinProbability:.999,expectedValue:99999};
assert.deepEqual({...api.choose(pricedCook,rushDefinition,cookModel),p:cook},cookDefault,'manual prices and betting-value metadata cannot change the default or its quality');
const alternateProfile=lineLookup(cook,'rushYards',112.9,{40:.99,50:.94,60:.86,70:.75,80:.64,100:.4});
const differentDefault=api.choose(cook,rushDefinition,alternateProfile);
assert.equal(differentDefault.line,70);assert.equal(differentDefault.researchScore,cookDefault.researchScore,'frequency is not reinterpreted as the matchup score');
const tieModel=lineLookup(cook,'rushYards',112.9,{60:.875,70:.625});
assert.equal(api.choose(cook,rushDefinition,tieModel).line,70,'equidistant supported lines prefer the higher threshold');
const catchDefinition=api.defs.find(d=>d.key==='receptions'),catchPlayer=player('catch-player','WR');
const discreteModel=lineLookup(catchPlayer,'receptions',5,{2:.99,3:.89,4:.68,5:.5});
assert.equal(api.choose(catchPlayer,catchDefinition,discreteModel).line,4,'75% is a target, not a cutoff that forces an easy three-catch line');
for(const definition of api.defs){
 const record=player('floor-'+definition.key,definition.positions[0]);
 const tinyRates=Object.fromEntries(definition.steps.filter(line=>line<goal.MIN_ALT[definition.key]).map(line=>[line,.99]));
 assert.equal(api.choose(record,definition,lineLookup(record,definition.key,300,tinyRates)),null,'missing meaningful '+definition.key+' coverage must PASS instead of inventing a tiny fallback');
}
assert.equal(api.choose(cook,rushDefinition,lineLookup(cook,'rushYards',112.9,{40:.5699})),null,'balanced defaults preserve the existing simulation support floor');
assert.equal(api.choose(cook,rushDefinition,lineLookup(cook,'rushYards',50,{60:.75})),null,'balanced defaults preserve the existing modeled-mean limit');
const noMeaningful=api.build([cook],fixture,{markets:[...lineLookup(cook,'rushYards',112.9,{25:.99}).values()]},options);
assert.deepEqual(noMeaningful.candidates,[]);assert.equal(noMeaningful.status,'pass');

for(const update of [{feedGeneratedAt:'2026-11-11T13:59:59Z'},{fixturesGeneratedAt:'2026-11-11T13:59:59Z'},{feedGeneratedAt:'2026-11-13'},{feedGeneratedAt:new Date(now+300001).toISOString()},{fixtures:[]},{fixtures:[fixture,{...fixture}]},{now:NaN}]){
 const r=api.build(full,fixture,simulation(full),{...options,...update});assert.equal(r.ready,false);assert.deepEqual(r.candidates,[]);
}
assert(api.build(full,fixture,simulation(full),{...options,feedGeneratedAt:new Date(now-48*3600000).toISOString()}).ready,'exactly 48-hour feed remains within its explicit limit');
for(const update of [{kickoff_at:new Date(now).toISOString()},{kickoff_at:'2026-11-14'},{kickoff_at:new Date(now+7*86400000+1).toISOString()},{game_id:''},{game_id:true},{game_id:{}},{home:{}},{home:'A',away:'A'}]){
 const f={...fixture,...update};assert.equal(api.build(full,f,simulation(full),{...options,fixtures:[f]}).ready,false);
}
assert.equal(api.build(full,{...fixture,game_id:'different'},simulation(full),options).ready,false,'fixture identity must match its authoritative schedule entry');
assert.equal(api.build(full,{...fixture,kickoff_at:new Date(now+2*86400000).toISOString()},simulation(full),options).ready,false);

// Availability and actual roster role are independent of high descriptive scores.
const reserve={sourceStatus:'ok',unit:'reserve',order:2,position:'QB',source:'https://example.com/depth',observedAt:stamp,season:2026};
const excludedRecords=[player('out','WR','A',{availability:'OUT'}),player('backup','QB','A',{qbRole:'BACKUP'}),player('reserve','QB','A',{depthChart:reserve}),player('unknown','WR','A',{playerAppearancesVerified:false}),player('short','WR','A',{games:2,last5GamesPlayed:2}),player('blank','WR','A',{playerTargets:''}),player('other','WR','C',{opp:'D'}),player('bad-number','WR','A',{playerTargets:true})];
assert.deepEqual(api.build(excludedRecords,fixture,simulation(excludedRecords),options).candidates,[]);
const manual=api.build(full,fixture,simulation(full),{...options,excluded:p=>p.player_id==='wr'});assert(!manual.candidates.some(c=>c.p.player_id==='wr'));
const excludedMarket=api.build(full,fixture,simulation(full),{...options,excluded:new Set(['qb|passYards'])});assert(!excludedMarket.candidates.some(c=>c.p.player_id==='qb'&&c.market==='passYards'));
const duplicateRecord=api.build([...full,full[0]],fixture,simulation(full),options);assert.equal(duplicateRecord.candidates.length,built.candidates.length);
const malformed=simulation([boundary]);for(const r of malformed.markets)r.scenarioRate=1.5;assert.equal(api.build([boundary],fixture,malformed,options).candidates.length,0);

// Passing TDs use the existing point projection and projection-only research path.
const passTdQb=player('pass-td-qb','QB','A',{playerPassTDs:2,recent3PassTDs:2,defPassTDsAllowed:1.5,defPassAttemptsAllowed:40,
 last5GameStats:[2,1,3,2,1].map(passTDs=>({passTDs,passYards:250})),seasonGameStats:[2,1,3,2,1].map(passTDs=>({passTDs,passYards:250}))});
const passTdOnly=api.build([passTdQb],fixture,null,options);
assert.equal(passTdOnly.ready,true);assert.equal(passTdOnly.status,'partial');
const passTdPick=api.select(passTdOnly,'PTD')[0];assert(passTdPick,'passing-TD projection creates a supported research play');
assert.equal(passTdPick.market,'passTDs');assert.equal(passTdPick.category,'PTD');assert.equal(passTdPick.side,'at_least');
assert.equal(passTdPick.line,null);assert.equal(passTdPick.scenarioRate,null);assert.equal(passTdPick.projection,2);
assert.equal(passTdPick.hits,5);assert.equal(passTdPick.sample,5);assert.deepEqual(passTdPick.alternatives,[]);
assert.match(passTdPick.reasons.join(' '),/Passing-TD projection: 2\.00 touchdowns/);
assert.match(passTdPick.risks.join(' '),/Passing-TD outcomes are simulated from the same game draw/);
assert(passTdOnly.parlayCandidates.some(c=>c.market==='passTDs'),'simulated passing TDs enter the shared parlay pool');
assert.equal(passTdOnly.topThree.length,1,'projection-only passing TD remains a visible research play');
assert(passTdOnly.visible.some(c=>c.market==='passTDs'&&c.category==='PTD'));
assert.match(passTdOnly.reason,/passing-TD research plays remain/);

// Anytime TD research survives a failed simulation and never borrows passing TDs.
const tdPlayer=player('td','RB','A',{tdallowed:1.2,rzallowed:3.5,playerRz:2.5,rzshare:35,goalLine5:.8,snapShare:.85,playerAnytimeTDs:1,recent3AnytimeTDs:1,
 last5GameStats:[{rushTDs:1,recTDs:0,passTDs:9},{rushTDs:0,recTDs:1,passTDs:9},{rushTDs:0,recTDs:0,passTDs:9}]});
const tdOnly=api.build([tdPlayer],fixture,null,options);assert.equal(tdOnly.ready,true);assert.equal(tdOnly.status,'partial');assert.equal(tdOnly.candidates.length,1);
const tdPick=tdOnly.bestSingle;assert.equal(tdPick.market,'anytime_td');assert.equal(tdPick.category,'TD');assert.equal(tdPick.side,'winner');assert.equal(tdPick.line,null);assert.equal(tdPick.scenarioRate,null);assert.equal(tdPick.hits,2);assert.equal(tdPick.sample,3);assert.deepEqual(tdPick.alternatives,[]);
assert.equal(api.select(tdOnly,'TD').length,1);assert.match(tdOnly.reason,/independently supported/);
const unknownTD=api.build([{...tdPlayer,last5GameStats:[{passTDs:9},{rushTDs:null,recTDs:0}]}],fixture,null,options).bestSingle;
assert.equal(unknownTD.hits,null);assert.equal(unknownTD.sample,0);assert.match(unknownTD.reasons.join(' '),/no historical hit rate is inferred/);
const zeroTD=api.build([{...tdPlayer,last5GameStats:[{rushTDs:0,recTDs:0,passTDs:9},{rushTDs:0,recTDs:0,passTDs:9}]}],fixture,null,options).bestSingle;
assert.equal(zeroTD.hits,0);assert.equal(zeroTD.sample,2,'known zero TDs remain observed zero outcomes');

const noisy=full.map(p=>({...p,americanOdds:999,odds:-999,impliedWinProbability:.999,expectedValue:999}));
const summarize=r=>r.candidates.map(c=>({key:c.key,line:c.line,researchScore:c.researchScore,score:c.score,hits:c.hits,scenarioRate:c.scenarioRate}));
assert.deepEqual(summarize(api.build(noisy,fixture,simulation(noisy),options)),summarize(built),'prices and betting-value metadata never change matchup scores or default lines');
const original=JSON.stringify(full);api.build(full,fixture,simulation(full),options);assert.equal(JSON.stringify(full),original,'building never mutates sourced records');

// Category tabs rank the full upcoming board without requiring a game choice.
const secondFixture={game_id:'2026_10_C_D',home:'C',away:'D',kickoff_at:new Date(now+2*86400000).toISOString()};
const weakGame=full.map(p=>({...p,playerPassYards:220,playerPassAttempts:30,recent3PassYards:220,recent3PassAttempts:30,defPassYardsAllowed:225,defPassAttemptsAllowed:30,
 playerRushYards:60,playerCarries:12,recent3RushYards:60,recent3Carries:12,defRushYardsAllowed:75,defRushAttemptsAllowed:14,
 playerRecYards:65,playerTargets:6,recent3RecYards:65,recent3Targets:6,defRecYardsAllowed:90,defTargetsAllowed:9,playerReceptions:5,recent3Receptions:5,defReceptionsAllowed:6}));
const secondGame=full.map(p=>({...p,player:'Second-game '+p.player,player_id:'second-'+p.player_id,team:p.team==='A'?'C':'D',opp:p.team==='A'?'D':'C'}));
const schedule=[fixture,secondFixture],allRecords=[...weakGame,...secondGame];
const simulations=new Map([[fixture.game_id,simulation(weakGame)],[secondFixture.game_id,simulation(secondGame)]]);
const boardResult=api.slate(allRecords,schedule,simulations,options);
assert.equal(boardResult.ready,true);assert.equal(boardResult.status,'ok');assert.equal(boardResult.fixture,null);
assert.equal(boardResult.games.length,2);assert.equal(boardResult.perGame.length,2);assert.equal(boardResult.topThree.length,3);
assert(boardResult.bestSingle.researchScore>boardResult.perGame[0].bestSingle.researchScore,'a stronger later matchup wins the full-board ranking');
assert(boardResult.topThree.every(c=>c.fixture.game_id===secondFixture.game_id),'global leaders may all come from the strongest matchup; no game quota is imposed');
for(const category of ['ALL','PASS','RUSH','REC','CATCH']){
 const choices=api.select(boardResult,category);assert(choices.length,'slate '+category+' has ranked plays');
 assert(choices.every(c=>category==='ALL'||c.category===category));
 assert(choices.every((c,i)=>i===0||choices[i-1].researchScore>=c.researchScore));
 assert.equal(new Set(choices.map(c=>c.p.team+'|'+c.p.player_id)).size,choices.length);
 assert(choices.every(c=>[c.fixture.home,c.fixture.away].includes(c.p.team)&&[c.fixture.home,c.fixture.away].includes(c.p.opp)),'every all-board card retains its own matchup');
}
const capturedDefaults=new Set(boardResult.perGame.flatMap(g=>g.visible.map(c=>c.key)));
assert(boardResult.visible.every(c=>capturedDefaults.has(c.key)),'all global leaders are already captured by the per-game category unions');
assert.equal(boardResult.candidates.length,boardResult.perGame.reduce((sum,g)=>sum+g.candidates.length,0));
assert(boardResult.candidates.every(c=>c.key.startsWith(c.fixture.game_id+'|')),'adding a matchup does not change frozen selection identities');
assert.notEqual(boardResult.candidates[0],boardResult.perGame.find(g=>g.fixture.game_id===boardResult.candidates[0].fixture.game_id).candidates.find(c=>c.key===boardResult.candidates[0].key),'slate cards clone their per-game candidates');

// Ties and repeat player identities across fixtures cannot make an uncaptured
// fourth local player become a global Top3 selection.
const repeatFixture={game_id:'2026_10_A_C',home:'A',away:'C',kickoff_at:new Date(now+3*86400000).toISOString()};
const repeatGame=full.map(p=>({...p,team:p.team==='A'?'A':'C',opp:p.team==='A'?'C':'A'}));
const repeated=api.slate([...allRecords,...repeatGame],[...schedule,repeatFixture],new Map([...simulations,[repeatFixture.game_id,simulation(repeatGame)]]),options);
const repeatedCaptured=new Set(repeated.perGame.flatMap(g=>g.visible.map(c=>c.key)));
assert(repeated.visible.every(c=>repeatedCaptured.has(c.key)));
for(const category of api.categories){const choices=api.select(repeated,category);assert.equal(new Set(choices.map(c=>c.p.team+'|'+c.p.player_id)).size,choices.length)}

const pendingBoard=api.slate([...allRecords,{...tdPlayer,team:'C',opp:'D'}],schedule,new Map([[fixture.game_id,simulations.get(fixture.game_id)]]),options);
assert.equal(pendingBoard.ready,true);assert.equal(pendingBoard.status,'partial');assert.equal(pendingBoard.games.length,2);
const pendingTD=api.select(pendingBoard,'TD')[0];assert(pendingTD);assert.equal(pendingTD.fixture.game_id,secondFixture.game_id);assert.equal(pendingTD.scenarioRate,null);assert.equal(pendingTD.hits,2);assert.equal(pendingTD.sample,3);
const initialBoard=api.slate(allRecords,schedule,new Map(),options);assert.equal(initialBoard.ready,true);assert.equal(initialBoard.status,'partial');assert.equal(initialBoard.games.length,2);assert.deepEqual(initialBoard.candidates,[]);

// A malformed, completed, distant or duplicate schedule entry cannot become a
// worker target or borrow a different matchup's simulation through a reused ID.
const past={game_id:'past',home:'E',away:'F',kickoff_at:new Date(now).toISOString()},far={game_id:'far',home:'G',away:'H',kickoff_at:new Date(now+8*86400000).toISOString()};
const checkedBoard=api.slate(allRecords,[fixture,secondFixture,past,far,null],simulations,options);assert.equal(checkedBoard.games.length,2);assert.equal(checkedBoard.coverage.filter(c=>!c.ready).length,3);
const repeatedID={...secondFixture,game_id:fixture.game_id};
assert.equal(api.slate(allRecords,[fixture,repeatedID],simulations,options).ready,false,'a repeated fixture ID cannot reuse another game simulation');
const duplicatedPair=api.slate(allRecords,[fixture,{...fixture,game_id:'duplicate-pair'},secondFixture],simulations,options);assert.equal(duplicatedPair.games.length,1);assert.equal(duplicatedPair.games[0].game_id,secondFixture.game_id);
for(const changes of [{feedGeneratedAt:'2020-01-01T00:00:00Z'},{fixturesGeneratedAt:'2026-11-13'},{now:NaN}]){
 const invalidBoard=api.slate(allRecords,schedule,simulations,{...options,...changes});assert.equal(invalidBoard.ready,false);assert.deepEqual(invalidBoard.candidates,[]);assert.deepEqual(invalidBoard.games,[]);
}
assert.equal(api.slate(allRecords,[],simulations,options).ready,false);
assert.equal(api.slate(allRecords,{games:schedule},simulations,options).games.length,2);
const immutable=JSON.stringify({records:allRecords,schedule,simulations:[...simulations]});
api.slate(allRecords,schedule,simulations,options);assert.equal(JSON.stringify({records:allRecords,schedule,simulations:[...simulations]}),immutable,'slate aggregation never mutates feeds, fixtures or simulations');
// Only the Anytime TD category expands. It retains the same eligibility,
// ranking and uniqueness rules, including when fewer than ten qualify.
const tenTDPlayers=Array.from({length:12},(_,i)=>({...tdPlayer,player_id:'ten-td-'+i,player:'Ten TD '+i}));
const tenTDInput=[...tenTDPlayers,{...tenTDPlayers[0]},
 {...tdPlayer,player_id:'ten-out',availability:'OUT'},
 {...tdPlayer,player_id:'ten-unverified',playerAppearancesVerified:false},
 {...tdPlayer,player_id:'ten-low',tdallowed:0,rzallowed:0,playerRz:0,rzshare:0,goalLine5:0,snapShare:0,playerAnytimeTDs:0,recent3AnytimeTDs:0}];
const tenTDModel=api.build(tenTDInput,fixture,null,options),tenTD=api.select(tenTDModel,'TD');
assert.equal(api.selectionLimit('TD'),10);assert.equal(tenTD.length,10);assert.equal(api.select(tenTDModel,'TD',100).length,10);assert.equal(api.select(tenTDModel,'TD',4).length,4);assert.equal(api.select(tenTDModel,'TD',0).length,0);
assert.equal(new Set(tenTD.map(c=>c.p.player_id)).size,10);assert(tenTD.every((c,i)=>c.researchScore>=60&&(!i||c.researchScore<=tenTD[i-1].researchScore)));
assert(tenTD.every(c=>/^ten-td-/.test(c.p.player_id)));
assert.equal(tenTDModel.topThree.length,3);assert.equal(api.select(tenTDModel,'ALL',100).length,3);
assert(tenTD.every(c=>tenTDModel.visible.some(saved=>saved.key===c.key)),'all ten reachable TD defaults enter capture');
assert.equal(api.select(api.build(tenTDPlayers.slice(0,4),fixture,null,options),'TD').length,4,'missing qualifiers are not replaced with filler');
for(const category of ['ALL','PASS','RUSH','REC','CATCH']){
 assert.equal(api.selectionLimit(category),3);
 const many={candidates:Array.from({length:12},(_,i)=>({...built.candidates[0],category:category==='ALL'?'RUSH':category,key:'cap-'+category+'-'+i,p:{...built.candidates[0].p,player_id:'cap-'+i}}))};
 assert.equal(api.select(many,category).length,3);assert.equal(api.select(many,category,100).length,3);
}
console.log('NFL game-first top plays: score boundaries, supported lines, unique ranks, reachable capture union, fresh/future fixtures, availability, TD fallback and price independence passed');
console.log('NFL full-board top plays: cross-game category rankings, own-matchup metadata, partial simulation safeguards and frozen capture coverage passed');

const underFixture={...fixture,model_version:'score-baseline-trust-v3',projected_home_points:31,projected_away_points:17};
const underPlayer=player('verified-under','WR','A',{recent3RecYards:42,recent3Targets:6,defenseOpponentRatio:{REC:.82},defenseLeagueRanks:{REC:{rank:3,total:32,tied:1,games:5,lookback:17,scope:'full_season',value:130}}});
const underSimulation={markets:simulation([underPlayer]).markets,settlements:[{id:underPlayer.player_id,market:'recYards',count:1000,bins:[[20,600],[85,400]]}]};
const underBoard=api.build([underPlayer],underFixture,underSimulation,{...options,fixtures:[underFixture]});
assert(underBoard.ready);
const underPick=underBoard.candidates.find(c=>c.side==='under');
assert(underPick,underBoard.underResearchError||'Supported under should reach the board');
assert(underPick.researchScore>=60);assert.equal(underPick.rating.side,'under');assert.equal(underPick.scenarioRate,.6);
assert(underBoard.parlayCandidates.some(c=>c.key===underPick.key));
assert(api.select({candidates:[underPick]},'REC').some(c=>c.side==='under'));
assert(!api.build([underPlayer],underFixture,underSimulation,{...options,fixtures:[underFixture],includeUnderResearch:false}).candidates.some(c=>c.side==='under'));

// Exact-main-line discovery must never depend on any preset alternate rung.
{
 const noLadder={markets:[],settlements:[{id:boundary.player_id,market:'rushYards',count:100,bins:[[20,30],[48,70]]}]};
 const legacy=api.build([boundary],fixture,noLadder,options);assert.equal(legacy.candidates.length,0);
 const result=api.build([boundary],fixture,noLadder,{...options,mainOnly:true});
 const research=result.candidates.find(c=>c.market==='rushYards');assert(research,'matchup-qualified candidate reaches exact-price review even without ladder');
 assert.equal(research.researchScore,60);assert.equal(research.line,null);assert.equal(research.scenarioRate,null);assert.equal(research.mainResearch,true);assert.deepEqual(research.alternatives,[]);
 const parlay=require('./nfl_parlay');assert.equal(parlay.eligibleMainResearch({...research,fixture},now),false,'70/100 parlay minimum unchanged');
 const higher=api.build([full[0]],fixture,noLadder,{...options,mainOnly:true}).candidates.find(c=>c.market==='rushYards');assert(higher);const p={...higher,fixture};assert.equal(parlay.eligibleMainResearch(p,now),true);assert.equal(parlay.eligible(p,now),false,'unpriced candidate never passes final parlay eligibility');assert.equal(parlay.eligible({...p,line:40,scenarioRate:.7},now),true);
 assert(!api.build([below],fixture,noLadder,{...options,mainOnly:true}).candidates.length,'60/100 floor unchanged');
 const directUnder=api.build([underPlayer],underFixture,{markets:[],settlements:[]},{...options,fixtures:[underFixture],mainOnly:true}).candidates.find(c=>c.side==='under');
 assert(directUnder,'directional matchup research remains visible when the exact forecast is unavailable');assert.equal(directUnder.line,null);assert.equal(directUnder.scenarioRate,null);
 console.log('NFL exact-main discovery without alternate rungs, unchanged score/role gates and fail-closed final parlay eligibility PASS');
}
{
 const recentTrade={...full[0],games:2,currentTeamGamesPlayed:2,currentTeamLast5GamesPlayed:2,seasonGamesPlayed:10,last5GamesPlayed:5};
 const result=api.build([recentTrade],fixture,simulation([recentTrade]),{...options,mainOnly:true});
 assert(!result.candidates.some(c=>c.market==='rushYards'),'Full season history must not satisfy current-team appearance gate');
}
console.log('NFL main-line trade history cannot bypass role gate PASS');
