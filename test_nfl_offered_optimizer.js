'use strict';
const assert=require('node:assert/strict'),api=require('./nfl_parlay_optimizer');
const now=Date.parse('2026-11-19T16:00:00Z');
function candidate(id,score=80,g='AB'){
 const history=Array.from({length:5},()=>({recYards:80,receptions:5,targets:7}));
 return {key:g+'|'+id+'|recYards',market:'recYards',side:'at_least',line:50,scenarioRate:.6,researchScore:score,score:100,d:{key:'recYards',label:'receiving yards'},
  fixture:{game_id:g,home:g[0],away:g[1],kickoff_at:new Date(now+6*3600000).toISOString()},p:{player_id:id,player:id,team:g[0],opp:g[1],pos:'WR',availability:'ROSTER_ACTIVE',injuryReportStatus:'ACTIVE',playerAppearancesVerified:true,last5GamesPlayed:5,last5GameStats:history,seasonGameStats:history}};
}
const offer=(c,line=49.5,odds='-110')=>({id:c.key+'|'+line,candidateKey:c.key,line,odds});
function simulation(rows,g='AB'){const batch='batch-'+g;return {count:1000,seed:1,modelVersion:'fixture',outcomeSetId:batch,playerOutcomes:rows.map(([c,values])=>({id:c.p.player_id,market:c.market,values,outcomeSetId:batch}))}}
const values=(wins,start=0)=>Array.from({length:1000},(_,i)=>i>=start&&i<start+wins?80:20);
const a=candidate('A',81),b=candidate('B',89),c=candidate('C',84),d=candidate('D',75);
const pool=[a,b,c,d],offers=pool.map(p=>offer(p)),sims=new Map([['AB',simulation([[a,values(510)],[b,values(600)],[c,values(600)],[d,values(600)]])]]);
const before=JSON.stringify([pool,offers,[...sims]]);
const result=api.optimize(pool,offers,sims,{count:3,mode:'same',gameId:'AB',now});
assert(result.available,result.reason);assert.equal(result.legs.length,3);assert(!result.legs.some(p=>p.p.player_id==='A'),'a higher matchup score cannot displace substantially better exact-line support');assert(result.legs.some(p=>p.p.player_id==='D'));
assert.equal(result.jointFrequency,.6);assert(result.legs.every(p=>p.bookLine===49.5&&p.offered&&p.selectionReason.includes('Counted jointly')));assert.equal(result.play,false);assert.equal(result.calibrated,false);
assert.equal(JSON.stringify([pool,offers,[...sims]]),before,'selection must not mutate frozen inputs');
assert.deepEqual(api.optimize(pool,[...offers].reverse(),sims,{count:3,mode:'same',gameId:'AB',now}).legs.map(x=>x.key),result.legs.map(x=>x.key),'input quote ordering cannot change deterministic selection');
const paired=new Map([['AB',simulation([[b,values(600)],[c,values(600,200)]])]]);
const joint=api.optimize([b,c],[offer(b),offer(c)],paired,{count:2,mode:'same',gameId:'AB',now});assert(joint.available);assert.equal(joint.jointFrequency,.4);assert.notEqual(joint.jointFrequency,.6*.6,'same-game frequencies must use aligned outcomes');
const compare=new Map([['AB',simulation([[a,values(600)],[b,values(600)],[c,values(570,430)]])]]);
const byJoint=api.optimize([a,b,c],[offer(a),offer(b),offer(c)],compare,{count:2,mode:'same',gameId:'AB',now});
assert.equal(byJoint.jointFrequency,.6);
assert.deepEqual(new Set(byJoint.legs.map(x=>x.key)),new Set([a.key,b.key]));
assert.equal(result.shorter.count,2);
for(const wins of [499,751,970]){const outside=new Map([['AB',simulation([[b,values(wins)],[c,values(600)]])]]);assert.equal(api.optimize([b,c],[offer(b),offer(c)],outside,{count:2,mode:'same',gameId:'AB',now}).available,false,'reject out-of-band exact simulation frequency '+wins);}
const newCeiling=new Map([['AB',simulation([[b,values(750)],[c,values(750)]])]]);const atCeiling=api.optimize([b,c],[offer(b),offer(c)],newCeiling,{count:2,mode:'same',gameId:'AB',now});assert(atCeiling.available);assert(atCeiling.legs.every(x=>x.scenarioRate===.75));
const negative=new Map([['AB',simulation([[b,values(500)],[c,values(500,500)]])]]);assert.equal(api.optimize([b,c],[offer(b),offer(c)],negative,{count:2,mode:'same',gameId:'AB',now}).available,false);
const alt=api.optimize([b,c],[offer(b,79.5),offer(b,49.5),offer(c)],paired,{count:2,mode:'same',gameId:'AB',now});assert(alt.available);assert.equal(new Set(alt.legs.map(p=>p.p.player_id)).size,2);
const catches={...b,key:'AB|B|receptions',market:'receptions',line:3,d:{key:'receptions',label:'receptions'}};
const samePlayer=api.optimize([b,catches],[offer(b),offer(catches,2.5)],
 new Map([['AB',simulation([[b,values(600)],[catches,values(600,200).map(v=>v===80?4:1)]])]]),
 {count:2,mode:'same',gameId:'AB',now});
assert.equal(samePlayer.available,false,'one prop per player is enforced across all tickets');
assert.equal(samePlayer.legs.length,0);
const acrossC=candidate('E',80,'CD'),across=new Map([...paired,['CD',simulation([[acrossC,values(600)]],'CD')]]);
const cross=api.optimize([b,acrossC],[offer(b),offer(acrossC)],across,{count:2,mode:'across',now});assert(cross.available);assert(Math.abs(cross.jointFrequency-.6*.6)<1e-12);assert(cross.independentGames);
assert.equal(api.optimize([b,c],[offer(b),offer(c)],paired,{count:2,mode:'across',now}).available,false,'distinct-games mode cannot fill from a single game');
for(const change of [p=>p.p.availability='OUT',p=>p.p.injuryReportStatus='QUESTIONABLE',p=>p.researchScore=59,p=>p.fixture.kickoff_at=new Date(now).toISOString()]){
 const changed=structuredClone(b);change(changed);assert.equal(api.optimize([changed,c],[offer(changed),offer(c)],paired,{count:2,mode:'same',gameId:'AB',now}).available,false);
}
for(const change of [s=>s.playerOutcomes[0].outcomeSetId='other',s=>s.playerOutcomes[0].values.pop(),s=>delete s.playerOutcomes[0].values[0],s=>s.count=999,s=>s.playerOutcomes.push({...s.playerOutcomes[0]})]){
 const malformed=structuredClone(paired.get('AB'));change(malformed);assert.equal(api.optimize([b,c],[offer(b),offer(c)],new Map([['AB',malformed]]),{count:2,mode:'same',gameId:'AB',now}).available,false);
}
for(const invalid of [offer(b,-1),offer(b,50.1),offer(b,49.5,'-90'),offer(b,0.5)])assert.equal(api.optimize([b,c],[invalid,offer(c)],paired,{count:2,mode:'same',gameId:'AB',now}).available,false);
const pushes=new Map([['AB',simulation([[b,Array(1000).fill(50)],[c,values(600)]])]]);assert.equal(api.optimize([b,c],[offer(b,50),offer(c)],pushes,{count:2,mode:'same',gameId:'AB',now}).available,false,'all pushes cannot masquerade as a supported win leg');
const prices=api.optimize(pool,offers.map(o=>({...o,odds:'+200'})),sims,{count:3,mode:'same',gameId:'AB',now});assert.deepEqual(prices.legs.map(x=>x.key),result.legs.map(x=>x.key));assert.equal(prices.jointFrequency,result.jointFrequency,'prices cannot alter simulation outcomes or matchup scores');
console.log('NFL offered-line optimizer: complete shared-outcome search, alternative lines, distinct players/games, quality balance, exact pushes, source/data guards and price independence PASS');

const tenPool=Array.from({length:10},(_,i)=>candidate("ten"+i,80,"g"+i));
const tenSims=new Map(tenPool.map(p=>[p.fixture.game_id,simulation([[p,values(600)]],p.fixture.game_id)]));
const ten=api.optimize(tenPool,tenPool.map(p=>offer(p)),tenSims,{count:10,mode:"across",now});
assert(ten.available);assert.equal(ten.legs.length,10);assert(Math.abs(ten.jointFrequency-Math.pow(.6,10))<1e-12);
assert.equal(api.optimize(tenPool,tenPool.map(p=>offer(p)),tenSims,{count:11,now}).available,false);

const u={...c,key:c.key+'|under',side:'under',line:50,score:84,researchScore:84,rating:{side:'under',score:84}};
const underValues=Array.from({length:1000},(_,i)=>i<550?20:i<650?50:80);
const mixedSims=new Map([['AB',simulation([[b,values(600)],[u,underValues]])]]);
const mixed=api.optimize([b,u],[offer(b),offer(u,50)],mixedSims,{count:2,mode:'same',gameId:'AB',now});
assert(mixed.available,mixed.reason);
assert.equal(mixed.jointFrequency,.55);
assert.equal(mixed.groups[0].parlay.pushOnlyCount,50);
assert.equal(mixed.legs.find(x=>x.side==='under').scenarioRate,.55);
assert(mixed.legs.find(x=>x.side==='under').selectionReason.includes('UNDER 50'));
assert.equal(api.optimize([b,{...u,rating:{side:'over',score:84}}],[offer(b),offer(u,50)],mixedSims,{count:2,mode:'same',gameId:'AB',now}).available,false);

const gapPool=[{...candidate('low',81,'AB'),valueGap:.01},{...candidate('high',82,'AB'),valueGap:.09},{...candidate('mid',83,'AB'),valueGap:.05}];
const gapSims=new Map([['AB',simulation([[gapPool[0],values(600)],[gapPool[1],values(600)],[gapPool[2],values(600)]])]]);
const gapResult=api.optimize(gapPool,gapPool.map(p=>offer(p)),gapSims,{count:2,mode:'same',gameId:'AB',now,rankByGap:true});
assert(gapResult.available,gapResult.reason);assert.deepEqual(gapResult.legs.map(x=>x.key),['AB|high|recYards','AB|mid|recYards'],'value gap ranks eligible legs');

{
 const fs=require('node:fs'),path=require('node:path'),read=f=>fs.readFileSync(path.join(__dirname,f),'utf8');
 const page=read('index.html'),worker=read('nfl_parlay_optimizer_worker.js');
 for(const name of ['nfl_goal1','nfl_book_review','nfl_parlay','nfl_parlay_optimizer']){
  const version=page.match(new RegExp(name+'\\.js\\?v=([\\w-]+)'))?.[1];
  assert(version&&worker.includes(name+'.js?v='+version),name+' worker and page must load identical versions');
 }
 assert(page.includes('nfl_game_worker.js?v=20261228-nfl-score-calibration-v1'));
 assert(page.includes('nfl_parlay_optimizer_worker.js?v=20261229-all-team-season-v1'));
}

const low=candidate('below',69);
const threshold=candidate('keep',70);
const approved=candidate('approved',84);
const restricted=[low,threshold,approved];
const restrictedSim=new Map([['AB',simulation(restricted.map(c=>[c,values(600)]))]]);
const partial=api.optimize(restricted,restricted.map(c=>offer(c)),restrictedSim,
 {count:10,research:true,onePlayer:true,mode:'same',gameId:'AB',now});
assert.equal(partial.available,true);
assert.equal(partial.shortfall,8);
assert.deepEqual(partial.legs.map(l=>l.p.player_id).sort(),['approved','keep']);
assert.match(partial.reason,/2 compatible qualifying legs of 10/);
assert.equal(api.optimize(restricted,restricted.map(c=>offer(c)),restrictedSim,{count:3,mode:'same',gameId:'AB',now}).available,false);

// Exact expected-profit maximum: highest-rated prop loses to lower-rated props at better real prices.
{
 const high={...candidate('HIGH',99,'AB'),scenarioRate:.6},j={...candidate('J',95,'CD'),scenarioRate:.65},k={...candidate('K',94,'EF'),scenarioRate:.65},l={...candidate('L',90,'GH'),scenarioRate:.6};
 const evPool=[high,j,k,l],evSims=new Map([['AB',simulation([[high,values(600)]],'AB')],['CD',simulation([[j,values(650)]],'CD')],['EF',simulation([[k,values(650)]],'EF')],['GH',simulation([[l,values(600)]],'GH')]]);
 const evOffers=[offer(high,49.5,'-120'),offer(j,49.5,'+150'),offer(k,49.5,'+140'),offer(l,49.5,'+200')];
 const best=api.optimize(evPool,evOffers,evSims,{count:3,mode:'across',now});
 assert(best.available,best.reason);assert.deepEqual(new Set(best.legs.map(x=>x.p.player_id)),new Set(['J','K','L']),'exact search excludes the highest-rated prop when its price lowers expected profit');
 const expected=1.625*1.56*1.8-1,joint=.65*.65*.6;assert(Math.abs(best.objective.expectedProfit-expected)<1e-12);assert(Math.abs(best.objective.jointWinProbability-joint)<1e-12);assert.equal(best.objective.actualPrices,true);
 const excluded=best.exclusions.find(x=>x.key===high.key);assert(excluded);assert.match(excluded.reason,/lowers the ticket's model expected profit/);assert.match(excluded.reason,/\+[\d.]+% vs \+[\d.]+%/);
}

// Equal expected profit is tie-broken by the higher joint all-win probability.
{
 const mk=(id,odds)=>candidate(id,80,'AB');
 const A=mk('A'),B=mk('B'),C=mk('C'),D=mk('D');
 const vA=values(600),vB=values(600),vC=Array.from({length:1000},(_,i)=>i<200||i>=600?80:20),vD=Array.from({length:1000},(_,i)=>i>=200&&i<1000?80:20);
 const sim=new Map([['AB',simulation([[A,vA],[B,vB],[C,vC],[D,vD]])]]);
 const offers=[offer(A,49.5,'+100'),offer(B,49.5,'+100'),offer(C,49.5,'+150'),offer(D,49.5,'+140')];
 const tie=api.optimize([A,B,C,D],offers,sim,{count:2,mode:'same',gameId:'AB',now});
 assert(tie.available,tie.reason);assert.deepEqual(new Set(tie.legs.map(x=>x.p.player_id)),new Set(['A','B']));assert(Math.abs(tie.objective.expectedProfit-1.4)<1e-12);assert(Math.abs(tie.objective.jointWinProbability-.6)<1e-12,'higher joint chance wins an equal expected-profit tie');
}
