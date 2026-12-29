'use strict';
const assert=require('node:assert/strict');
const api=require('./propline_private_client'),ui=require('./nba_auto_alt_ui');
const now=Date.parse('2026-12-22T19:00:00Z'),stamp=new Date(now).toISOString(),tip='2026-12-23T01:00:00Z';
const quote={line_type:'main',bookmaker:'hardrockbet',game_id:'g',player_id:'p',market:'points',side:'over',line:29.5,american_odds:-110,display_selection:'Over 29.5',observed_at:stamp,commence_time:tip};
const c={key:'g|p|points',gameId:'g',playerId:'p',name:'Test Player',team:'A',opponent:'B',game:{away:'A',home:'B',date:tip},market:'points',side:'over',score:89,eligible:true,reviewRequired:false,line:19.5,samples:[...Array(550).fill(30),...Array(450).fill(29)],inputTimes:{games:stamp,injuries:stamp,rosters:stamp},roleEvidence:{historyGames:8},reason:'Supported matchup',matchupRating:{score:89,factors:[{label:'Opponent weakness',points:25.1395,max:35},{label:'Player exploitation ability',points:30,max:30},{label:'Minutes and opportunities',points:19.7317,max:20},{label:'Game context',points:14.925,max:15}]},matchupEvidence:[{market:'points',opponent:'B',position:'PG',allowed:48.3,leagueAverage:35.4,defenseRank:{rank:30,total:30,tied:1,games:10},scheduleAdjustedAllowed:27.4,scheduleAdjustedLeagueAverage:24.1,shrunkNormalizedAllowed:26.3,shrinkage:10/18}]};
assert.equal(api.mainNBAQuote(c,[{...quote,line_type:'alternate'}],now),null);
assert.equal(api.mainNBAQuote(c,[{...quote,line_type:'milestone'}],now),null);
assert.equal(api.mainNBAQuote(c,[quote,{...quote,line:30.5}],now),null);
assert.equal(api.mainNBAQuote(c,[quote,{...quote,american_odds:-115}],now),null);
assert.equal(api.mainNBAQuote(c,[{...quote,observed_at:'2026-12-22T18:00:00Z'}],now),null);
assert.equal(api.mainNBAQuote(c,[quote],now).line,29.5);
assert.equal(api.mainNBAQuoteState(c,[],now).status,'missing');
assert.equal(api.mainNBAQuoteState(c,[{...quote,line_type:'alternate'}],now).status,'missing');
assert.deepEqual(api.mainNBAQuoteState(c,[{...quote,observed_at:'2026-12-22T18:00:00Z'}],now),{status:'stale',ageMinutes:60});
assert.equal(api.mainNBAQuoteState(c,[quote],now).status,'fresh');
assert.equal(api.mainNBAQuoteState(c,[quote,{...quote,line:30.5}],now).status,'ambiguous');
const nfl={market:'recYards',side:'under',p:{player:'Test Player'}},nq={...quote,player_name:'Test Player',market:'rec_yds',side:'Under',line:56.5};
assert.equal(api.mainNFLQuote(nfl,[nq],now).line,56.5);
assert.equal(api.mainNFLQuote(nfl,[{...nq,line_type:'alternate'}],now),null);
assert.equal(api.mainNFLQuote(nfl,[nq,{...nq,line:57.5}],now),null);
assert.equal(api.mainNFLQuoteState(nfl,[],now).status,'missing');
assert.equal(api.mainNFLQuoteState(nfl,[{...nq,observed_at:'2026-12-22T18:00:00Z'}],now).ageMinutes,60);
assert.equal(api.mainNFLQuoteState(nfl,[nq],now).status,'fresh');
let current=null,currentState={status:'missing'},added=[];
const factors=['Opponent weakness','25.1/35','Player exploitation ability','30/30','Minutes and opportunities','19.7/20','Game context','14.9/15'];
const assertResearchOnly=html=>{assert.doesNotMatch(html,/data-nba-score-rank/);assert.match(html,/data-nba-research-score="89"/);assert.match(html,/89<small>\/100 research score<\/small>/);assert.doesNotMatch(html,/class="bar"/);assert.match(html,/Unpriced · not ranked/);assert.match(html,/data-nba-score-factors/);for(const text of factors)assert(html.includes(text),text);assert.match(html,/B: 26\.3 allowed vs 24\.1 league reference per 100 possessions and 48 position minutes/);assert.match(html,/56% weight on this opponent sample/);assert(!html.includes('Defensive rank'));assert(!html.includes('allows 48.3'));};
const view=ui.create({now:()=>now,getCandidates:async()=>({ready:true,candidates:[c]}),quickSlip:{add:x=>added.push(x)},getMainQuote:()=>current,getMainQuoteState:()=>currentState,getLiveQuote:(_,line)=>current?.line===line?current:null,reviewLiveQuote:(candidate,line,exact,q)=>require('./prop_value').evaluate({matchupScore:candidate.score,minScore:80,forecast:{signature:candidate.key+'|'+line,winProbability:exact.probability,pushProbability:exact.pushProbability},quote:{...q,signature:candidate.key+'|'+line},now})});
(async()=>{
 let html=view.render([c]);assert.match(html,/No matching Hard Rock main line for this pick right now\. This pick cannot be added yet\./);assert.match(html,/data-auto-main-note/);assert.doesNotMatch(html,/19\.5|29\.5|Alternate line|simulated at|out of date/);assert.match(html,/data-auto-add="[^"]+" disabled/);assert.equal(await view.add(c.key),false);assertResearchOnly(html);
 currentState={status:'signed_out'};html=view.render([c]);assert.match(html,/Sign in to see saved Hard Rock prices\./);assert.match(html,/Hard Rock prices need a signed-in session\. Sign in to check the price and add this pick\./);assert.match(html,/data-auto-add="[^"]+" disabled/);assert.equal(await view.add(c.key),false);assertResearchOnly(html);
 currentState={status:'stale',ageMinutes:22};html=view.render([c]);assert.match(html,/Saved Hard Rock price is 22 minutes old\./);assert.match(html,/The saved Hard Rock price is 22 minutes old, so it is out of date\. This pick cannot be added yet\./);assert.match(html,/data-auto-add="[^"]+" disabled/);assert.equal(await view.add(c.key),false);assertResearchOnly(html);
 currentState={status:'ambiguous'};html=view.render([c]);assert.match(html,/No single matching Hard Rock main line\./);assert.match(html,/More than one Hard Rock main line matched this pick/);assert.equal(await view.add(c.key),false);assertResearchOnly(html);
 currentState={status:'fresh'};current=quote;html=view.render([c]);assert.match(html,/OVER 29\.5 points/);assert.match(html,/55\.0% simulated at OVER 29\.5/);assert.doesNotMatch(html,/19\.5|Alternate line/);assert.match(html,/data-nba-score-rank="89"/);assert.match(html,/89<small>\/100 matchup rank<\/small>/);assert.match(html,/data-nba-score-factors/);for(const text of factors)assert(html.includes(text),text);assert.match(html,/B: 26\.3 allowed vs 24\.1 league reference per 100 possessions and 48 position minutes/);assert.match(html,/56% weight on this opponent sample/);assert(!html.includes('NO CONFIRMED MAIN LINE'));assert(!html.includes('Defensive rank'));assert(!html.includes('allows 48.3'));assert.equal(await view.add(c.key),true);assert.equal(added[0].line,29.5);
 current={...quote,american_odds:-150};html=view.render([c]);assert.match(html,/PASS · non-positive estimated value/);assert.equal(await view.add(c.key),false);assert.equal(added.length,1);
 current={...quote,line:30.5};assert.equal(await view.add(c.key),false,'do not silently add a moved main line');
 current=null;currentState={status:'missing'};html=view.render([c]);assert.doesNotMatch(html,/29\.5|30\.5/);assert.equal(await view.add(c.key),false);assertResearchOnly(html);
 assert.equal(ui.shortlist([{...c,score:79}],{mainOnly:true}).length,0);
 console.log('Strict Hard Rock main quote identity, freshness, ambiguity, missing/moved line and exact simulation tests passed');
})().catch(e=>{console.error(e);process.exitCode=1});

// A valid matchup must reach the exact main quote even if the independent
// historical ladder cannot find any available conventional alternate.
{
 const gf=require('./nba_game_first'),lines=require('./nba_prop_lines'),parlay=require('./nba_parlay');
 const role={playerId:'p',team:'A',eligible:true,roleStatus:'SUPPORTED',status:'ACTIVE',historyGames:8,projectedMinutes:30,minutesLow:28,minutesHigh:32,holdReasons:[],selectionSamples:{points:[0,0,0,0,0]},sampleKind:'role_adjusted_history'};
 const row={...c,mainResearch:true,game:{...c.game,id:'g',status:'STATUS_SCHEDULED'},roleEvidence:role,matchupRating:{score:89,side:'over'},matchupGames:5,forecast:30,matchupBoost:1};
 assert.equal(lines.select({market:'points',samples:role.selectionSamples.points}).available,false);
 assert.equal(gf.candidate({...row,mainResearch:false}),null);
 const research=gf.candidate(row,[],{},{mainOnly:true});
 assert(research);assert.equal(research.line,null);assert.equal(research.probability,null);assert.equal(research.score,89);
 assert.equal(gf.candidate(row),null,'main-only research may not enter legacy alternate selection');
 assert.equal(gf.candidate({...row,matchupRating:{score:79}},[],{},{mainOnly:true}),null);
 assert.equal(gf.candidate({...row,roleEvidence:{...role,historyGames:4}},[],{},{mainOnly:true}),null);
 assert.equal(parlay.evaluateLeg(research,{now}).available,false);
 assert.equal(parlay.evaluateLeg({...research,line:29.5},{now}).winFrequency,.55);
 assert.equal(parlay.draftLineIssue('points',29.5,.55),null);
 assert(parlay.draftLineIssue('points',29.5,.45));
 assert(parlay.draftLineIssue('points',29.5,.61));
 const under=gf.candidate({...row,side:'under',matchupRating:{score:89,side:'under',method:'matchup_first_under_v1'}},[],{},{mainOnly:true});
 assert(under);assert.equal(parlay.evaluateLeg({...under,line:29.5},{now}).winFrequency,.45);
 assert.equal(gf.candidate({...row,side:'under',matchupRating:{score:89,side:'under'}},[],{},{mainOnly:true}),null);
 const board=gf.build([row],{mainOnly:true});assert.equal(board.qualifying.length,1);assert.equal(board.picks.length,0);
 console.log('NBA main-only discovery without alternate ladder, exact settlement, role and score gates passed');
}
