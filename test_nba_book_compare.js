'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs');
const api=require('./nba_book_compare.js');
const example={name:'Sample Guard',market:'assists',line:8.5,forecast:10.4,
 samples:[...Array(70).fill(11),...Array(10).fill(9.5),...Array(20).fill(7)]};
const result=api.compare({line:'9.5',odds:'-110',samples:example.samples,projection:example.forecast,recommendedLine:example.line});
assert.equal(result.status,'compared');
assert.equal(result.win,.7);
assert.equal(result.push,.1);
assert(Math.abs(result.loss-.2)<1e-10);
assert.match(result.text,/OVER 9.5/);
assert.match(result.text,/Model projection 10.4/);
assert.match(result.text,/70.0% simulated OVER clears/);
assert.match(result.text,/10.0% pushes/);
assert.match(result.text,/77.8%/);
assert.match(result.text,/52.4%/);
assert.match(result.text,/original suggested OVER 8.5 is unchanged/);
assert.match(result.text,/not proof of positive EV/);
assert.equal(api.compare({line:'',odds:''}).status,'awaiting');
assert.equal(api.compare({line:'0',odds:'-110'}).status,'invalid');
assert.equal(api.compare({line:'9.25',odds:'-110'}).status,'invalid');
assert.equal(api.compare({line:'9.5',odds:'-90'}).status,'invalid');
assert.equal(api.compare({line:'9.5',odds:'abc'}).status,'invalid');
assert.equal(api.compare({line:'9.5',odds:''}).status,'unpriced');
assert.match(api.compare({line:'10.5',odds:'+150',projection:11}).text,/40.0%/);
const under=api.compare({line:'9.5',odds:'-110',samples:example.samples,projection:example.forecast,recommendedLine:example.line,side:'under'});
assert.equal(under.status,'compared');assert.equal(under.win,.2);assert.equal(under.push,.1);
assert.match(under.text,/Book UNDER 9.5/);assert.match(under.text,/20.0% simulated UNDER clears/);
const underWidget=api.create();assert.match(underWidget.render({...example,side:'under'}),/Hard Rock UNDER line/);
const unverified=api.compare({line:'9.5',odds:'-110',samples:[4,10,11],projection:10});
assert.match(unverified.text,/distribution is unavailable/);
assert(!/simulated OVER clears/.test(unverified.text),'small samples must not produce claimed simulations');
let onInput=null;const doc={addEventListener:(name,fn)=>{if(name==='input')onInput=fn}};
const widget=api.create({document:doc});
const markup=widget.render({...example,name:'<img src=x>'},{expanded:true});
assert.match(markup,/Optional sportsbook comparison/);
assert.match(markup,/data-nba-book-input="line"/);
assert.match(markup,/data-nba-book-input="odds"/);
assert.match(markup,/How this comparison works/);
assert.match(markup,/ open/);
assert(!markup.includes('<img src=x>'),'player names are escaped in HTML');
const id=/data-nba-book-card="([^"]+)"/.exec(markup)[1];
const output={textContent:''};
const panel={dataset:{nbaBookCard:id},querySelector:selector=>selector.includes('="line"')?{value:'9.5'}:selector.includes('="odds"')?{value:'-110'}:output};
const target={dataset:{nbaBookInput:'line'},closest:()=>panel};
assert.equal(typeof onInput,'function');
onInput({target});
assert.match(output.textContent,/70.0% simulated OVER clears/);
assert.match(output.textContent,/52.4%/);
const nba=fs.readFileSync('nba.html','utf8'),auto=fs.readFileSync('nba_auto_alt_ui.js','utf8');
assert(nba.includes('nba_book_compare.js'),'comparison script must load in NBA Edition');
assert(nba.indexOf('nba_book_compare.js')<nba.indexOf('nba_auto_alt_ui.js'),'comparison loads before recommendations');
for(const context of ['nba-best-single','nba-top-three','nba-ticket','nba-slate-legacy']){
 assert(nba.includes("context:'"+context+"'"),'All current NBA recommendation surfaces must expose comparison: '+context);
}
assert(nba.includes('bookComparison:nbaBookComparison'),'automatic Best Props must receive shared comparison');
assert(auto.includes("context:'nba-auto'"),'automatic NBA Best Props must show book comparison');
assert(!nba.includes("First basket scorer</h3>'+nbaBookComparison"),'First Basket is not a stat OVER market');
console.log('NBA sportsbook comparison: line, odds, pushes, unpriced/malformed input, safe DOM updates, and all recommendation surfaces PASS');

 // Price comparison retains only the marginal distribution. Exact settlement
 // must agree with direct counts at every tested line, including pushes.
 const deep=Array.from({length:100000},(_,i)=>(i*17%61)/2);
 const summary=api.summarizeSamples(deep);
 assert.equal(summary.count,100000);assert.equal(summary.entries.length,61);
 for(const side of ['over','under'])for(const line of ['0.5','8','8.5','15','30','31']){
  const input={line,odds:'-110',oppositeOdds:'-120',side};
  const fromArray=api.compare({...input,samples:deep}),compressed=api.compare({...input,outcomeSummary:summary});
  assert.deepEqual(compressed,fromArray);
  assert.equal(compressed.win,deep.filter(x=>side==='over'?x>Number(line):x<Number(line)).length/deep.length);
  assert.equal(compressed.push,deep.filter(x=>x===Number(line)).length/deep.length);
 }
 assert.equal(api.summarizeSamples(Array(100).fill(NaN)),null);
 assert.equal(api.summarizeSamples(new Array(100)),null);
 assert.equal(api.compare({line:'8',odds:'-110',outcomeSummary:{count:100,entries:[[8,99]]}}).win,null);
 assert.equal(api.compare({line:'8',odds:'-110',outcomeSummary:{count:100,entries:[[8,50],[8,50]]}}).win,null);
 console.log('NBA compact price-card outcome summaries: 100k exact settlement parity and invalid data safeguards PASS');

 // Exact book-anchored alternatives, not the unanchored conventional ladder.
 const bookSamples=[...Array(500).fill(33),...Array(260).fill(28),...Array(240).fill(21)];
 const request={market:'pa',score:86,eligible:true,side:'over',line:'30.5',samples:bookSamples};
 const alt=api.anchoredAlternate(request);
 assert.equal(alt.status,'alternative');assert.equal(alt.line,27.5);assert.equal(alt.frequency,.76);assert.equal(alt.baseFrequency,.5);
 assert.equal(alt.offered,false);assert.equal(alt.calibrated,false);assert.match(alt.text,/own price/);
 assert.deepEqual(api.anchoredAlternate({...request,samples:[],outcomeSummary:api.summarizeSamples(bookSamples)}),alt);
 assert.equal(api.anchoredAlternate({...request,line:'30'}).line,27.5);
 assert.equal(api.anchoredAlternate({...request,line:'27.5'}).status,'already_meets');
 assert.equal(api.anchoredAlternate({...request,samples:Array(1000).fill(16)}).status,'no_close_alternative');
 assert.equal(api.anchoredAlternate({...request,score:79}).status,'ineligible');
 assert.equal(api.anchoredAlternate({...request,eligible:false}).status,'ineligible');
 assert.equal(api.anchoredAlternate({...request,reviewRequired:true}).status,'ineligible');
 assert.equal(api.anchoredAlternate({...request,market:'threes'}).status,'ineligible');
 assert.equal(api.anchoredAlternate({...request,side:'under'}).status,'ineligible');
 assert.equal(api.anchoredAlternate({...request,samples:Array(999).fill(30)}).status,'unavailable');
 assert.equal(api.anchoredAlternate({...request,line:'30.25'}).status,'awaiting');
 const tight=api.anchoredAlternate({...request,market:'assists',line:'5.5',samples:[...Array(500).fill(7),...Array(260).fill(4),...Array(240).fill(2)]});
 assert.equal(tight.status,'no_close_alternative','Must not drop from 5.5 to 3.5 beyond the relative limit');
 const markup2=widget.render({...request,name:'Sample Player',line:29.5,forecast:31});
 assert.match(markup2,/Hard Rock OVER line/);assert.match(markup2,/data-nba-book-alternate/);
 const id2=/data-nba-book-card="([^"]+)"/.exec(markup2)[1];
 const alternativeOutput={textContent:''},comparisonOutput={textContent:''};
 const panel2={dataset:{nbaBookCard:id2},querySelector:selector=>selector.includes('="line"')?{value:'30.5'}:selector.includes('="odds"')||selector.includes('="oppositeOdds"')?{value:''}:selector==='[data-nba-book-alternate]'?alternativeOutput:comparisonOutput};
 onInput({target:{dataset:{nbaBookInput:'line'},closest:()=>panel2}});
 assert.match(alternativeOutput.textContent,/OVER 27.5/);assert.match(comparisonOutput.textContent,/original suggested OVER 29.5 is unchanged/);
 console.log('NBA book-anchored alternatives: exact closest line, reduction bound, eligibility, independent original line and unpriced DOM update PASS');

 // Retain a supported original suggestion before searching for another.
 const originalSamples=[...Array(700).fill(33),...Array(60).fill(30),...Array(240).fill(21)];
 const keep=api.anchoredAlternate({...request,recommendedLine:29.5,samples:originalSamples});
 assert.equal(keep.status,'keep_original');assert.equal(keep.line,29.5);assert.equal(keep.frequency,.76);assert.equal(keep.baseFrequency,.7);
 assert.match(keep.text,/no need to lower it further/);assert.equal(keep.offered,false);assert.equal(keep.calibrated,false);
 // A small probability improvement is sufficient for an already-supported original.
 const smallGain=api.anchoredAlternate({...request,recommendedLine:29.5,samples:[...Array(730).fill(33),...Array(20).fill(30),...Array(250).fill(21)]});
 assert.equal(smallGain.status,'keep_original');assert.equal(smallGain.line,29.5);assert.ok(smallGain.improvement<.05);
 // If original doesn't meet target, fall back to the closest qualifying lower line.
 assert.equal(api.anchoredAlternate({...request,recommendedLine:29.5}).line,27.5);
 // Never preserve a wildly low original or a harder-than-book original.
 assert.equal(api.anchoredAlternate({...request,recommendedLine:15.5}).line,27.5);
 assert.equal(api.anchoredAlternate({...request,recommendedLine:31.5}).line,27.5);
 assert.equal(api.anchoredAlternate({...request,recommendedLine:30.5}).line,27.5);
 assert.equal(api.anchoredAlternate({...request,recommendedLine:29.5,score:79,samples:originalSamples}).status,'ineligible');
 const keptMarkup=widget.render({...request,samples:originalSamples,line:29.5,forecast:32.4});
 const keptId=/data-nba-book-card="([^"]+)"/.exec(keptMarkup)[1];
 const keptPanel={...panel2,dataset:{nbaBookCard:keptId}};
 onInput({target:{dataset:{nbaBookInput:'line'},closest:()=>keptPanel}});
 assert.match(alternativeOutput.textContent,/Keep the original suggested OVER 29.5/);
 console.log('NBA original-line priority: keep supported 29.5, avoid needless reductions, preserve bounded fallback and eligibility PASS');

assert.match(api.compare({line:'30.5',projection:16,samples:Array(1000).fill(16)}).text,/Large model-to-book discrepancy/);
assert(!api.compare({line:'30.5',projection:32.4,samples:Array(1000).fill(32)}).text.includes('Large model-to-book discrepancy'));
