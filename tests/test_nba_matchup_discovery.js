'use strict';const assert=require('node:assert/strict'),engine=require('../nba_matchup_discovery'),p=require('../nba_possession_engine');
const now=Date.parse('2026-11-04T18:00Z'),positions=['PG','SG','SF','PF','C'],teams=['A','B','C','D','E','F'],rosters={generated_at:new Date(now).toISOString(),teams:{},players:{}},injuries={generated_at:new Date(now).toISOString(),status:'ok',injuries:[]};
for(const t of teams){rosters.teams[t]=[...positions.map(pos=>t+pos),t+'Cbench'];for(const pos of positions)rosters.players[t+pos]={team:t,name:t+' '+pos,position:pos};rosters.players[t+'Cbench']={team:t,name:t+' C bench',position:'C'};}
const player=(t,pos,i)=>({id:t+pos,name:t+' '+pos,team:t,position:pos,starter:true,stats:{MIN:'40',PTS:'20',FG:'10-20','3PT':'0-0',FT:'0-0',OREB:'2',DREB:String((t==='A'&&pos==='C'?18+i%3:8)-2),REB:String(t==='A'&&pos==='C'?18+i%3:8),AST:String(t==='A'&&pos==='PG'?9:3),TO:'2'}});
const teamPlayers=(team,i)=>[...positions.map(pos=>player(team,pos,i)),{...player(team,'C',i),id:team+'Cbench',name:team+' C bench',starter:false,stats:{...player(team,'C',i).stats,REB:'8',OREB:'2',DREB:'6'}}];
const games=[];for(let i=0;i<12;i++)for(let j=0;j<3;j++)games.push({id:'h'+i+'-'+j,date:new Date(now-(13-i)*86400000).toISOString(),status:'STATUS_FINAL',season_type:2,home:teams[j*2],away:teams[j*2+1],players:[...teamPlayers(teams[j*2],i),...teamPlayers(teams[j*2+1],i)]});
const feed={generated_at:new Date(now).toISOString(),games},game={id:'next',home:'A',away:'B',date:new Date(now+6*3600000).toISOString(),status:'STATUS_SCHEDULED'};
// Explicit synthetic projected lineups exercise the starter-only policy.
const lineupContext={generated_at:new Date(now).toISOString(),sources:{lineups:{retrieved_at:new Date(now).toISOString()}},games:{[game.id]:{tipoff:game.date,observed_at:new Date(now).toISOString(),teams:Object.fromEntries([game.home,game.away].map(team=>[team,{status:'PROJECTED',starters:positions.map(pos=>({name:rosters.players[team+pos].name}))}]))}}};
const analyze=(g,f,r,i,n)=>engine.analyze(g,f,r,i,n,{context:lineupContext});
const original=p.draws;p.draws=()=>{throw Error('No simulation may run in matchup discovery')};const r=analyze(game,feed,rosters,injuries,now);p.draws=original;
const center=r.weaknesses.find(x=>x.attacking==='A'&&x.position==='C'&&x.market==='rebounds');assert(center);assert(center.allowed>center.leagueAverage);assert.equal(center.games,12,'Full-season defense sample must include all completed games');assert.equal(center.defenseRank.games,12);assert.equal(center.defenseRank.total,6);assert(engine.rate([4,5,6,7,8],5,5).games===5);assert(engine.thresholds([4,5,6,7,8],'rebounds').includes(5));assert(r.topThree.every(x=>engine.markets.includes(x.market)));
for(const side of ['over','under']){
 assert.equal(engine.minimumScore('points',side),80);
 for(const researchScore of [0,74,79.99,100.01,Infinity,NaN,undefined,null,'85'])assert.equal(engine.qualifies({side,market:'points',researchScore}),false,side+' score '+researchScore+' must fail closed');
 for(const researchScore of [80,80.01,84.99,85,99,100])assert.equal(engine.qualifies({side,market:'points',researchScore}),side==='over',side+' score '+researchScore+' must obey the direction policy');
}
assert.deepEqual(engine.markets,['points','rebounds','assists','threes','pr','pa','ra','pra','steals','blocks','stocks']);
assert.equal(engine.recorded(player('A','C',0)).points,20);
assert.equal(engine.baseline([30,30,30,30,30,30,30,30,30,30],'pr'),30);
assert(engine.thresholds([30,31,32],'pra').includes(30.5)===false);
assert(r.weaknesses.some(x=>x.market==='pr')&&r.weaknesses.some(x=>x.market==='pra'),'combo opponent allowances must be computed');
assert(r.candidates.length>0,'The fixture must retain supported 80+ NBA recommendations');
const lateClock=Date.parse(game.date)-60000;
const late=analyze(game,feed,rosters,injuries,lateClock);
assert(late.candidates.length>0,'A supported matchup remains eligible one minute before tipoff under ordinary source ages');
assert(late.candidates.every(engine.qualifies),'The threshold and market policy still apply before tipoff');
assert.equal(analyze(game,feed,rosters,{...injuries,generated_at:new Date(lateClock-12*3600000-1).toISOString()},lateClock).candidates.length,0,'Expired injury reports remain blocked');
assert.equal(analyze(game,feed,rosters,injuries,Date.parse(game.date)).candidates.length,0,'Pregame picks close at tipoff');assert(r.candidates.every(x=>x.researchScore>=engine.minimumScore(x.market)));assert.equal(engine.rate([4,5,5,6,7],5,5).hits,4,'5+ means at least five');assert.equal(engine.rate([4,5,5],5,10).games,3,'Never invent ten observations');
assert.equal(engine.position('F'),null);assert.equal(engine.position('Power Forward'),'PF');assert.equal(engine.position('C-F'),null);
const unknown=structuredClone(rosters),unknownFeed=structuredClone(feed);delete unknown.players.AC;for(const h of unknownFeed.games)for(const x of h.players)if(x.id==='AC')x.position='F';assert(!analyze(game,unknownFeed,unknown,injuries,now).candidates.some(x=>x.playerId==='AC'),'Do not invent a center assignment for broad forward data');
const out={...injuries,injuries:[{player_id:'AC',player:'A C',status:'OUT'}]};assert(!analyze(game,feed,rosters,out,now).candidates.some(x=>x.playerId==='AC'));
assert.equal(analyze(game,feed,rosters,{...injuries,generated_at:'2000-01-01'},now).candidates.length,0);assert.equal(analyze({...game,date:new Date(now-1).toISOString()},feed,rosters,injuries,now).candidates.length,0);
const future=structuredClone(games[0]);future.id='future';future.date=new Date(now+86400000).toISOString();future.players[4].stats.REB='999';assert.deepEqual(analyze(game,{...feed,games:[...games,future]},rosters,injuries,now),r,'Later games cannot change current matchup research');
console.log('NBA position matchups: sourced positions, opponent/peer comparisons, baselines, exact hit rates, no simulation, injuries and cutoff PASS');
// Low-production players facing strong position defenses have separate UNDER evidence.
const suppressed=structuredClone(feed);for(const g of suppressed.games)for(const x of g.players)if(x.id==='AC'){x.stats.REB='3';x.stats.DREB='1'}
const underAnalysis=analyze(game,suppressed,rosters,injuries,now),under=underAnalysis.candidates.find(x=>x.playerId==='AC'&&x.market==='rebounds'&&x.side==='under');
assert(underAnalysis.weaknesses.some(x=>x.attacking==='A'&&x.position==='C'&&x.market==='rebounds'&&x.side==='under'));assert.equal(under,undefined,'Under evidence must stay out of recommendations');
assert.equal(engine.rate([4,5,6],5,3,'under').hits,1,'Under excludes an integer push');
assert(underAnalysis.candidates.every(engine.qualifies));
assert(!engine.qualifies({side:'under',market:'points',researchScore:79.99}));assert(!engine.qualifies({side:'under',market:'points',researchScore:80}));assert(!engine.qualifies({side:'over',market:'threes',researchScore:80}));
assert.deepEqual(analyze(game,{...suppressed,odds:999,impliedProbability:.01},rosters,injuries,now).candidates,underAnalysis.candidates);
assert.equal(analyze(game,suppressed,rosters,{...injuries,generated_at:'2000-01-01'},now).candidates.length,0);

// 3PM comes from observed makes, never an absent field or the attempt count.
for(const [stats,value] of [[{'3PT':'0-4'},0],[{'3PT':'5-8'},5],[{'3PM':'3'},3],[{'3PTM':2},2],[{},null],[{'3PT':''},null],[{'3PT':'6-5'},null],[{'3PT':'2-5','3PM':3},null],[{'3PM':null},null]])assert.equal(engine.madeThrees(stats),value);
const withoutThree=player('A','C',0);delete withoutThree.stats['3PT'];assert.equal(engine.recorded(withoutThree).threes,null);assert.equal(engine.recorded(withoutThree).points,20);
const shooting=structuredClone(feed);for(const g of shooting.games)for(const x of g.players){const made=x.id==='ASG'?5:1;x.stats['3PT']=made+'-'+(x.id==='ASG'?12:4);x.stats.PTS=String(20+made)}
const shootingAnalysis=analyze(game,shooting,rosters,injuries,now),shooter=shootingAnalysis.candidates.find(x=>x.playerId==='ASG'&&x.market==='threes');
assert.equal(shooter,undefined,'Three-point evidence must stay out of recommendations');
assert(shootingAnalysis.weaknesses.some(x=>x.market==='threes'),'Observed shooting defense remains available as model evidence');
const sourceRecords=p.records;p.records=(f,cutoff)=>sourceRecords(f,cutoff).map(g=>({...g,players:g.players.map(x=>{const stats={...x.stats};delete stats['3PT'];return {...x,stats}})}));
try{const missing=analyze(game,shooting,rosters,injuries,now);assert(!missing.candidates.some(x=>x.market==='threes'));assert(missing.weaknesses.some(x=>x.market==='rebounds'),'Missing 3PM must not erase other observed matchup research');assert(!missing.weaknesses.some(x=>x.market==='threes'));}finally{p.records=sourceRecords}
console.log('NBA prop exclusions and known versus missing 3PM samples PASS');

// Player-driven discovery must not require a weak opponent.
const strong={opportunity:1,form:1,stability:1,coverage:1};
assert(engine.dualScore({...strong,defense:0}).score>=80);
assert(engine.dualScore({...strong,defense:-1}).score<engine.dualScore({...strong,defense:0}).score);
assert(engine.dualScore({defense:0,opportunity:.2,form:.2,stability:.2,coverage:.5}).score<80);
assert(engine.dualScore({...strong,defense:1.5}).score===100);

// NFL-style candidate: balanced evidence, bounded adjustments, no missing-data fabrication.
const balanced={production:1.25,opportunity:1.25,allowance:1.25,exposure:1.25,trend:1,minutes:28};
assert.equal(engine.nflStyleScore(balanced).score,100);
assert.equal(engine.nflStyleScore({...balanced,production:0,opportunity:0}).score,50);
assert.equal(engine.nflStyleScore({...balanced,allowance:0,exposure:0}).score,50);
assert.equal(engine.nflStyleScore({...balanced,allowance:NaN}),null);
assert(engine.nflStyleScore({...balanced,allowance:1,exposure:1}).score>=80);
assert(engine.nflStyleScore({...balanced,trend:.5,minutes:20}).score<100);
assert(r.candidates.every(x=>x.matchupRating.method==='matchup_first_over_v3'));
assert(r.candidates.every(x=>x.weakness.side==='over'&&x.weakness.allowed>x.weakness.leagueAverage&&x.weakness.defenseRank.rank+(x.weakness.defenseRank.tied-1)/2>(x.weakness.defenseRank.total+1)/2));
assert(engine.nflStyleScore({...balanced,allowance:1.0475774488787777,exposure:1,production:1.703955808044617,opportunity:1.6400928475300336,minutes:32.2}).score>=80,'Legacy score remains available for historical comparison only');

// Projection-weighted production must respond to a role change without rewriting history.
const productionRows=Array.from({length:10},(_,i)=>({minutes:i<5?30:20,points:i<5?18:8}));
const expectedRate=.7*((5*18+5*8)/(5*30+5*20))+.3*(18/30);
assert(Math.abs(engine.productionProjection(productionRows,'points',30)-30*expectedRate)<1e-10);
assert(Math.abs(engine.productionProjection(productionRows,'points',20)-20*expectedRate)<1e-10);
assert.equal(engine.productionProjection(productionRows.slice(0,4),'points',30),null);
assert.equal(engine.productionProjection(productionRows,'points',NaN),null);
assert.equal(engine.productionProjection(productionRows.slice(0,5),'points',30),18);
for(const c of r.candidates){
 assert(Number.isFinite(c.projectedProduction)&&c.peerProduction>0);
 assert.equal(c.playerAverage,c.history.reduce((a,b)=>a+b,0)/c.history.length);
 assert(Math.abs(c.matchupRating.factors.find(f=>f.label==='Player exploitation ability').points-30*Math.min(1,c.projectedProduction/c.peerProduction/1.25))<1e-9);
}

// Production OVER gate: a strong player and a favorable price cannot turn
// an unfavorable defense into an elite matchup. Values from the user card
// test only the disclosed defensive evidence, not fabricated adjusted inputs.
const weakOver={production:1.45,opportunity:1.35,allowance:1.14,advantage:1.8,minutes:34.5,scenarioSpread:2,paceEstimate:100,restDays:1,rank:{rank:27,total:30,tied:1,games:10},rawAllowance:11.8/10.4};
assert(engine.overMatchupScore(weakOver).score>=80,'A supported weak defense and exploiter still qualify');
assert.equal(engine.overMatchupScore({...weakOver,rank:{rank:5,total:30,tied:1,games:10},rawAllowance:9/10.4}),null,'McDaniels card: #5 and below-average raw allowance cannot produce an OVER rating');
assert.equal(engine.overMatchupScore({...weakOver,rank:{rank:5,total:30,tied:1,games:10}}),null,'Strong defense rejects OVER even with optimistic adjusted evidence');
assert.equal(engine.overMatchupScore({...weakOver,rawAllowance:1}),null);
assert.equal(engine.overMatchupScore({...weakOver,allowance:1}),null);
assert.equal(engine.overMatchupScore({...weakOver,advantage:.49}),null);
assert.equal(engine.overMatchupScore({...weakOver,production:.79}),null);
assert.equal(engine.overMatchupScore({...weakOver,opportunity:.79}),null);
assert.equal(engine.overMatchupScore({...weakOver,rank:null}),null);
assert.equal(engine.overMatchupScore({...weakOver,rank:{rank:1,total:30,tied:30,games:10}}),null);
assert.equal(engine.overMatchupScore({...weakOver,priceEv:999,hitRate:1}).score,engine.overMatchupScore(weakOver).score,'Odds and historical clears cannot alter rating');
assert.equal(engine.overMatchupScore(weakOver).factors.reduce((sum,f)=>sum+f.max,0),100);
console.log('NBA matchup-first OVER regression: defensive consistency, opportunity, score and price independence PASS');

// An earlier regular-season game outside the previous 10-game cap must count.
{
 const earlier=structuredClone(games[0]);earlier.id='earlier-season';earlier.date='2026-10-10T12:00:00Z';
 const present=p.records({...feed,games:[...games,earlier]},now);
 const seasonEvidence=engine.defensiveEvidence(present,rosters.players);
 assert.equal(seasonEvidence.defense.get('A').length,13);
 assert.equal(engine.defenseRank(seasonEvidence.defense,'A','C','rebounds').games,13);
 const seasonResearch=analyze(game,{...feed,games:[...games,earlier]},rosters,injuries,now);
 const seasonWeakness=seasonResearch.weaknesses.find(x=>x.team==='B'&&x.position==='C'&&x.market==='rebounds');
 assert.equal(seasonWeakness.games,13);assert.equal(seasonWeakness.sampleBasis,'season_to_date');
}
