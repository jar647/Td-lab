'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const strength=require('./game_strength_margin_shadow');
const DAY=86400000,base=Date.UTC(2026,11,31);
const anchor={version:'nba-possession-strength-events-v3',historyGames:240,ratingMargin:8,referenceMargin:3,originalMargin:2,targetMargin:7,pilotMargin:5};
function row(i,grade=true){
 const t=base+i*DAY;
 const r={sport:'NBA',mode:'ui-strength',draws:100000,group:'NBA|engine|v1',engine_version:'engine',model_version:'v1',game_id:String(i),captured_at:new Date(t-3600000).toISOString(),starts_at:new Date(t).toISOString(),forecast:{basis:'simulated-score-v1',margin:5,total:220},grade:grade?{graded_at:new Date(t+3600000).toISOString(),actual:{home:114,away:106}}:null};
 return {...r,opponent_strength_margin_shadow:strength.freeze(r,anchor)};
}
test('freeze actual rating independently, not postgame, no totals change',()=>{
 const r=row(0),c=r.opponent_strength_margin_shadow;
 assert.equal(c.margin,8);assert.equal(c.total,220);assert.equal(c.home+c.away,220);assert.equal(c.recorded_at,r.captured_at);assert(strength.verified(r));
 assert.equal(strength.freeze({...r,mode:'candidate-shadow'},anchor),null);
 assert.equal(strength.freeze({...r,draws:10000},anchor),null);
 assert.equal(strength.freeze({...r,captured_at:r.starts_at},anchor),null);
 assert.equal(strength.freeze(r,{...anchor,targetMargin:50}),null);
 assert.equal(strength.freeze(r,null),null);
 assert(!strength.verified({...r,opponent_strength_margin_shadow:{...c,margin:500}}));
});
test('fixed prefix waits for missing outcomes and no promotion',()=>{
 const rows=Array.from({length:42},(_,i)=>row(i));
 const r=strength.report(rows);assert.equal(r.captured,40);assert.equal(r.graded,40);assert.equal(r.rating_margin_mae,0);assert.equal(r.raw_margin_mae,3);assert.equal(r.status,'MARKET_COMPARISON_REQUIRED');assert.equal(r.promotion,false);
 const a={...rows[0],grade:null};assert.equal(strength.report([a,...rows.slice(1)]).status,'AWAITING_FIXED_HOLDOUT_RESULTS');
 assert.equal(strength.report(rows.slice(0,39)).status,'INSUFFICIENT_PROSPECTIVE_GAMES');
});
test('not pool models, not reconstruct missing candidates',()=>{
 const a=row(0);assert.equal(strength.report([{...a,opponent_strength_margin_shadow:null}]).captured,0);
 assert.throws(()=>strength.report([a,{...row(1),group:'other'}]),/Mixed engine groups/);
 assert.equal(strength.report([a,{...a,captured_at:new Date(base-1800000).toISOString()}]).captured,1);
});
