/* Game-only 100k-simulation probability, settlement and fail-closed tests. */
'use strict';
const assert=require('node:assert/strict');
const e=require('./game_odds_engine.js');
assert.ok(Math.abs(e.quote('-115').implied-115/215)<1e-12,'American odds implied probability');
assert.equal(e.quote('+110').decimal,2.1);
for(const invalid of ['',null,0,'-99','+20','abc','-110x'])assert.equal(e.quote(invalid),null);
const backtest={records:Array.from({length:155},(_,i)=>({
 season:i<125?2024:2025,week:5+i%12,
 projected_home:22,projected_away:21,
 home_rest:7,away_rest:7,travel_miles:600,roof:'outdoors',temperature_f:55,wind_mph:10,
 actual_home:Math.round(22+7*Math.sin(i*.61)+2*Math.cos(i*.7)),
 actual_away:Math.round(21+8*Math.cos(i*.56)+1*Math.sin(i*.32))
}))};
const game={game_id:'2026_08_TST_FOO',home:'FOO',away:'TST',gameday:'2026-11-01',
 projected_home_points:25.5,projected_away_points:22.4,
 model_inputs:{home:{games:7,offense:28,defense_allowed:20},away:{games:6,offense:24,defense_allowed:26},
  residual_context:{home_rest:7,away_rest:7,travel_miles:600,roof:'outdoors',temperature_f:55,wind_mph:10}}};
const prepared=e.nflGame(game,backtest);
assert.equal(prepared.sample.residualGames,155);
assert.equal(prepared.sample.residualContextUsed,true,'NFL residual simulation should condition on comparable pregame travel/rest when sample is adequate');
assert.equal(prepared.sample.residualWeatherUsed,true,'Matched weather should condition the NFL score residual pool when sample is adequate');
assert.equal(prepared.projectedHome,25.5);
const fallback=e.nflGame({...game,model_inputs:{...game.model_inputs,residual_context:{home_rest:10,away_rest:10,travel_miles:3000}}},backtest);
assert.equal(fallback.sample.residualContextUsed,false,'The model must fall back when too few prior games match the context');
assert.match(fallback.sample.residualContextReason,/Fewer than 30|Fewer than 40/);
// Chronological, quarterback-independent fallback: no market or target score.
const rows=Array.from({length:120},(_,i)=>({
 game_id:'prior-'+i,season:i<60?2024:2025,week:1+i%15,
 home:i%2?'FOO':'TST',away:i%2?'TST':'FOO',
 baseline_home:23,baseline_away:22,actual_home:i%2?30:17,actual_away:i%2?17:30
}));
const audit={model_version:'opponent-score-ridge-v1',records:rows};
const opp=e.opponentFallback(audit,2026,8,'FOO','TST',23,22);
assert.ok(opp&&opp.margin>1&&opp.records.length>=40);
assert.ok(Math.abs(opp.home+opp.away-45)<1e-9);
const future={...audit,records:[...rows,{game_id:'target',season:2026,week:8,home:'FOO',away:'TST',baseline_home:23,baseline_away:22,actual_home:0,actual_away:90}]};
assert.equal(e.opponentFallback(future,2026,8,'FOO','TST',23,22).margin,opp.margin);
assert.equal(e.opponentFallback({...audit,records:[...rows,rows[0]]},2026,8,'FOO','TST',23,22),null);
assert.equal(e.opponentFallback({...audit,model_version:'wrong'},2026,8,'FOO','TST',23,22),null);
// Correct the same shrinkage in new forecasts and their historical residuals.
const f=e.fallbackProjected({margin:()=>8,trainingGames:100},'FOO','TST',25,20);
assert.equal(f.margin,8.25);
assert.equal(f.home+f.away,45);
assert.equal(e.opponentFallback(audit,2026,8,'FOO','TST',23,22).version,'nfl-opponent-fallback-v2');
const market={homeSpread:-3.5,total:47.5,homeML:'-120',awayML:'+105',
 homeATS:'-110',awayATS:'-110',over:'-115',under:'-105'};
const r=e.simulate(prepared,market,100000,77);
assert.equal(r.runCount,100000);
for(const key of ['margin','total','homePoints','awayPoints','joint'])assert.equal(Object.values(r.scoreBins[key]).reduce((a,b)=>a+b,0),100000,'all score distributions must reconcile');
const weighted=k=>Object.entries(r.scoreBins[k]).reduce((a,[s,n])=>a+Number(s)*n,0);
assert.equal(weighted('homePoints')+weighted('awayPoints'),weighted('total'));
assert.equal(weighted('homePoints')-weighted('awayPoints'),weighted('margin'));

assert.equal(r.markets.length,6);
const close=(a,b,t=.00000001)=>assert.ok(Math.abs(a-b)<t,a+' versus '+b);
for(const [a,b] of [['homeML','awayML'],['homeATS','awayATS'],['over','under']]){
 const x=r.markets.find(m=>m.key===a),y=r.markets.find(m=>m.key===b);
 close(x.win,y.loss);close(x.loss,y.win);close(x.push,y.push);
 close(x.win+x.loss+x.push,1);
 if(x.key==='homeML')close(x.noVig+y.noVig,1);
}
const same=e.simulate(prepared,{...market,homeML:'-200',over:'+120'},100000,77);
assert.deepEqual(same.simulated,r.simulated,'Bookmaker prices MUST NOT shift score simulation');
const repeated=e.simulate(prepared,market,100000,77);
assert.deepEqual(repeated.simulated,r.simulated,'Simulation must be reproducible');
assert.equal(r.modelStatus,'RESEARCH ONLY · NOT CALIBRATED');
assert.ok(r.markets.every(m=>m.signal!=='PLAY'),'Unvalidated research must not become betting advice');
const atsRows=r.markets.filter(m=>m.key.endsWith('ATS'));
assert.equal(atsRows.length,2);
assert.ok(atsRows.every(m=>m.signal==='PASS · ATS NOT BACKTESTED'&&!m.eligible),
 'Spread markets must stay PASS until there is verified ATS holdout validation');
assert.ok(atsRows.every(m=>Number.isFinite(m.win)&&Number.isFinite(m.ev)),
 'Exploratory spread simulation and hypothetical pricing should remain visible');
assert.ok(r.markets.some(m=>Number.isFinite(m.ev)),'Expected value math should work with an actual quote');
const noOdds=e.simulate(prepared,{},1000,17);
assert.equal(noOdds.markets.length,2);
assert.ok(noOdds.markets.every(m=>m.signal==='NO ODDS ENTERED'));
assert.throws(()=>e.simulate(prepared,{over:'-115'},1000,12),/total/i);
assert.throws(()=>e.simulate(prepared,{homeATS:'-110'},1000,12),/spread/i);
assert.throws(()=>e.simulate(prepared,{homeML:'-90'},1000,12),/odds/i);
assert.throws(()=>e.simulate(prepared,{},100001,12),/between/i);
const pushGame={...prepared,sport:'NFL',projectedHome:21,projectedAway:17,residuals:Array.from({length:50},()=>({homeError:0,awayError:0}))};
const push=e.simulate(pushGame,{homeSpread:-4,total:38,homeATS:'-110',awayATS:'-110',over:'-110',under:'-110'},1000,2);
for(const key of ['homeATS','awayATS','over','under']){
 const m=push.markets.find(m=>m.key===key);
 close(m.push,1);close(m.ev,0);close(m.breakEven,0);
}
const makePlayers=(team,total)=>Array.from({length:8},(_,i)=>({team,didNotPlay:false,stats:{PTS:i<7?Math.floor(total/8):total-7*Math.floor(total/8)}}));
const nbaAll={games:Array.from({length:46},(_,i)=>({
 id:'test'+i,home:i%3?'Home Team':'Other',away:i%3?'Away Team':'Away Team',
 date:new Date(Date.UTC(2026,9,1+i,23)).toISOString(),status:'STATUS_FINAL',season_type:2,
 players:[...makePlayers(i%3?'Home Team':'Other',105+i%13),...makePlayers('Away Team',101+(i*3)%17)]
}))};
const nbaFixture={id:'future',home:'Home Team',away:'Away Team',date:'2026-11-22T23:00Z',status:'STATUS_SCHEDULED'};
const nba=e.nbaGame(nbaFixture,nbaAll);
assert.equal(nba.sport,'NBA');
assert.ok(nba.sample.homeGames>=2&&nba.sample.awayGames>=2);
const n=e.simulate(nba,market,100000,99);
assert.equal(n.runCount,100000);
assert.equal(n.simulated.tie,0,'NBA sim must not end tied');
assert.ok(n.markets.every(m=>!m.signal.includes('VERIFIED PLAY')));
assert.throws(()=>e.nbaGame(nbaFixture,{games:[]}),/Insufficient/i);
// ATS must be settled from independent score-margin counts, never copied
// from the book's no-vig probabilities. Exercise both favorite orientations,
// integer pushes, and a price-only change for each sport.
for(const model of [prepared,nba]){
 for(const spread of [-4,4]){
  const input={homeSpread:spread,homeATS:-115,awayATS:-105};
  const first=e.simulate(model,input,100000,6472026);
  const repriced=e.simulate(model,{...input,homeATS:150,awayATS:-180},100000,6472026);
  assert.deepEqual(first.scoreBins,repriced.scoreBins);
  let wins=0,losses=0,pushes=0;
  for(const [margin,count] of Object.entries(first.scoreBins.margin)){
   const settle=Number(margin)+spread;
   if(settle>0)wins+=count;else if(settle<0)losses+=count;else pushes+=count;
  }
  assert.equal(wins+losses+pushes,100000);
  const home=first.markets.find(m=>m.key==='homeATS');
  const away=first.markets.find(m=>m.key==='awayATS');
  close(home.win,wins/100000);close(away.win,losses/100000);
  close(home.push,pushes/100000);close(away.push,pushes/100000);
  const after=repriced.markets.find(m=>m.key==='homeATS');
  close(home.win,after.win);close(home.push,after.push);
  assert.notEqual(home.noVig,after.noVig,'Prices must change the book reference but not independent ATS');
  const easier=e.simulate(model,{...input,homeSpread:spread+3},100000,6472026);
  assert.deepEqual(easier.scoreBins,first.scoreBins);
  assert.ok(easier.markets.find(m=>m.key==='homeATS').win>=home.win,
   'More points must never lower the raw cover frequency');
 }
}

// NBA conversion must use actual shot response, stay bounded and preserve
// the independent team-strength target instead of forcing a favorite.
const strength=require('./nba_spread_strength.js');
const strengthGame={home:'FOO',away:'TST'};
const strengthEngine={records:()=>Array.from({length:60},()=>({home:'FOO',away:'TST',h:{pts:115},a:{pts:100}})),
 build:()=>({}),draws:m=>({home:[100+300*(m.strengthAnchor?.shotOffsets?.FOO||0)],away:[100]})};
const anchored=strength.anchor(strengthGame,{},strengthEngine,{pace:100},{home:[100],away:[100]},Date.now());
const anchor=anchored.model.strengthAnchor;
assert.equal(anchor.version,'nba-possession-strength-events-v3');
assert.ok(Math.abs(anchor.shotOffsets.FOO)<=.025);
assert.equal(anchor.shotOffsets.FOO,-anchor.shotOffsets.TST);
assert.ok(Math.abs(anchor.pilotMargin-anchor.targetMargin)<2);
// A wrong-way response must not move the pilot farther from the rating target.
const reverseResponse={...strengthEngine,draws:m=>({home:[100-300*(m.strengthAnchor?.shotOffsets?.FOO||0)],away:[100]})};
const guarded=strength.anchor(strengthGame,{},reverseResponse,{pace:100},{home:[100],away:[100]},Date.now());
assert.equal(guarded.model.strengthAnchor.shotOffsets.FOO,0);
assert.equal(guarded.model.strengthAnchor.pilotMargin,0);
assert.equal(guarded.pilot.home[0],100);
console.log('Game Odds: paired simulation, 100,000 outcomes, price isolation, market settlement, NBA+NFL contracts PASS');

