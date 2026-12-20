'use strict';
const assert=require('node:assert/strict'),{closingQuote,summarize,prospective}=require('./nba_closing_spread_benchmark.cjs');
const game={game_id:'1',home:'Home Team',away:'Away Team',start:'2026-11-24T00:00:00Z',actual:{home:110,away:100},baseline:3,candidate:8};
const source={header:{id:'1',competitions:[{id:'1',date:game.start,status:{type:{completed:true,name:'STATUS_FINAL'}},competitors:[{homeAway:'home',team:{displayName:game.home},score:'110'},{homeAway:'away',team:{displayName:game.away},score:'100'}]}]},pickcenter:[{provider:{name:'DraftKings'},spread:-12.5,pointSpread:{home:{open:{line:'-12.5'},close:{line:'-6.5',odds:'-110'}},away:{close:{line:'+6.5',odds:'-110'}}}}]};
const quote=closingQuote(source,game);assert.equal(quote.home_spread,-6.5);
const noClose=structuredClone(source);delete noClose.pickcenter[0].pointSpread.home.close;assert.throws(()=>closingQuote(noClose,game),/unavailable/);
const mismatch=structuredClone(source);mismatch.header.competitions[0].competitors[0].score='111';assert.throws(()=>closingQuote(mismatch,game),/mismatch/);
const live=structuredClone(source);live.pickcenter[0].provider.name='DraftKings Live Odds';assert.throws(()=>closingQuote(live,game),/unavailable/);
const r=summarize([{...game,quote},{...game,game_id:'2',quote:null}]);assert.equal(r.matched,1);assert.equal(r.missing,1);assert.equal(r.baseline.margin_mae,7);assert.equal(r.candidate.margin_mae,2);assert.equal(r.market.margin_mae,3.5);assert.equal(r.candidate_comparison.closer_than_market,1);assert.equal(r.candidate_comparison.within_3_points,1);assert.equal(r.baseline_gap3_ats.loss,1);assert.equal(r.candidate_gap3_ats.pass,1);
assert.equal(summarize([]).market.margin_mae,null);console.log('Closing spread benchmark: explicit close, team/time/score identity, missing data, paired MAE, gap and ATS checks PASS');

// Integrated forecasts inherit the actual engine version, so a v1 capture
// cannot suppress a new v2 capture for the same game.
const {capture}=require('./nba_spread_prospective.cjs');
const {integratedVersions}=require('./nba_closing_spread_benchmark.cjs');
const {update}=require('./spread_prospective_ledger.cjs');
const engine=require('../nba_possession_engine.js'),strength=require('./nba_spread_strength_research.cjs'),anchor=require('../nba_spread_strength.js');
const original={records:engine.records,build:engine.build,draws:engine.draws,fit:strength.fit,anchor:anchor.anchor};
try{
 const now=Date.now(),tip=new Date(now+3600000).toISOString(),generated_at=new Date(now-1000).toISOString();
 const fixture={id:'version-fixture',home:'Home',away:'Away',date:tip,status:'STATUS_SCHEDULED'};
 const feed={games:[fixture],generated_at};
 engine.records=()=>[];strength.fit=()=>({rating:{Home:2,Away:0},home:2});
 engine.build=()=>({});engine.draws=()=>({home:[110,111],away:[100,101]});
 anchor.anchor=()=>({model:{strengthAnchor:{version:'nba-possession-strength-events-v2'}}});
 const fresh=capture(feed,{}, {},{},now,10000,true);
 assert.equal(fresh.failures.length,0);assert.equal(fresh.forecasts[0].version,'nba-possession-strength-events-v2');
 const previous={records:[{...fresh.forecasts[0],version:'nba-possession-strength-events-v1',actual:null}]};
 const ledger=update(previous,fresh,'NBA',Date.now());
 assert.equal(ledger.records.length,2);
 assert.deepEqual(Object.keys(ledger.summary).sort(),['NBA|nba-possession-strength-events-v1','NBA|nba-possession-strength-events-v2']);
 engine.records=()=>[{...fixture,h:{pts:120},a:{pts:111}}];
 const grouped=integratedVersions(ledger,feed);
 assert.equal(grouped['nba-possession-strength-events-v1'].length,1);
 assert.equal(grouped['nba-possession-strength-events-v2'].length,1);
 assert.equal(grouped['nba-possession-strength-events-v1'][0].game_id,grouped['nba-possession-strength-events-v2'][0].game_id);
 anchor.anchor=()=>({model:{}});
 const missing=capture(feed,{}, {},{},now,10000,true);
 assert.equal(missing.forecasts.length,0);assert.match(missing.failures[0].reason,/Missing integrated strength model version/);
}finally{
 engine.records=original.records;engine.build=original.build;engine.draws=original.draws;strength.fit=original.fit;anchor.anchor=original.anchor;
}
console.log('NBA prospective capture version and separate immutable evidence: PASS');

// Favorite orientation is invariant to home/away labeling, and pick-ems or
// missing quotes never manufacture a favorite / underdog recommendation.
const flip={...game,game_id:'away-favorite',actual:{home:100,away:110},baseline:-3,candidate:-8,quote:{...quote,home_spread:6.5,away_spread:-6.5}};
const direction=summarize([{...game,quote},flip,{...game,game_id:'pickem',quote:{...quote,home_spread:0,away_spread:0}},{...game,game_id:'noquote',quote:null}]);
assert.equal(direction.baseline_direction.matched_non_pickem,2);
assert.equal(direction.baseline_direction.pickem_excluded,1);
assert.equal(direction.baseline_direction.underdog,2);
assert.equal(direction.baseline_direction.underdog_gap3,2);
assert.equal(direction.candidate_direction.favorite,2);
assert.equal(direction.candidate_direction.pass_gap3,2);
assert.equal(direction.candidate_direction.mean_model_favorite_margin,8);
assert.equal(direction.candidate_direction.mean_actual_favorite_margin,10);
assert.equal(summarize([]).candidate_direction.mean_model_favorite_margin,null);
console.log('Favorite/underdog orientation and margin compression diagnostics passed');
