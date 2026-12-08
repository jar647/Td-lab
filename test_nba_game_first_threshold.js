'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),api=require('./nba_game_first.js');
const row=(id='p',market='rebounds',side='over',score=85,boost=.12)=>({
 key:'g|'+id+'|'+market+'|'+side,gameId:'g',playerId:id,name:'Player '+id,market,side,
 forecast:10,minutes:30,matchupBoost:boost,matchupGames:8,eligible:true,
 matchupRating:{score,side,factors:[]},samples:['threes','steals','blocks','Steals + Blocks'].includes(market)?[0,0,1,1,2,2,3,4]:['PRA','pra'].includes(market)?[15,20,25,30,35,40,45,50]:[4,8,9,10,11,12,13,14],reason:'Observed opponent weakness'
});
test('matchup rating is separate from simulation line frequency',()=>{
 const r=row();const c=api.candidate(r);
 assert.equal(c.score,85);assert.equal(c.matchupQuality,85);assert.equal(c.lineConfidence,Math.round(100*c.probability));
 assert.notEqual(c.score,Math.round(c.probability*100));
});
test('flat 80/100 for all seven selectable OVER markets',()=>{
 for(const market of ['points','rebounds','assists','Points + Rebounds','Points + Assists','Rebounds + Assists','PRA']){
  for(const side of ['over']){
   const supported=row(market+'-'+side,market,side,80);
   assert.equal(api.minimumScore(market,side),80);
   assert(api.candidate(supported),market+' '+side+' 80 should qualify');
   for(const bad of [79.99,-1,100.01,NaN,undefined,null,'85']){
    const incorrect={...supported,matchupRating:{...supported.matchupRating,score:bad}};
    assert.equal(api.candidate(incorrect),null,market+' '+side+' '+bad);
    assert.equal(api.build([incorrect],{minScore:0}).bestSingle,null);
   }
  }
 }
});
test('below-threshold ratings are rejected without inspecting large outcomes',()=>{
 const samples=new Proxy(Array(100000).fill(20),{get(target,key){if(key==='every'||key==='filter'||key==='map'||key===Symbol.iterator)throw Error('Outcome scans must not run for rejected ratings');return Reflect.get(target,key)}});
 assert.equal(api.candidate({...row('weak','points','over',79),samples}),null);
 assert.equal(api.candidate({...row('invalid','points','over',NaN),samples}),null);
});
test('best single, top three and same-game research ticket all use the 80 minimum',()=>{
 const weak=row('weak','rebounds','over',79.99);
 const valid=[row('a'),row('b'),row('c'),row('d'),row('e')];
 const ticket=api.build([weak,...valid]);
 assert.equal(ticket.minScore,80);assert(ticket.picks.length>=1);
 assert(ticket.picks.every(r=>r.score>=80));assert(ticket.topThree.every(r=>r.score>=80));
 assert.equal(api.build([weak]).picks.length,0);
 assert.equal(api.build([row('a')],{minScore:0}).minScore,80);
 assert.equal(api.build([row('a')],{minScore:90}).picks.length,0);
});
test('even supported UNDERs are excluded from recommendations',()=>{
 const u=row('under','rebounds','under',85,-.2);
 const candidate=api.candidate(u);
 assert.equal(candidate,null);
 assert.equal(api.build([u]).bestSingle,null);
 assert.equal(api.candidate({...u,matchupRating:{score:100,side:'over'}}),null);
 assert.equal(api.candidate({...u,matchupRating:{score:100}}),null);
 assert.equal(api.candidate({...u,reviewRequired:true}),null);
});
test('OVER and UNDER alternate lines use exact strict directional settlement, including pushes',()=>{
 const under={...row('under','rebounds','under',90,-.2),samples:[9,10,11,12],forecast:10};
 const over={...row('over','rebounds','over',90,.12),samples:[12,11,10,9],forecast:10};
 assert.equal(api.chance(under,10),.25);
 assert.equal(api.chance(over,10),.5);
 const mixed=api.build([under,over],{lines:{[under.key]:10,[over.key]:10}});
 assert.equal(mixed.picks.length,1);
 assert.equal(mixed.jointHitRate,.5);
 assert.equal(api.build([under],{lines:{[under.key]:.5}}).picks.length,0);
});
test('the Game Analyzer includes all qualifying props beyond the ticket and top three',()=>{
 const rows=Array.from({length:7},(_,i)=>row('player-'+i,'points','over',88,-.1));
 const result=api.build(rows,{maxLegs:2});
 assert.equal(result.qualifying.length,7);
 assert.equal(result.topThree.length,3);
 assert.equal(result.picks.length,2);
});
test('odds and choice of supported line do not change the underlying matchup score',()=>{
 const r=row('player','points','over',85,-.1);
 const a=api.candidate(r),b=api.candidate({...r,samples:[10,10,10,10,20,20,20,20]},[],{[r.key]:12.5});
 assert(a&&b);assert.equal(a.score,b.score);assert.equal(a.matchupBoost,-.1);
 assert.notEqual(a.probability,b.probability);
 assert.equal(api.candidate({...r,matchupBoost:NaN}),null);
});
test('3PM is excluded in both directions and invalid draws are rejected',()=>{
 for(const market of ['threes']){
  const r={...row('special',market,'under',80,-.1),forecast:3,samples:[0,1,2,3,4,5]};
  assert.equal(api.candidate(r),null);
  assert.equal(api.candidate(row('3pm',market,'over',99)),null);
  for(const samples of [[],[0,null,3],[0,NaN,3],[0,'3',4]])assert.equal(api.candidate({...row(),samples}),null);
 }
});
console.log('NBA uniform 80 OVER candidate, alternate lines, shared ticket checks PASS');

test('paired quotes use the actual direction and price for UNDER',()=>{
 const quote={book:'test',observedAt:'2026-01-01T00:00:00Z',line:10,over:-150,under:120};
 const row={line:10,side:'under',probability:.6,riskEvidence:{pushFrequency:.1,lossFrequency:.3}};
 const value=api.marketValue(row,quote);
 assert(value);
 assert(Math.abs(value.noVigSide-(1-value.noVigOver))<1e-12);
 assert(Math.abs(value.expectedReturn-(.6*1.2-.3))<1e-12);
 assert(Math.abs(value.edge-(.6/.9-value.noVigSide))<1e-12);
});

test('independently rated UNDERs compete at the same 80 threshold and preserve pushes',()=>{
 const raw=row('verified-under','rebounds','under',85,.2);
 const under={...raw,matchupRating:{score:85,side:'under',method:'matchup_first_under_v1'},selectedLineEvidence:{available:true,side:'under',line:10,policy:'nba-balanced-alt-v1',frequency:.375}};
 const c=api.candidate(under,[],{[under.key]:10});
 assert(c);assert.equal(c.score,85);assert.equal(c.probability,3/8);
 assert.equal(c.riskEvidence.pushFrequency,1/8);
 assert.equal(api.candidate(under,[],{}, {includeUnderResearch:false}),null);
 assert.equal(api.candidate({...under,matchupRating:{...under.matchupRating,score:79}}),null);
 assert.equal(api.candidate({...under,matchupRating:{...under.matchupRating,method:'nfl_style_v1'}}),null);
 assert.equal(api.build([under],{lines:{[under.key]:10}}).bestSingle.side,'under');
});

test('adverse percentile and risk text follow the selection direction',()=>{
 const over={...row('risk-over'),distribution:{p10:4,p90:14}};
 const under={...row('risk-under','rebounds','under',85,.2),distribution:{p10:4,p90:14},matchupRating:{score:85,side:'under',method:'matchup_first_under_v1'},selectedLineEvidence:{available:true,side:'under',line:10}};
 for(const [raw,percentile,tail] of [[over,'10th','Lower'],[under,'90th','Upper']]){
  const c=api.candidate(raw,[],{[raw.key]:10});assert(c);
  assert(c.trapEvidence.flags.some(f=>f.code==='DOWNSIDE_EXPOSURE'&&f.detail.includes(percentile)));
  assert(c.underRisks.some(t=>t.startsWith(tail+'-tail')));
 }
});
