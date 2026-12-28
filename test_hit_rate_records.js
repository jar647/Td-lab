'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),api=require('./hit_rate_records');
const now=Date.parse('2026-12-28T12:00:00Z'),captured=new Date(now-3600000).toISOString(),observed=new Date(now-3700000).toISOString(),starts=new Date(now+3600000).toISOString();
function pick(overrides={}){
 return {sport:'NBA',board:'Best Props',gameId:'g',playerId:'p',modelVersion:'nba-matchup-v1',market:'points',side:'at_least',line:20,startsAt:starts,capturedAt:captured,bookmaker:'hardrockbet',americanOdds:-110,priceObservedAt:observed,outcome:{status:'win'},...overrides};
}
assert.equal(Math.round(api.breakEvenAmerican(-110)*100),52);
assert.equal(Math.round(api.breakEvenAmerican(100)*100),50);
assert.equal(api.americanText(-110),'-110');assert.equal(api.americanText(120),'+120');
assert(api.isHardRockMainLine(pick()));
assert(!api.isHardRockMainLine(pick({bookmaker:'draftkings'})),'other books must not count');
assert(!api.isHardRockMainLine(pick({line_type:'alternate'})),'alternate lines must not count');
assert(!api.isHardRockMainLine(pick({americanOdds:-99})),'invalid price must not count');
assert(!api.isHardRockMainLine(pick({priceObservedAt:starts})),'price at or after start must not count');
assert(!api.isHardRockMainLine(pick({priceObservedAt:new Date(now).toISOString()})),'price after capture must not count');
assert(!api.eligible(pick({outcome:{status:'pending'}})),'pending picks are not graded');

// Small sample: 12 graded picks, 7 wins = 58%, all -110.
const small=Array.from({length:12},(_,i)=>pick({outcome:{status:i<7?'win':'loss'}}));
const smallEntry=api.entry('Small model',small);
assert.equal(smallEntry.graded,12);assert.equal(smallEntry.hitRatePercent,58);
assert.equal(smallEntry.breakEvenKind,'single');assert.equal(smallEntry.breakEvenPercent,52);
assert(smallEntry.smallSample);assert.match(smallEntry.display,/Hit rate 58% on 12 graded picks/);
assert.match(smallEntry.display,/needs 52% at -110/);assert.match(smallEntry.display,/small sample/i);assert.match(smallEntry.display,/not a strong claim/i);

// Mixed prices: -110 and +110 average to 50% break-even.
const mixed=api.entry('Mixed model',[pick(),pick({americanOdds:110})]);
assert.equal(mixed.breakEvenKind,'average');assert.equal(mixed.breakEvenPercent,50);
assert.match(mixed.display,/needs 50% average break-even/);assert(!/at -110|\+110/.test(mixed.display));

// 120 graded picks: 70 wins = 58%, no small-sample note at 30+.
const large=Array.from({length:120},(_,i)=>pick({outcome:{status:i<70?'win':'loss'}}));
const largeEntry=api.entry('Large model',large);
assert.equal(largeEntry.graded,120);assert.equal(largeEntry.hitRatePercent,58);assert(!largeEntry.smallSample);
assert.match(largeEntry.display,/Hit rate 58% on 120 graded picks/);assert(!/small sample/i.test(largeEntry.display));

// No graded picks yet for a model or market.
const none=api.entry('Empty model',[pick({outcome:{status:'pending'}})]);
assert.equal(none.graded,0);assert.equal(none.display,'no graded picks yet');
const report=api.build([
 ...small,
 pick({modelVersion:'nba-matchup-v2',market:'rebounds',outcome:{status:'pending'}}),
 pick({sport:'NFL',board:'Game top plays',modelVersion:'nfl-top-plays-v1',market:'receptions',bookmaker:undefined,americanOdds:undefined,priceObservedAt:undefined}),
 pick({sport:'NFL',board:'Game top plays',modelVersion:'nfl-top-plays-v1',market:'recYards',bookmaker:'fanduel'}),
 pick({board:'Automatic OVER alternate lines'})
],now);
assert.equal(report.schema,1);
const smallRecord=report.sports.NBA.models.find(entry=>entry.label==='nba-matchup-v1');
const emptyModel=report.sports.NBA.models.find(entry=>entry.label==='nba-matchup-v2');
const market=report.sports.NBA.markets.find(entry=>entry.label==='Points');
assert.equal(smallRecord.display,smallEntry.display);
assert.equal(emptyModel.display,'no graded picks yet');
assert.equal(market.graded,12);assert.equal(market.display,smallEntry.display);
assert(report.sports.NBA.markets.some(entry=>entry.label==='Rebounds'&&entry.display==='no graded picks yet'));
assert(report.sports.NFL.models.every(entry=>entry.display==='no graded picks yet'));
assert(!report.sports.NBA.models.some(entry=>entry.label==='Automatic OVER alternate lines'));

const html=api.renderSport(report,'NBA');
assert.match(html,/nba-matchup-v1/);assert.match(html,/Hit rate 58% on 12 graded picks/);assert.match(html,/needs 52% at -110/);assert.match(html,/small sample/i);assert.match(html,/no graded picks yet/);
assert.match(api.renderAll(report),/NFL hit-rate records/);
assert.match(api.renderSport(null,'NBA'),/No graded records are available/);

// Published page hooks and generated record artifact.
for(const file of ['index.html','nba.html','analyst.html']){
 const page=fs.readFileSync(file,'utf8');
 assert.match(page,/quick_slip\.js/,file+' must load the shared record loader');
}
const loader=fs.readFileSync('quick_slip.js','utf8'),uiSource=fs.readFileSync('hit_rate_records_ui.js','utf8');
assert.match(loader,/hit_rate_records_ui\.js/);assert.match(loader,/hit_rate_records\.js/);
assert.match(uiSource,/ensureContainers/);assert.match(uiSource,/nba/);assert.match(uiSource,/analyst/);
const learningPage=fs.readFileSync('learning.html','utf8');
assert.doesNotMatch(learningPage,/data-hit-rate-records=/);assert.doesNotMatch(learningPage,/hit_rate_records_ui\.js/);
const compact=JSON.parse(fs.readFileSync('data/recommendations/hit_rate_records.json','utf8'));
assert.equal(compact.schema,1);
for(const sport of ['NBA','NFL']){
 assert(Array.isArray(compact.sports[sport].models));assert(Array.isArray(compact.sports[sport].markets));
}
const published=api.hydrate(compact);
for(const sport of ['NBA','NFL']){
 for(const entry of [...published.sports[sport].models,...published.sports[sport].markets]){
  if(!entry.graded){assert.equal(entry.display,'no graded picks yet');continue}
  assert.match(entry.display,/Hit rate \d+% on \d+ graded pick/);
  assert.match(entry.display,/needs \d+%/);
  if(entry.graded<30){assert.match(entry.display,/small sample/i);assert.match(entry.display,/not a strong claim/i)}
 }
}
console.log('Hit-rate records: hard Rock main-line filter, break-even, mixed prices, small-sample note, no-graded fallback, pages and artifact PASS');
