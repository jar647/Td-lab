'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'nba.html'),'utf8');
const script=source.match(/<script>([\s\S]*?)<\/script>/)[1];
const clock=Date.parse('2026-11-18T17:00:00Z'),stamp=new Date(clock).toISOString();
class TestDate extends Date{constructor(...args){super(...(args.length?args:[clock]))}static now(){return clock}}
const elements=new Map();
function element(id){
 if(!elements.has(id))elements.set(id,{id,value:'',disabled:false,open:false,_html:'',_text:'',
  get innerHTML(){return this._html},set innerHTML(value){this._html=String(value);this._text=''},
  get textContent(){return this._text},set textContent(value){this._text=String(value);this._html=''},
  append(child){elements.set(child.id,child);this.innerHTML+=child.innerHTML},
  scrollIntoView(){this.scrolled=true},querySelector(){return null},querySelectorAll(){return []}});
 return elements.get(id);
}
const saved=[],context={document:{getElementById:element,createElement:()=>element('created-'+elements.size)},
 CookNBAPropLines:require('./nba_prop_lines'),fetch:async()=>({ok:false}),console,Date:TestDate,setTimeout,clearTimeout,Math,Number,String,Object,Array,Set,Map,JSON,Promise,Intl,
 CookItUpQuickSlip:{add:pick=>saved.push(pick)}};
vm.createContext(context);vm.runInContext(script,context);
const evaluate=code=>vm.runInContext(code,context),plain=value=>JSON.parse(JSON.stringify(value));
const fixture=(id,date)=>({id,home:'Home',away:'Away',date,status:'STATUS_SCHEDULED'});
const early=fixture('early','2026-11-18T23:00:00Z'),late=fixture('late','2026-11-19T02:00:00Z');
const old={key:'late|player|rebounds',game:late,gameId:'late',playerId:'player',name:'Player',team:'Home',opponent:'Away',market:'rebounds',side:'over',score:90,line:9.5,probability:.91,matchupBoost:.1,matchupGames:10,reason:'OLD evidence'};

(async()=>{
 // Let unrelated startup requests settle before injecting the current board.
 await new Promise(resolve=>setImmediate(resolve));
 context.old=old;context.early=early;context.late=late;
 context.payload={feed:{generated_at:stamp,games:[late,early]},rosters:{generated_at:stamp,teams:{Home:['player']}},injuries:{generated_at:stamp,status:'ok',injuries:[]},context:null};
 evaluate('games=[late,early];historicalGames=payload.feed.games;generatedAt=payload.feed.generated_at;rosterData=payload.rosters;injuryData=payload.injuries;nbaGameContext=null;');

 // A prior qualifying board cannot survive a failed current source check.
 let analyzed=0;
 context.CookNBAMatchups={position:require('./nba_matchup_discovery').position,analyze:()=>{analyzed++;return {ready:true,candidates:[{...old,researchScore:90}],weaknesses:[],topThree:[]}}};
 evaluate('nbaSelectionController={refreshInputs:async()=>({ready:false,reason:"Required injury refresh failed"})}');
 element('slate-results').innerHTML='<article>OLD 90/100 candidate</article>';
 await evaluate('scanNBAMatchups()');
 assert.equal(analyzed,0,'A failed refresh must stop before reading previously qualifying globals');
 assert.match(element('slate-results').textContent,/UNAVAILABLE.*Required injury refresh failed/);
 assert.equal(element('slate-results').innerHTML,'','The stale card is removed when the scan fails closed');
 assert.equal(element('scan-slate').disabled,false);

 // Source revisions during the yielded scan invalidate the in-flight board.
 evaluate('nbaSelectionController={refreshInputs:async()=>({ready:true})}');
 context.setTimeout=callback=>{evaluate('injuryData={...injuryData,generated_at:"2026-11-18T17:00:01Z"}');return setTimeout(callback,0)};
 await evaluate('scanNBAMatchups()');context.setTimeout=setTimeout;
 assert.equal(analyzed,0,'Changed availability must prevent the old analysis from being published');
 assert.match(element('slate-results').textContent,/UNAVAILABLE.*availability changed during analysis/);

 // A fully audited empty slate may be PASS; incomplete simulation counts may not.
 const verification={ready:true,candidates:[],held:[{gameId:'early',reason:'No supported matchups'}],diagnostics:{gamesAnalyzed:2,modelRows:100,eligibleRows:0,ratedRows:0,qualifiedRows:0,modelUnavailableGames:0}};
 context.verification=verification;context.PropShopNBAAutoAlt={shortlist:()=>[]};
 evaluate('nbaAutoAltView={render:()=>""};nbaSelectionController={refreshInputs:async()=>({ready:true}),getCandidates:async()=>verification}');
 await evaluate('scanNBAMatchups()');
 assert.match(element('nba-board-audit').innerHTML,/Audit: 2\/2 games/);
 assert.match(element('slate-results').innerHTML,/PASS · No supported OVER or UNDER clears all current model requirements/);
 context.verification={...verification,diagnostics:{...verification.diagnostics,gamesAnalyzed:1}};
 await evaluate('scanNBAMatchups()');
 assert.match(element('slate-results').innerHTML,/INCOMPLETE CHECK/);
 assert(!element('slate-results').innerHTML.includes('PASS · No supported OVER or UNDER clears all'),'Never turn an incomplete scan into a clean PASS');

 // The page starts in All qualifying props, including multiple markets for one player.
 assert.match(source,/<select id="nba-prop-view"><option value="all" selected>All qualifying props<\/option>/);
 context.PropShopNBAAutoAlt=require('./nba_auto_alt_ui');
 context.boardRows=['points','rebounds','assists','pr','pa'].map((market,i)=>({...old,key:'late|player|'+market,market,score:90-i,eligible:true}));
 context.boardRows.push({...old,key:'late|player|pra',market:'pra',score:79,eligible:true});
 evaluate('nbaBoardCandidates=boardRows;nbaAutoAltView={render:rows=>rows.map(r=>r.key).join(",")}');
 element('nba-prop-view').value='all';element('nba-prop-game-filter').value='all';
 evaluate('renderNBAPropBoard()');assert.match(element('nba-board-rule').textContent,/5 shown of 5 qualifying props/);
 element('nba-prop-view').value='best';evaluate('renderNBAPropBoard()');assert.match(element('nba-board-rule').textContent,/1 shown of 5 qualifying props/);
 element('nba-prop-view').value='all';evaluate('renderNBAPropBoard()');assert.match(element('nba-board-rule').textContent,/5 shown of 5 qualifying props/);

 // Refreshing fixtures preserves identity even when the option index changes.
 context.payload={...context.payload,feed:{generated_at:stamp,games:[late,
  fixture('tomorrow','2026-11-19T05:00:00Z'),early,
  fixture('previousETday','2026-11-18T04:59:00Z'),fixture('lateETtoday','2026-11-19T04:59:00Z'),
  fixture('invalid','invalid-date')]}};
 element('games').value='0';
 evaluate('nbaMatchupCache.set("old",{});nbaGameFirstCache.set("old",{});updateNBASelectionInputs(payload)');
 assert.deepEqual(plain(evaluate('games.map(g=>g.id)')),['early','late','lateETtoday']);
 assert.equal(element('games').value,'1','The selected late game retains its identity after chronological sorting');
 assert.equal(evaluate('games[Number($("games").value)].id'),'late');
 assert.equal(evaluate('nbaMatchupCache.size+nbaGameFirstCache.size'),0);
 assert.match(element('status').textContent,/3 games today \(Eastern Time\)/);
 element('games').value='';evaluate('updateNBASelectionInputs(payload)');assert.equal(element('games').value,'','An unselected board does not silently choose a matchup');

 // Quick Slip must save the newly verified exact line and outcome frequency.
 const refreshed={...old,line:11.5,samples:[...Array(72).fill(12),...Array(28).fill(11)],probability:.72,reason:'FRESH source evidence',matchupBoost:.08};
 context.refreshed=refreshed;context.currentMain={line:11.5,line_type:'main',american_odds:-110,opposite_american_odds:110,opposite_observed_at:stamp,bookmaker:'hardrockbet',observed_at:stamp,commence_time:late.date};
 context.window={PropShopValue:{evaluate:args=>require('./prop_value').evaluate({...args,now:clock})}};
 evaluate('nbaMainQuote=()=>currentMain');let buildOptions;
 context.CookNBAGameFirst={analyze:()=>({rows:[refreshed]}),build:(rows,options)=>{assert.equal(rows[0],refreshed);buildOptions=options;return {picks:[],qualifying:[context.refreshed]}}};
 evaluate('nbaGameFirstResult={picks:[],qualifying:[{...old,line:11.5,mainOdds:-110,priceScreened:true}]};nbaGameFirstLines={};nbaGameFirstExcluded=["threes"];nbaGameFirstCache.clear();nbaGameFirstPick(old.key)');
 assert.equal(saved.length,1);assert.equal(saved[0].line,11.5);assert.equal(saved[0].scenarioRate,.72);
 assert.match(saved[0].notes,/^FRESH source evidence/);assert(!saved[0].notes.includes('OLD'));
 assert.equal(saved[0].recommendation,'OVER 11.5 Rebounds');
 assert.deepEqual(plain(buildOptions.excludedMarkets),['threes']);
 context.currentMain={...context.currentMain,line:12.5,american_odds:-110};evaluate('nbaGameFirstPick(old.key)');assert.equal(saved.length,1,'Moved line must not save');context.currentMain={...context.currentMain,line:11.5,american_odds:-110};context.refreshed={...refreshed,score:74};evaluate('nbaGameFirstPick(old.key)');assert.equal(saved.length,1,'A newly disqualified player cannot enter Quick Slip');

 context.refreshed=refreshed;context.currentMain={...context.currentMain,american_odds:-400};evaluate('nbaGameFirstResult={qualifying:[{...old,line:11.5,mainOdds:-400,priceScreened:true}]};nbaGameFirstPick(old.key)');assert.equal(saved.length,1,'Exact quote with negative EV cannot be added even when displayed previously');delete context.window;

 // Game Analyzer cards use the same unranked treatment as NBA Top Plays when
 // no fresh Hard Rock main line is available.
 const analyzerRow={...refreshed,key:'late|player|rebounds',playerId:'player',market:'rebounds',side:'over',score:90,eligible:true,reviewRequired:false,
  matchupRating:{score:90,factors:[{label:'Opponent weakness',points:25,max:35},{label:'Player exploitation ability',points:30,max:30}]},
  matchupEvidence:[{market:'rebounds',opponent:'Away',position:'PG',scheduleAdjustedAllowed:6.5,scheduleAdjustedLeagueAverage:5.9,shrunkNormalizedAllowed:6.2,shrinkage:10/18}]};
 context.analyzerRow=analyzerRow;
 context.CookNBAGameFirst={markets:['points','rebounds'],analyze:()=>({rows:[analyzerRow]}),build:()=>({qualifying:[analyzerRow],picks:[],disclaimer:'Research only'})};
 evaluate('nbaGameFirstCache.clear();nbaDeepResult=null;nbaGameFirstResult=null');
 context.currentMain=null;evaluate('renderNBAGameFirst(late)');
 let gameFirstHTML=element('nba-game-first').innerHTML;
 assert.equal((gameFirstHTML.match(/data-nba-no-main-rank/g)||[]).length,1,'A Game Analyzer card without a fresh main line gets the no-rank pill');
 assert.doesNotMatch(gameFirstHTML,/data-nba-score-rank|class="bar"/,'Unranked Game Analyzer cards hide the matchup rank and score bar');
 assert.match(gameFirstHTML,/data-nba-research-score="90"/,'Unpriced card still shows the independent matchup research score');
 assert.equal((gameFirstHTML.match(/data-nba-score-factors/g)||[]).length,1,'Game Analyzer card keeps its score factors');
 assert.equal((gameFirstHTML.match(/RESEARCH ONLY/g)||[]).length,1,'Unranked Game Analyzer card uses the research-only badge');
 assert.match(gameFirstHTML,/Hard Rock main line unavailable/);
 assert.equal((gameFirstHTML.match(/<button class="primary" disabled /g)||[]).length,1,'Add button stays disabled without a fresh main line');
 context.currentMain={line:11.5,american_odds:-110};evaluate('nbaGameFirstCache.clear();renderNBAGameFirst(late)');
 gameFirstHTML=element('nba-game-first').innerHTML;
 assert.equal((gameFirstHTML.match(/data-nba-score-rank="90"/g)||[]).length,1,'A fresh main line restores the matchup rank');
 assert.equal((gameFirstHTML.match(/class="bar"/g)||[]).length,1,'A fresh main line restores the score bar');
 assert(!gameFirstHTML.includes('NO CONFIRMED MAIN LINE'));
 assert.doesNotMatch(gameFirstHTML,/BEST SINGLE/,'Negative-EV analyzer cards are not price-screened best singles');assert.match(gameFirstHTML,/MATCHUP RESEARCH/);assert.match(gameFirstHTML,/Hard Rock main OVER 11\.5/);
 assert.equal((gameFirstHTML.match(/<button class="primary" disabled /g)||[]).length,1,'Add button stays disabled until the fresh main line has positive estimated value');

 // Matchup research remains available internally, but the retired historical
 // "Where to look" panel is not mounted in the game explorer.
 const weakness={team:'Away',attacking:'Home',position:'SG',market:'rebounds',side:'over',allowed:6,leagueAverage:7.5,games:10,excess:.066,
  scheduleAdjustedAllowed:6.5,scheduleAdjustedLeagueAverage:5.9,shrinkage:10/18};
 context.CookNBAMatchups.analyze=()=>({ready:true,candidates:[],weaknesses:[weakness],topThree:[],reason:'PASS',method:'Supported samples'});
 evaluate('nbaMatchupCache.clear()');
 const research=plain(evaluate('nbaMatchupResearch(late)'));
 assert.equal(research.weaknesses[0].allowed,6,'Raw opponent allowances remain available for other analytics');
 assert.equal(research.weaknesses[0].scheduleAdjustedAllowed,6.5,'Normalized defensive evidence remains available for other analytics');
 assert(!script.includes('renderNBAMatchups(g)'),'Game analysis must not render the removed historical panel');
 assert(!source.includes('Where to look &amp; why'),'Retired panel must not appear in the app');
 assert(source.includes('NBA Best Props')&&source.includes('Quick Slip'),'Best Props and Quick Slip remain available');

 // The redundant parlay generator is removed while NBA Best Props and First Basket remain.
 const main=source.slice(0,source.indexOf('<script'));
 assert(main.includes('id="nba-slate"')&&main.includes('id="nba-first-basket-slate"'));
 assert(!main.includes('id="open-nba-parlay"')&&!main.includes('id="nba-parlay"'));
 // On mobile (portrait phones and short landscape screens) the header and
 // bottom navigation frame a single scroll area, and the bottom ADD button
 // owns Quick Slip instead of a floating overlay.
 assert(source.includes('@media(max-width:600px),(max-height:500px) and (max-width:960px){body{height:100vh;height:100dvh;overflow:hidden;padding-bottom:0;display:flex;flex-direction:column}'));
 assert(source.includes('main.wrap{flex:1 1 auto;min-height:0;width:100%;margin:0 auto;overflow-y:auto;-webkit-overflow-scrolling:touch}'));
 assert(source.includes('#nba-market-nav{position:static}body .foot{position:static;flex:0 0 auto}body .quick-slip-launcher{display:none!important}}'));
 assert(source.includes('<script src="./nba_selection_ui.js?v=20261229-all-team-exact-ui-v1"></script>'),'The selection UI script must use the updated cache version');
 const scripts=[...source.matchAll(/<script src="\.\/([^"?]+)(?:\?[^\"]*)?"/g)].map(match=>match[1]);
 const before=(a,b)=>assert(scripts.includes(a)&&scripts.includes(b)&&scripts.indexOf(a)<scripts.indexOf(b),a+' must load before '+b);
 before('nba_prop_evidence.js','nba_matchup_discovery.js');before('nba_prop_lines.js','nba_matchup_discovery.js');
 before('nba_matchup_discovery.js','nba_game_first.js');before('nba_prop_lines.js','nba_game_first.js');
 before('nba_parlay.js','nba_parlay_ui.js');before('nba_game_first.js','nba_selection_ui.js');

 // Initial network requests may finish after a newer user-triggered refresh.
 // Late responses must not restore a cleared injury designation or old slate.
 const delayed=new Map(),core=['nba_game_context','nba_rosters','nba_injuries','nba_games'];
 context.fetch=url=>core.some(name=>url==='./data/'+name+'.json')?new Promise(resolve=>delayed.set(url,resolve)):Promise.resolve({ok:false});
 element('games').value='';element('show').click=()=>{};
 await evaluate('init()');assert.equal(delayed.size,0,'The mounted board owns the initial source requests');
 evaluate('nbaSelectionController=null');
 const initialLoad=evaluate('init()');assert.equal(delayed.size,4,'Fallback still loads all four core sources');
 context.raceFresh={feed:{generated_at:stamp,games:[late]},rosters:{generated_at:stamp,teams:{Home:['player']},revision:'current'},injuries:{generated_at:stamp,status:'ok',injuries:[{player_id:'player',status:'OUT'}]},context:{generated_at:stamp,revision:'current'}};
 evaluate('updateNBASelectionInputs(raceFresh)');
 const olderStamp='2026-11-18T16:00:00Z',older={nba_game_context:{generated_at:olderStamp,revision:'old'},nba_rosters:{generated_at:olderStamp,teams:{Home:['old-player']},revision:'old'},nba_injuries:{generated_at:olderStamp,status:'ok',injuries:[]},nba_games:{generated_at:olderStamp,games:[fixture('old-slate','2026-11-18T22:00:00Z')]}};
 for(const name of core)delayed.get('./data/'+name+'.json')({ok:true,json:async()=>older[name]});
 await initialLoad;await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(plain(evaluate('({games:generatedAt,rosters:rosterData.generated_at,injuries:injuryData.generated_at,context:nbaGameContext.generated_at})')),{games:stamp,rosters:stamp,injuries:stamp,context:stamp},'Late init responses must not replace newer scan source timestamps');
 assert.equal(evaluate('injuryData.injuries[0]?.status'),'OUT','A newer verified OUT designation survives a late older initial report');
 assert.deepEqual(plain(evaluate('games.map(g=>g.id)')),['late'],'A late older game feed cannot restore a previous slate');
 // Actual page deep-simulation lifecycle with an instrumented browser worker.
 const deepWorkers=[];
 context.Worker=class{constructor(url){this.url=url;deepWorkers.push(this)}postMessage(message){this.message=message}terminate(){this.terminated=true}};
 context.deepInputs={ready:true,feed:{generated_at:stamp,games:[late,early]},rosters:{generated_at:stamp,teams:{Home:['player']}},injuries:{generated_at:stamp,status:'ok',injuries:[]},context:null};
 evaluate('games=[late,early];historicalGames=deepInputs.feed.games;generatedAt=deepInputs.feed.generated_at;rosterData=deepInputs.rosters;injuryData=deepInputs.injuries;nbaGameContext=null;nbaSelectionController={refreshInputs:async()=>deepInputs};');
 element('games').value='0';
 let rendered=0;context.recordDeepRender=()=>{rendered++};
 evaluate('renderNBAGameFirst=g=>recordDeepRender(g)');
 const deepRow={...old,eligible:true,reviewRequired:false,matchupRating:{score:90},samples:Array(100000).fill(12),distribution:{sampleCount:100000},inputTimes:{games:stamp,rosters:stamp,injuries:stamp}};
 const complete={type:'game-analysis',requestId:1,result:{runCount:100000,rows:[deepRow],players:[]}};
 await evaluate('nbaDeepAnalyze()');const deepWorker=deepWorkers.at(-1);assert.equal(deepWorker.message.type,'game-analysis');assert.equal(deepWorker.message.games[0].id,'late');assert.equal(element('nba-deep-run').disabled,true);
 deepWorker.onmessage({data:{type:'draw-progress',requestId:1,completed:5000,total:100000}});assert.match(element('nba-game-first-feedback').textContent,/5,000/);
 deepWorker.onmessage({data:complete});assert.equal(rendered,1);assert.equal(deepWorker.terminated,true);assert.equal(element('nba-deep-run').disabled,false);assert.equal(evaluate('nbaGameFirstResearch(late).runCount'),100000);
 await evaluate('nbaDeepAnalyze()');const staleWorker=deepWorkers.at(-1);evaluate('injuryData={...injuryData,injuries:[{id:"player",status:"OUT"}]}');staleWorker.onmessage({data:complete});assert.equal(rendered,1);assert.match(element('nba-game-first-feedback').textContent,/Sources changed/);
 evaluate('injuryData=deepInputs.injuries');
 await evaluate('nbaDeepAnalyze()');const wrongWorker=deepWorkers.at(-1);wrongWorker.onmessage({data:{...complete,result:{...complete.result,rows:[{...deepRow,side:'under'}]}}});assert.equal(rendered,1);assert.match(element('nba-game-first-feedback').textContent,/Incomplete deep analysis/);
 await evaluate('nbaDeepAnalyze()');const switchedWorker=deepWorkers.at(-1);element('games').value='1';switchedWorker.onmessage({data:complete});assert.equal(rendered,1);assert.equal(switchedWorker.terminated,true);
 element('games').value='0';await evaluate('nbaDeepAnalyze()');const cancelled=deepWorkers.at(-1);evaluate('nbaDeepCancel()');cancelled.onmessage({data:complete});assert.equal(cancelled.terminated,true);assert.equal(rendered,1);
 evaluate('injuryData={...injuryData,generated_at:"2026-11-18T04:00:00Z"}');const count=deepWorkers.length;await evaluate('nbaDeepAnalyze()');assert.equal(deepWorkers.length,count);assert.match(element('nba-game-first-feedback').textContent,/could not be verified/);
 // A fast game's quotes appear while another game's private request is pending.
 const api=require('./propline_private_client');let releaseSlow;
 context.window={CookGameCaptureConfig:{signedIn:()=>true},PropShopPrivateOdds:{...api,
  matchEvent:g=>({provider_event_id:g.id}),nbaBridge:(g,rows)=>rows.map(row=>({...row,game_id:g.id})),
  client:{events:async()=>[],board:(_sport,id)=>id==='early'?Promise.resolve([{...context.currentMain,player_id:'player',market:'rebounds',side:'over',line_type:'main',bookmaker:'hardrockbet',line:11.5,american_odds:-110,observed_at:stamp,commence_time:early.date}]):new Promise(resolve=>{releaseSlow=resolve;})}}};
 evaluate('nbaBoardCandidates=[];nbaPrivateCache=null;nbaPrivateGameStates.clear();nbaPrivateQuotes=[];');
 const loading=evaluate('loadNBAOddsForGames([early,late])');
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(evaluate('nbaPrivateQuotes.length'),1,'Fast completed board is published independently');
 assert.equal(evaluate('nbaPrivateGameStates.get("late").status'),'loading');
 releaseSlow([]);await loading;
 assert.equal(evaluate('nbaPrivateQuotes.length'),1,'A separate empty board never clears the first game');
 assert.equal(evaluate('nbaPrivateGameStates.get("late").status'),'complete');
 delete context.window;
 console.log('NBA deep interface: progress, complete result, source change, prohibited row, switch, cancellation and stale injury guards PASS');
 console.log('NBA selection page: monotonic startup sources, failed-refresh and in-flight-source holds, fresh Quick Slip evidence, Eastern identity preservation, retained matchup data and removed historical panel/parlay UI PASS');
})().catch(error=>{console.error(error);process.exitCode=1});
