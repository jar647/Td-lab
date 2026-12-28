'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),api=require('./closing_price_value');
const now=Date.parse('2026-12-28T12:00:00Z'),starts=new Date(now+3600000).toISOString(),captured=new Date(now-1800000).toISOString();
function pick(overrides={}){
 return {sport:'NBA',board:'Best Props',gameId:'g',playerId:'p',modelVersion:'nba-matchup-v1',market:'points',side:'at_least',line:20,quotedLine:19.5,startsAt:starts,capturedAt:captured,bookmaker:'hardrockbet',americanOdds:-110,priceObservedAt:new Date(now-2400000).toISOString(),outcome:{status:'win'},...overrides};
}
function quote(overrides={}){
 return {game_id:'g',player_id:'p',market:'points',side:'over',line:19.5,american_odds:-110,bookmaker:'hardrockbet',observed_at:new Date(now-600000).toISOString(),...overrides};
}
function snap(quoteRow,extra=[]){
 return {generated_at:'2026-12-28T11:50:00Z',markets:[quoteRow,...extra]};
}
function closePick(entry,closing,index=0,overrides={}){
 const q=quote({american_odds:closing,observed_at:new Date(now-300000+index*1000).toISOString()});
 const p=pick({americanOdds:entry,priceObservedAt:new Date(now-2400000).toISOString(),...overrides});
 return api.attach([p],[snap(q)])[0];
}
function stored(entry,closing,overrides={}){
 return pick({americanOdds:entry,closingPrice:{bookmaker:'hardrockbet',line_type:'main',americanOdds:closing,observedAt:new Date(now-600000).toISOString(),beatClose:false,advantagePp:0},...overrides});
}

// Implied probability and better-price rules.
assert.ok(Math.abs(api.impliedProbability(+105)-100/205)<1e-12);
assert.ok(Math.abs(api.impliedProbability(-110)-110/210)<1e-12);
assert.ok(Math.abs(api.advantagePp(+105,-110)-(110/210-100/205)*100)<1e-9,'+105 at pick beats -110 close');
assert.equal(api.beatClose(+105,-110),true);
assert.ok(Math.abs(api.advantagePp(-120,-130)-((130/230)-(120/220))*100)<1e-9,'-120 at pick beats -130 close');
assert.equal(api.beatClose(-120,-130),true);
assert.equal(api.beatClose(-130,-120),false);
assert.equal(api.beatClose(-110,-110),false,'equal price is not a win on the close');

// Closing quote must be the last stored Hard Rock main-line quote for the same contract, after pick time and before start.
const base=pick();
const later=quote({american_odds:-120,observed_at:new Date(now-900000).toISOString()});
const latest=quote({american_odds:-130,observed_at:new Date(now-600000).toISOString()});
const afterStart=quote({american_odds:-200,observed_at:new Date(now+3600000).toISOString()});
const alt=quote({american_odds:-200,line_type:'alternate',observed_at:new Date(now-500000).toISOString()});
const otherBook=quote({american_odds:-200,bookmaker:'draftkings',observed_at:new Date(now-500000).toISOString()});
const wrongLine=quote({american_odds:-200,line:20.5,observed_at:new Date(now-500000).toISOString()});
const wrongSide=quote({american_odds:-200,side:'under',observed_at:new Date(now-500000).toISOString()});
const sameTime=quote({american_odds:-200,observed_at:base.priceObservedAt});
const selected=api.closingQuoteForPick(base,[snap(later),snap(latest,[afterStart,alt,otherBook,wrongLine,wrongSide]),snap(sameTime)]);
assert.equal(selected.american_odds,-130,'latest valid pre-start quote wins');
assert.equal(api.closingQuoteForPick(base,[snap(sameTime)]),null,'pick-time quote alone is not a later closing price');
assert.equal(api.closingQuoteForPick(pick({bookmaker:'fanduel'}),[snap(latest)]),null,'only Hard Rock pick prices pair');
assert.equal(api.closingQuoteForPick(pick({line_type:'alternate'}),[snap(latest)]),null,'only main-line pick prices pair');
assert.equal(api.closingQuoteForPick(pick({side:'under',quotedLine:19.5}),[snap(latest)]),null,'wrong side does not pair');
assert.equal(api.closingQuoteForPick(pick({side:'under',quotedLine:19.5}),[snap(quote({side:'under'}))]).american_odds,-110,'under picks pair to under quotes');

// The result stores on the graded pick.
const attached=api.attach([base],[snap(latest)]);
assert.equal(attached[0].closingPrice.bookmaker,'hardrockbet');
assert.equal(attached[0].closingPrice.line_type,'main');
assert.equal(attached[0].closingPrice.americanOdds,-130);
assert.equal(attached[0].closingPrice.observedAt,latest.observed_at);
assert.equal(attached[0].closingPrice.beatClose,true);
assert.ok(attached[0].closingPrice.advantagePp>0);
assert.equal(api.attach([pick({outcome:{status:'pending'}})], [snap(latest)])[0].closingPrice,undefined,'pending picks are not graded');
assert.equal(api.attach([base],[snap(sameTime)])[0].closingPrice,undefined,'no closing price leaves pick unchanged');

// Summary counts: pairs, no closing price, beat share, average advantage, small sample.
const pairRows=[+105,-120,-110].map((entry,i)=>closePick(entry,entry===+105?-110:-130,i));
const unpaired=[pick({outcome:{status:'win'}}),pick({outcome:{status:'loss'},bookmaker:undefined,americanOdds:undefined,priceObservedAt:undefined})];
const report=api.build([...pairRows,...unpaired],now);
const overall=report.sports.NBA.overall;
assert.equal(overall.graded,5);
assert.equal(overall.paired,3);
assert.equal(overall.noClosingPrice,2);
assert.equal(overall.beat,3);
assert.equal(overall.shareBeatPercent,100);
assert.ok(overall.averageAdvantagePp>0);
assert.equal(overall.smallSample,true);
assert.match(overall.display,/Beat close 100% on 3 graded picks with both prices/);
assert.match(overall.display,/average \+/);
assert.match(overall.display,/no closing price: 2/);
assert.match(overall.display,/small sample \(under 30\), not a strong claim/);

// Thirty pairs is not a small sample.
const thirty=Array.from({length:30},(_,i)=>stored(-110,-120,{day:'2026-12-10'}));
const thirtyReport=api.build(thirty,now);
assert.equal(thirtyReport.sports.NBA.overall.paired,30);
assert.equal(thirtyReport.sports.NBA.overall.smallSample,false);
assert.doesNotMatch(thirtyReport.sports.NBA.overall.display,/small sample/i);

// No closing price is never counted as a win or loss on the close.
const noCloseReport=api.build([pick({outcome:{status:'win'}}),pick({outcome:{status:'loss'}})],now);
assert.equal(noCloseReport.sports.NBA.overall.paired,0);
assert.equal(noCloseReport.sports.NBA.overall.beat,0);
assert.equal(noCloseReport.sports.NBA.overall.noClosingPrice,2);
assert.equal(noCloseReport.sports.NBA.overall.shareBeatPercent,null);
assert.equal(noCloseReport.sports.NBA.overall.averageAdvantagePp,null);
assert.match(noCloseReport.sports.NBA.overall.display,/no closing price on 2 graded picks/);
const emptyReport=api.build([],now);
assert.equal(emptyReport.sports.NBA.overall.display,'no graded picks yet');
assert.equal(emptyReport.sports.NFL.overall.display,'no graded picks yet');

// Stored closing values must still be valid Hard Rock main lines after the pick and before start.
for(const bad of [
 pick({closingPrice:{bookmaker:'draftkings',line_type:'main',americanOdds:-120,observedAt:new Date(now-600000).toISOString()}}),
 pick({closingPrice:{bookmaker:'hardrockbet',line_type:'alternate',americanOdds:-120,observedAt:new Date(now-600000).toISOString()}}),
 pick({closingPrice:{bookmaker:'hardrockbet',line_type:'main',americanOdds:-120,observedAt:new Date(now+3600000).toISOString()}}),
 pick({closingPrice:{bookmaker:'hardrockbet',line_type:'main',americanOdds:-120,observedAt:new Date(now-2400000).toISOString()}})
]){
 assert.equal(api.build([bad],now).sports.NBA.overall.paired,0);
}

// Market summary combines aliases such as pr and Points + Rebounds, and sorts by expected market order.
const marketsReport=api.build([
 stored(-110,-120,{market:'pr'}),
 stored(-110,-120,{market:'Points + Rebounds'}),
 stored(-110,+100,{market:'points'}),
 stored(-110,-120,{sport:'NFL',board:'Game top plays',market:'recYards'})
],now);
const pr=marketsReport.sports.NBA.markets.find(entry=>entry.label==='Points + Rebounds');
assert.equal(pr.paired,2);
assert.equal(marketsReport.sports.NBA.markets.find(entry=>entry.label==='Points').paired,1);
assert(marketsReport.sports.NBA.markets.findIndex(entry=>entry.label==='Points')<marketsReport.sports.NBA.markets.findIndex(entry=>entry.label==='Points + Rebounds'));
assert.equal(marketsReport.sports.NFL.overall.paired,1);
assert.equal(marketsReport.sports.NFL.markets.find(entry=>entry.label==='Receiving yards').paired,1);

// Rendering and compact round trip.
const html=api.renderSport(marketsReport,'NBA');
assert.match(html,/NBA closing-price records/);
assert.match(html,/Beat close/);
assert.match(html,/points implied win chance/);
assert.match(html,/small sample/i);
assert.match(api.renderAll(marketsReport),/NFL closing-price records/);
assert.match(api.renderSport(null,'NBA'),/No closing-price records are available/);
const compacted=api.compact(report),hydrated=api.hydrate(JSON.parse(JSON.stringify(compacted)));
assert.equal(hydrated.sports.NBA.overall.paired,3);
assert.equal(hydrated.sports.NBA.overall.noClosingPrice,2);
assert.equal(hydrated.sports.NBA.overall.display,overall.display);
assert.equal(hydrated.sports.NBA.markets[0].display,report.sports.NBA.markets[0].display);

// Page hooks and UI placement.
const analyst=fs.readFileSync('analyst.html','utf8');
assert.match(analyst,/quick_slip\.js/);
const loader=fs.readFileSync('quick_slip.js','utf8');
assert.match(loader,/closing_price_value\.js/);
assert.match(loader,/closing_price_value_ui\.js/);
const ui=fs.readFileSync('closing_price_value_ui.js','utf8');
assert.match(ui,/analyst/);
assert.match(ui,/hit-rate-records/);
const learning=fs.readFileSync('learning.html','utf8');
assert.doesNotMatch(learning,/data-closing-price-value=/);
assert.doesNotMatch(learning,/closing_price_value_ui\.js/);
assert.doesNotMatch(learning,/closing_price_value\.js/);

// Workflow applies stored closing prices to picks and rebuilds the summary artifact.
const update=fs.readFileSync('scripts/update_recommendation_results.cjs','utf8');
assert.match(update,/closingApi\.attach/);
assert.match(update,/closing_price_snapshots/);
const continuous=fs.readFileSync('scripts/update_continuous_learning.cjs','utf8');
assert.match(continuous,/update_closing_price_value\.cjs/);
const workflow=fs.readFileSync('.github/workflows/recommendation-results.yml','utf8');
assert.match(workflow,/node test_closing_price_value\.js/);
assert.match(workflow,/fetch-depth: 0/);

// Published artifact shape and consistency.
const artifact=JSON.parse(fs.readFileSync('data/recommendations/closing_price_value.json','utf8'));
assert.equal(artifact.schema,1);
const published=api.hydrate(artifact);
for(const sport of ['NBA','NFL']){
 const s=published.sports[sport];assert(s.overall);assert(Array.isArray(s.markets));
 const rows=[s.overall,...s.markets];
 for(const entry of rows){
  assert.equal(entry.noClosingPrice,entry.graded-entry.paired);
  if(!entry.graded){assert.equal(entry.display,'no graded picks yet');continue}
  if(!entry.paired){assert.match(entry.display,/no closing price/);continue}
  assert.match(entry.display,/Beat close \d+% on \d+ graded pick/);
  assert.match(entry.display,/points implied win chance/);
  assert.match(entry.display,new RegExp('no closing price: '+entry.noClosingPrice));
  if(entry.paired<30)assert.match(entry.display,/small sample/i);
  else assert.doesNotMatch(entry.display,/small sample/i);
 }
}
console.log('Closing-price value: better-price rules, last pre-start quote, stored pick result, no-closing count, small sample, markets, pages and artifact PASS');
