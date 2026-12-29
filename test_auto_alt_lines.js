'use strict';
const assert=require('node:assert/strict'),alt=require('./js/unpriced-alt-lines'),cards=require('./js/alt-line-cards'),auto=require('./nba_auto_alt_ui'),slip=require('./research_slip'),nba=require('./nba_parlay'),ledger=require('./recommendation_ledger');
const now=Date.parse('2026-11-19T18:00:00Z'),stamp=new Date(now).toISOString(),tip='2026-11-20T01:00:00Z';
const samples=Array.from({length:1000},(_,i)=>i<700?20:10),opts={rating:89,now,sourceUpdatedAt:stamp,startsAt:tip,maxAgeMs:3600000};
let r=alt.overResearch(samples,[19.5,20,19.5],opts);assert.equal(r.status,'research-only');assert.equal(r.lines.length,2);assert.equal(r.lines[0].probability,.7);assert.equal(r.lines[1].pushProbability,.7);assert.equal(r.rating,89);assert.equal(r.confidence.score,89);assert.equal(r.ratingIsProbability,false);assert.equal(r.lines[0].expectedValue,null);assert.equal(r.lines[0].sportsbookAvailable,null);
for(const mutation of [{stale:true},{injuryUnresolved:true},{sourceUpdatedAt:'2026-11-15T00:00:00Z'},{startsAt:'2026-11-18T00:00:00Z'},{sourceUpdatedAt:'2026-11-19 18:00:00'},{minSamples:1001}])assert.equal(alt.overResearch(samples,[19.5],{...opts,...mutation}).status,'unavailable');
for(const values of [[NaN],[Infinity],[-1],Array(1000),Array(1000).fill(null)])assert.equal(alt.overResearch(values,[19.5],opts).status,'unavailable');
for(const thresholds of [[-1],[NaN],[.25],Array(2),[]])assert.equal(alt.overResearch(samples,thresholds,opts).status,'unavailable');
const opposite=alt.overResearch(samples,[19.5],{...opts,side:'under'});assert.equal(opposite.lines[0].direction,'UNDER');assert.equal(opposite.lines[0].probability,.3);
const bins={count:1000,bins:[[10,300],[20,700]]};assert.equal(alt.fromSettlement(bins,[19.5],opts).lines[0].probability,.7);assert.equal(alt.fromSettlement({...bins,bins:[[10,300],[20,699]]},[19.5],opts).status,'unavailable');assert.equal(alt.fromSettlement({...bins,bins:[[10,300],[10,700]]},[19.5],opts).status,'unavailable');
const role={eligible:true,roleStatus:'SUPPORTED',playerId:'p',team:'A',projectedMinutes:32,minutesLow:31,minutesHigh:33,historyGames:8,status:'ACTIVE',holdReasons:[],inputTimes:{games:stamp,injuries:stamp,rosters:stamp}};
const candidate=(i=0)=>({key:'g|p'+i+'|points',name:'Player '+i,gameId:'g',game:{id:'g',home:'B',away:'A',date:tip,status:'STATUS_SCHEDULED'},playerId:'p'+i,team:'A',opponent:'B',market:'points',line:19.5,side:'over',score:89,eligible:true,reviewRequired:false,matchupRating:{score:89,factors:[{label:'Role',points:89,max:100}]},roleEvidence:{...role,playerId:'p'+i},inputTimes:role.inputTimes,samples,outcomeSetId:'batch',matchupGames:8,minutes:32});
const pool=Array.from({length:7},(_,i)=>candidate(i));assert.equal(auto.shortlist(pool).length,3);assert.equal(auto.shortlist([{...candidate(),side:'under'},{...candidate(),score:74}]).length,0);assert.equal(auto.research(candidate(),now).status,'research-only');assert.equal(auto.research({...candidate(),inputTimes:{...role.inputTimes,rosters:'2026-11-01T00:00:00Z'}},now).status,'unavailable');
const competitiveSamples=[...Array(420).fill(20),...Array(180).fill(23),...Array(400).fill(26)];
const existingLines=auto.research(candidate(),now).lines.map(row=>row.line);
const bookLine=[16.5,17.5,18.5,19.5].find(line=>!existingLines.includes(line));
assert(bookLine!==undefined);
const assessed=auto.research(candidate(),now,[bookLine,bookLine,16.2]).lines;
assert.equal(assessed.filter(row=>row.line===bookLine).length,1,'exact book line outside the ladder is evaluated');
assert(!assessed.some(row=>row.line===16.2),'malformed quote cannot hide the card');
const competitive=auto.research({...candidate(),samples:competitiveSamples},now).competitive;
assert.equal(competitive.line,22.5);assert.equal(competitive.frequency,.58);assert.equal(competitive.breakEvenAmerican,-138);
assert.equal(auto.research(candidate(),now).competitive,null,'do not force a line outside the band');
const competitiveMarkup=auto.create({getCandidates:async()=>payload,quickSlip:{},now:()=>now}).render([{...candidate(),samples:competitiveSamples}]);
 assert.match(competitiveMarkup,/data-nba-primary-line>OVER 22.5 points</);
 assert.match(competitiveMarkup,/58.0% simulated at OVER 22.5/);
 assert.match(competitiveMarkup,/Competitive model line · book availability unverified/);
 assert.match(competitiveMarkup,/<option value="22.5" selected>/);
 assert(!competitiveMarkup.includes('ALTERNATE ONLY'));
 assert.match(competitiveMarkup,/Adjusted opponent defense unavailable/,'Missing source evidence must be labeled, not fabricated');
const competing={...candidate(),key:'competitive-same-player',score:80,samples:competitiveSamples};
assert.equal(auto.shortlist([candidate(),competing])[0].key,competing.key,'a qualifying competitive line takes precedence for the same player');
assert.equal(auto.shortlist([{...candidate(),market:'Steals + Blocks',score:100}]).length,0);
assert.equal(auto.shortlist(pool,{game:'other'}).length,0);
assert.equal(auto.shortlist(pool,{market:'assists'}).length,0);
assert.equal(auto.shortlist(pool,{game:'g',market:'points'}).length,3);
assert.equal(auto.shortlist([...pool,{...pool[0],key:'same-player-other-market',market:'assists'}],{allQualified:true}).length,8);
const picks=pool.map(c=>({sport:'NBA',gameId:c.gameId,playerId:c.playerId,player:c.name,team:c.team,opponent:c.opponent,market:c.market,side:'over',line:19.5}));const payload={ready:true,candidates:pool};const five=slip.nbaLegs(picks.slice(0,5),payload),joint=nba.evaluateResearch(five,{now});assert.equal(joint.available,true);assert.equal(joint.jointFrequency,.7);assert.notEqual(joint.jointFrequency,.7**5);assert.equal(nba.evaluateResearch([five[0]],{now}).jointFrequency,.7);assert.equal(slip.nbaLegs(picks.slice(0,6),payload).length,6);
assert.throws(()=>slip.nbaLegs(Array(11).fill(picks[0]),payload));
const under={...picks[0],side:'under',marketKey:pool[0].market};
assert.equal(slip.nbaLegs([under],{ready:true,candidates:[{...pool[0],side:'under'}]})[0].side,'under');
assert.throws(()=>slip.nbaLegs([under],payload));assert.equal(nba.evaluateResearch([five[0],five[0]],{now}).available,false);assert.equal(nba.evaluateResearch(five.map((c,i)=>i?{...c,outcomeSetId:'different'}:c),{now}).available,false);
const base={sport:'NBA',board:'Automatic OVER alternate lines',gameId:'g',playerId:'p',player:'P',market:'points',side:'over',line:19.5,score:89,modelVersion:'v1',startsAt:tip,label:'P OVER 19.5',probability:.7,inputs:{alternateLineResearch:{confidence:r.confidence}}};
let frozen=ledger.capture(null,[base,{...base,line:24.5,label:'P OVER 24.5',probability:.4}],now);
assert.equal(frozen.added,0,'automatic alternate thresholds are research choices, not issued recommendations');
assert.equal(frozen.ledger.picks.length,0);
const historical={...base,id:'historic-alt-1',capturedAt:stamp,day:'2026-11-19',outcome:{status:'pending'}};
const second={...historical,id:'historic-alt-2',line:24.5,label:'P OVER 24.5',probability:.4};
frozen={ledger:{schema:1,picks:[historical,second]}};
frozen=ledger.capture(frozen.ledger,[{...base,score:99,probability:.9}],now+1000);
assert.equal(frozen.added,0);
assert.equal(frozen.ledger.picks[0].probability,.7);
assert.equal(frozen.ledger.picks[0].score,89);
const graded=frozen.ledger.picks.map((p,i)=>({...p,outcome:{status:i?'loss':'win'}})),report=ledger.alternateCalibration(graded);
assert.equal(report.length,2,'archived historical research probabilities remain auditable');
assert.equal(report[0].brier,(.7-1)**2);
assert.equal(report[0].status,'DESCRIPTIVE_UNCALIBRATED');
assert.equal(ledger.activePicks(graded).length,0,'archived alternate menus do not inflate published recommendations');
let added=null;const ui=auto.create({getCandidates:async()=>payload,quickSlip:{add:p=>{added=p}},now:()=>now});const html=ui.render(pool);assert.equal((html.match(/auto-nba-prop/g)||[]).length,3);assert(html.includes('Alternate-line research'));assert(html.includes('ALTERNATE ONLY'));assert.match(html,/data-nba-primary-line>OVER 19.5 points</);assert(html.includes('No competitive model line qualified. Alternate research only.'));assert(html.includes('Unpriced research target'));assert(html.includes('heuristic rating, not win probability'));assert(html.includes('Optional sportsbook odds'));ui.add(pool[0].key).then(ok=>{assert(ok);assert.equal(added.side,'over');assert.equal(added.researchScore,89);assert.equal(added.scenarioRate,.7);assert.equal(added.sportsbookAvailable,null);console.log('Automatic NFL/NBA alternatives: missing prices, strict pushes, stale inputs, confidence/probability separation, top-three cap, 1–10 shared legs and retired threshold capture PASS')}).catch(e=>{console.error(e);process.exitCode=1});

// Matchup-qualified alternate-only cards must be visible without expanding a section.
assert.match(html,/<h3>Alternate-line research · 3<\/h3><article/);
assert.doesNotMatch(html,/<details[^>]*class="nba-alternate-only"/);
const mixed=ui.render([candidate(),{...candidate(1),samples:competitiveSamples}, {...candidate(2),score:79}],{market:'points',allQualified:true});
assert.equal((mixed.match(/class="player auto-nba-prop/g)||[]).length,2);
assert.ok(mixed.indexOf('Player 1')<mixed.indexOf('Player 0'),'Competitive cards remain first');
assert.match(mixed,/<h3>Alternate-line research · 1<\/h3><article/);
assert.doesNotMatch(mixed,/Player 2|<details[^>]*class="nba-alternate-only"/);
const assist={...candidate(3),market:'assists',key:'g|p3|assists',line:7.5,samples:[...Array(508).fill(8),...Array(492).fill(7)],score:97};
const assistMarkup=ui.render([candidate(),assist],{market:'assists',allQualified:true});
assert.equal((assistMarkup.match(/class="player auto-nba-prop/g)||[]).length,1);
assert.match(assistMarkup,/<h3>Alternate-line research · 1<\/h3><article/);
assert.match(assistMarkup,/50.8% simulated at OVER 7.5/);
assert.doesNotMatch(assistMarkup,/Player 0|<details[^>]*class="nba-alternate-only"/);

const listeners={};const nodes=Object.fromEntries(['[data-nba-primary-line]','[data-nba-recent-clears]','[data-nba-lead-frequency]','.auto-alt-evidence > p'].map(k=>[k,{textContent:'',innerHTML:''}]));
 const actual={...candidate(),samples:competitiveSamples,position:'PF',roleEvidence:{...candidate().roleEvidence,attempts:{fga:17,freeThrows:4},observedHistory:[{points:25},{points:22},{points:18},{points:26},{points:20}]},matchupEvidence:[{market:'points',position:'PF',opponent:'B',allowed:28,leagueAverage:24,defenseRank:{rank:27,total:30,tied:1,games:10},scheduleAdjustedAllowed:27.1,scheduleAdjustedLeagueAverage:24.8,shrunkNormalizedAllowed:26.5,shrinkage:10/18}],forecast:23.1,median:23};
 const article={dataset:{autoKey:actual.key},querySelector:k=>nodes[k]};
 const fakeDoc={addEventListener:(k,fn)=>{listeners[k]=fn},querySelectorAll:k=>k==='.auto-nba-prop'?[article]:[]};
 const interactive=auto.create({getCandidates:async()=>({ready:true,candidates:[actual]}),quickSlip:{},document:fakeDoc,now:()=>now});
 const actualMarkup=interactive.render([actual],{limit:1});
 assert.match(actualMarkup,/BEST SINGLE/);assert.match(actualMarkup,/data-nba-score-factors/);assert.match(actualMarkup,/<span>Role<\/span><strong>89\/100<\/strong>/);assert.match(actualMarkup,/B: 26\.5 allowed vs 24\.8 league reference per 100 possessions and 48 position minutes/);assert.match(actualMarkup,/56% weight on this opponent sample/);assert(!actualMarkup.includes('Defensive rank'));assert(!actualMarkup.includes('B allows 28.0'));assert.match(actualMarkup,/Recent clears 2\/5 at OVER 22.5/);assert.match(actualMarkup,/17.0 projected FGA/);
 listeners.change({target:{dataset:{autoLine:actual.key},value:'19.5'}});
 assert.equal(nodes['[data-nba-primary-line]'].textContent,'OVER 19.5 points');assert.match(nodes['[data-nba-recent-clears]'].textContent,/Recent clears 4\/5 at OVER 19.5/);
 assert.match(nodes['[data-nba-lead-frequency]'].textContent,/100.0% simulated at OVER 19.5/);
 console.log('NFL-style NBA card keeps selected line, real recent clears, and simulation frequency synchronized PASS');

{const rank=require('./nba_matchup_discovery.js').defenseRank,rows=v=>Array.from({length:5},()=>({values:{PG:{assists:v}},scheduleAdjusted:{PG:{assists:v}}}));const d=new Map([['A',rows(4)],['B',rows(8)],['C',rows(8)],['D',rows(2).slice(0,4)]]);assert.deepEqual(rank(d,'B','PG','assists'),{rank:2,total:3,tied:2,games:5});assert.equal(rank(d,'D','PG','assists'),null);}

// Exact main-line value gating, including action revalidation after price changes.
(async()=>{
 let q={line:22.5,line_type:'main',american_odds:-150,display_selection:'OVER 22.5'},added=0;
 const main=auto.create({getCandidates:async()=>({ready:true,candidates:[actual]}),quickSlip:{add:()=>added++},now:()=>now,getMainQuote:()=>q,getLiveQuote:()=>q,reviewLiveQuote:(_c,_line,exact,quote)=>{const p=exact.probability,be=quote.american_odds>0?100/(100+quote.american_odds):-quote.american_odds/(100-quote.american_odds);return {estimatedEv:p/be-1,probabilityEdge:p-be}}});
 assert.match(main.render([actual]),/PASS · non-positive estimated value/);assert.equal(await main.add(actual.key),false);
 q={...q,american_odds:-110};assert.match(main.render([actual]),/PRICE-SCREENED RESEARCH/);assert.equal(await main.add(actual.key),true);assert.equal(added,1);
 q={...q,american_odds:-150};assert.equal(await main.add(actual.key),false,'changed price must not add old selection');
 const lower={...actual,key:'lower-score',playerId:'lower',name:'Lower score positive price',score:80,roleEvidence:{...actual.roleEvidence,playerId:'lower'}};
 const ranked=auto.create({getCandidates:async()=>({ready:true,candidates:[actual,lower]}),quickSlip:{},now:()=>now,getMainQuote:c=>({...q,american_odds:c.key===lower.key?-110:-150}),reviewLiveQuote:(_c,_line,exact,quote)=>{const p=exact.probability,be=-quote.american_odds/(100-quote.american_odds);return {estimatedEv:p/be-1,probabilityEdge:p-be}}});
 const rankedMarkup=ranked.render([actual,lower],{limit:1});assert.match(rankedMarkup,/Lower score positive price/);assert.doesNotMatch(rankedMarkup,/Player 0/,'ranking must not discard a lower-score positive quote in favor of a negative one');
 q=null;assert.match(main.render([actual]),/HOLD · main quote unavailable/);assert.equal(await main.add(actual.key),false);
 console.log('NBA exact-main-line negative EV, changed price and missing quote gates PASS');
})().catch(e=>{console.error(e);process.exitCode=1});

// The standalone NBA Game Analyzer must use the same exact-line value decision.
{
 const html=require('node:fs').readFileSync('nba.html','utf8'),vm=require('node:vm');
 const start=html.indexOf('function nbaAnalyzerMainRow('),end=html.indexOf('let nbaAnalyzerOddsAttempt',start);
 let quote={line:22.5,line_type:'main',american_odds:-150},result={estimatedEv:-.04,probabilityEdge:-.02};
 const context=vm.createContext({nbaMainQuote:()=>quote,CookNBAPropLines:{evaluateSide:()=>({available:true,winFrequency:.58,pushFrequency:0,lossFrequency:.42})},nbaPrivateValue:(_r,line,exact,q)=>{assert.equal(line,q.line);assert.equal(exact.probability,.58);return result}});
 vm.runInContext(html.slice(start,end),context);const review=()=>vm.runInContext("nbaAnalyzerMainRow({samples:[],side:'over'})",context);
 assert.equal(review().priceScreened,false);assert.match(review().verdict,/PASS/);
 result={estimatedEv:.1,probabilityEdge:.05};assert.equal(review().priceScreened,true);assert.match(review().verdict,/uncalibrated/);
 quote=null;assert.equal(review().priceScreened,false);assert.match(review().verdict,/HOLD/);
 console.log('NBA Game Analyzer exact-price classification PASS');
}
