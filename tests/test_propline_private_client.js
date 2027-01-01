const test=require('node:test'),assert=require('node:assert/strict');
const {createClient,matchEvent,nbaBridge,isFresh}=require('../propline_private_client');
const now=Date.parse('2026-12-17T15:00:00Z');
const e={provider_event_id:'1',home:'Los Angeles Clippers',away:'Miami Heat',commence_time:'2026-12-17T19:00:00Z'};
const q={provider_event_id:'1',home:e.home,away:e.away,commence_time:e.commence_time,player_name:'Player One',market:'points',line:23.5,side:'Over',line_type:'main',american_odds:-115,observed_at:'2026-12-17T14:59:00Z'};
test('exact team and kickoff match, ambiguous fixture rejected',()=>{
 const game={home:'LA Clippers',away:'Miami Heat',date:e.commence_time};
 assert.equal(matchEvent(game,[e]),e);
 assert.equal(matchEvent(game,[e,e]),null);
 assert.equal(matchEvent({...game,date:'2026-12-18T19:00:00Z'},[e]),null);
});
test('reject stale and post-tip quotes',()=>{
 assert.equal(isFresh(q,now),true);assert.equal(isFresh({...q,observed_at:'2026-12-17T14:30:00Z'},now),false);
 assert.equal(isFresh({...q,commence_time:'2026-12-17T14:59:00Z'},now),false);
});
test('client uses bearer session and cached requests, never provider API',async()=>{
 const calls=[];const client=createClient({clock:()=>now,credential:async()=>({accessToken:'secret-session',publishableKey:'public-key'}),fetchImpl:async(url,opts)=>{
  calls.push({url,opts});return {ok:true,json:async()=>url.includes('/rpc/')?[e]:url.includes('board_manifest')?[{fetched_at:q.observed_at,quote_count:1}]:[{provider_event_id:'1',chunk_index:0,quote_count:1,fetched_at:q.observed_at,markets:[q]}]};
 }});
 assert.equal((await client.events('basketball_nba')).length,1);
 const hydrated=await client.board('basketball_nba','1');assert.equal(hydrated.length,1);assert.equal(hydrated[0].bookmaker,'hardrockbet');
 assert.equal((await client.board('basketball_nba','1')).length,1);
 assert.equal(calls.length,3);assert.ok(calls.every(x=>x.url.includes('supabase.co')&&x.opts.headers.Authorization==='Bearer secret-session'));
 client.clear();await client.board('basketball_nba','1');assert.equal(calls.length,5);
});
test('NBA bridge joins only uniquely rostered names and preserves quote',()=>{
 const game={id:'g',home:'LA Clippers',away:'Miami Heat'};
 const hist=[{players:[{id:'p',name:'One, Player',team:'Miami Heat'}]}];
 const r=nbaBridge(game,[q],hist,{teams:{'Miami Heat':['p']}});
 assert.deepEqual(r.map(x=>[x.player_id,x.line,x.side,x.american_odds]),[['p',23.5,'over',-115]]);
 assert.deepEqual(nbaBridge(game,[q],hist,{teams:{'Miami Heat':[]}}),[]);
});
test('exact NBA price refuses wrong side, wrong line, old price, ambiguous quote',()=>{
 const {exactNBAQuote}=require('../propline_private_client');
 const game={id:'g',home:'LA Clippers',away:'Miami Heat'};
 const hist=[{players:[{id:'p',name:'Player One',team:'Miami Heat'}]}];
 const roster={teams:{'Miami Heat':['p']}};
 const candidate={gameId:'g',playerId:'p',market:'points',side:'over'};
 const milestone={...q,line:null,threshold:24,side:'24+ points',line_type:'milestone',american_odds:-120};
 const rows=nbaBridge(game,[q,milestone],hist,roster);
 assert.equal(exactNBAQuote(candidate,23.5,rows,now).american_odds,-115);
 assert.equal(exactNBAQuote(candidate,23.5,[rows[1]],now).display_selection,'24+ points');
 assert.equal(exactNBAQuote({...candidate,side:'under'},23.5,rows,now),null);
 assert.equal(exactNBAQuote(candidate,24.5,rows,now),null);
 assert.equal(exactNBAQuote(candidate,23.5,rows,now+16*60000),null);
 assert.equal(exactNBAQuote(candidate,23.5,[rows[0],{...rows[0],american_odds:-150}],now),null);
});
test('clearing cache invalidates both pending and coalesced reads',async()=>{
 let resolve;
 const client=createClient({clock:()=>now,credential:async()=>({accessToken:'session',publishableKey:'public'}),fetchImpl:async()=>new Promise(r=>{resolve=r})});
 const a=client.events('basketball_nba'),b=client.events('basketball_nba');
 const settled=Promise.allSettled([a,b]);
 await new Promise(r=>setImmediate(r));
 client.clear();resolve({ok:true,json:async()=>[e]});
 assert.deepEqual((await settled).map(x=>x.status),['rejected','rejected']);
});
test('NFL team abbreviations resolve only the correct fixture and time',()=>{
 const event={provider_event_id:'nfl',home:'Los Angeles Chargers',away:'San Francisco 49ers',commence_time:'2026-12-18T01:15:00Z'};
 assert.equal(matchEvent({home:'LAC',away:'SF',kickoff_at:event.commence_time},[event]),event);
 assert.equal(matchEvent({home:'LAR',away:'SF',kickoff_at:event.commence_time},[event]),null);
});
test('NFL exact quote respects integer milestone, strict under, TD and name suffix',()=>{
 const {exactNFLQuote}=require('../propline_private_client');
 const row={p:{player:'Player One Jr.'},market:'rec_yds',side:'at_least'};
 const base={...q,player_name:'Player One Jr',market:'rec_yds',bookmaker:'hardrockbet'};
 assert.equal(exactNFLQuote(row,{line:50},[{...base,line:49.5}],now).american_odds,-115);
 assert.equal(exactNFLQuote(row,{line:50},[{...base,threshold:50,line:null,line_type:'milestone',side:'50+ receiving yards'}],now).display_selection,'50+ receiving yards');
 assert.equal(exactNFLQuote(row,{line:50},[{...base,line:50.5}],now),null);
 assert.equal(exactNFLQuote(row,{line:50},[{...base,line:49.5,player_name:'Player One'}],now),null);
 assert.equal(exactNFLQuote({...row,side:'under'},{line:49.5},[{...base,line:49.5,side:'Under'}],now).american_odds,-115);
 assert.equal(exactNFLQuote({...row,market:'anytime_td',side:'winner'},{},[{...base,market:'anytime_td',line:null,side:'Yes'}],now).display_selection,'Anytime TD');
 const main=require('../propline_private_client');
 const passRow={p:{player:'Player One Jr.'},market:'passTDs',side:'at_least'};
 const passQuote={...base,market:'pass_tds',line:1.5,side:'Over',observed_at:new Date(now-1000).toISOString()};
 assert.equal(main.mainNFLQuote(passRow,[passQuote],now).american_odds,-115);
 assert.equal(main.mainNFLQuoteState(passRow,[passQuote],now).status,'fresh');
 assert.equal(main.exactNFLQuote(passRow,{line:2},[passQuote],now).american_odds,-115);
});

test('NFL Model camel-case market keys map to exact sportsbook markets',()=>{
 const {exactNFLQuote}=require('../propline_private_client');
 for(const [model,market] of [['passYards','pass_yds'],['passTDs','pass_tds'],['rushYards','rush_yds'],['recYards','rec_yds']]){
  const row={p:{player:'Player One'},market:model,side:'at_least'};
  const quote={...q,market,bookmaker:'hardrockbet',line:49.5};
  assert.equal(exactNFLQuote(row,{line:50},[quote],now).american_odds,-115);
  assert.equal(exactNFLQuote({...row,market:'rushRecYards'},{line:50},[quote],now),null);
 }
});

test('NFL Rams LA alias cannot match the Chargers',()=>{
 const kickoff_at='2026-12-18T01:15:00Z';
 const ram={provider_event_id:'rams',home:'Los Angeles Rams',away:'Dallas Cowboys',commence_time:kickoff_at};
 const charger={...ram,provider_event_id:'chargers',home:'Los Angeles Chargers'};
 assert.equal(matchEvent({home:'LA',away:'DAL',kickoff_at},[charger,ram]),ram);
 assert.equal(matchEvent({home:'LAC',away:'DAL',kickoff_at},[ram,charger]),charger);
 assert.equal(matchEvent({home:'LA',away:'DAL',kickoff_at},[charger]),null);
});

test('game markets require exact fresh opposing main quotes, with home spread sign',()=>{
 const {gameMarket}=require('../propline_private_client');
 const event={provider_event_id:'fixture',home:'Home',away:'Away',commence_time:new Date(now+3600000).toISOString()};
 const base={...event,sport:'football_nfl',bookmaker:'hardrockbet',line_type:'main',observed_at:new Date(now-1000).toISOString(),player_name:null};
 const mk=(market,side,line,american_odds=-110)=>({...base,market,side,line,american_odds});
 const rows=[mk('h2h','Home',null,-150),mk('h2h','Away',null,130),mk('spreads','Home',-3.5),mk('spreads','Away',3.5),mk('totals','Over',47.5),mk('totals','Under',47.5)];
 assert.deepEqual(gameMarket(event,rows,now).market,{homeML:-150,awayML:130,homeSpread:-3.5,homeATS:-110,awayATS:-110,total:47.5,over:-110,under:-110});
 const bad=rows.map(x=>x.market==='totals'?{...x,observed_at:new Date(now-900001).toISOString()}:x);
 assert.deepEqual(gameMarket(event,bad,now).groups,['h2h','spreads']);
 assert.deepEqual(gameMarket(event,[...rows,mk('spreads','Home',-4.5)],now).groups,['h2h','totals']);
 assert.deepEqual(gameMarket(event,[...rows,{...mk('spreads','Home',-4.5),line_type:'alternate'}],now).groups,['h2h','spreads','totals']);
 assert.deepEqual(gameMarket(event,rows.map(x=>({...x,provider_event_id:'wrong'})),now).market,{});
 assert.deepEqual(gameMarket(event,rows.map(x=>x.side==='Away'&&x.market==='spreads'?{...x,line:-3.5}:x),now).groups,['h2h','totals']);
 assert.deepEqual(gameMarket(event,rows,now+3600000).market,{});
});
test('automatic game odds skip signed-out, ambiguous and failing boards',async()=>{
 const {loadGameMarket}=require('../propline_private_client');
 const event={provider_event_id:'fixture',home:'Home',away:'Away',commence_time:new Date(now+3600000).toISOString()};
 let reads=0;const client={events:async()=>{reads++;return [event]},board:async()=>{throw Error('offline')}};
 const fixture={home:'Home',away:'Away',date:event.commence_time};
 assert.deepEqual((await loadGameMarket('basketball_nba',fixture,{client,signedIn:()=>false,clock:()=>now})).market,{});
 assert.equal(reads,0);
 assert.deepEqual((await loadGameMarket('basketball_nba',fixture,{client,signedIn:()=>true,clock:()=>now})).market,{});
 assert.equal(reads,1);
 assert.deepEqual((await loadGameMarket('basketball_nba',fixture,{client:{...client,events:async()=>[event,{...event,provider_event_id:'other'}]},signedIn:()=>true,clock:()=>now})).market,{});
});

test('automatic quote snapshot preserves the independent 100,000-draw forecast',async()=>{
 const {loadGameMarket}=require('../propline_private_client');
 const engine=require('../game_odds_engine');
 const event={provider_event_id:'fixture',home:'Home',away:'Away',commence_time:new Date(now+3600000).toISOString()};
 const base={...event,sport:'football_nfl',bookmaker:'hardrockbet',line_type:'main',observed_at:new Date(now-1000).toISOString(),player_name:null};
 const rows=[['h2h','Home',null,-150],['h2h','Away',null,130],['spreads','Home',-3.5,-110],['spreads','Away',3.5,-110],['totals','Over',47.5,-105],['totals','Under',47.5,-115]].map(([market,side,line,american_odds])=>({...base,market,side,line,american_odds}));
 const fixture={home:'Home',away:'Away',kickoff_at:event.commence_time};
 const client={events:async()=>[event],board:async()=>rows};
 const snap=await loadGameMarket('football_nfl',fixture,{client,signedIn:()=>true,clock:()=>now});
 assert.deepEqual(snap.groups,['h2h','spreads','totals']);
 for(const sport of ['NFL','NBA']){
  const game={sport,home:'Home',away:'Away',projectedHome:25,projectedAway:22,residuals:Array.from({length:100},(_,i)=>({homeError:i%9-4,awayError:i%11-5})),sample:{homeGames:8,awayGames:8,residualGames:100}};
  const a=engine.simulate(game,{},100000,77),b=engine.simulate(game,snap.market,100000,77);
  assert.deepEqual(a.simulated,b.simulated);
  assert.deepEqual(a.scoreBins,b.scoreBins);
  assert.equal(b.markets.length,6);
  assert.ok(b.markets.every(m=>Number.isFinite(m.ev)&&!m.signal.includes('VERIFIED PLAY')));
 }
 let signed=true;
 const ended=await loadGameMarket('football_nfl',fixture,{client:{...client,board:async()=>{signed=false;return rows;}},signedIn:()=>signed,clock:()=>now});
 assert.deepEqual(ended.market,{});
});

test('game-market snapshots are invalidated by sign-out and sign-in during an in-flight read',async()=>{
 const fs=require('node:fs'),vm=require('node:vm');
 const listeners={};const context={module:{exports:{}},addEventListener:(type,fn)=>listeners[type]=fn,setTimeout,clearTimeout};
 vm.runInNewContext(fs.readFileSync(require.resolve('../propline_private_client'),'utf8'),context);
 const api=context.module.exports;
 const event={provider_event_id:'fixture',home:'Home',away:'Away',commence_time:new Date(now+3600000).toISOString()};
 const base={...event,sport:'football_nfl',bookmaker:'hardrockbet',line_type:'main',observed_at:new Date(now-1000).toISOString(),player_name:null};
 const quotes=[{...base,market:'h2h',side:'Home',line:null,american_odds:-150},{...base,market:'h2h',side:'Away',line:null,american_odds:130}];
 const start=api.gameSessionEpoch();
 const client={events:async()=>[event],board:async()=>{listeners['prop-shop-auth-change']();listeners['prop-shop-auth-change']();return quotes;}};
 const res=await api.loadGameMarket('football_nfl',{home:'Home',away:'Away',kickoff_at:event.commence_time},{client,signedIn:()=>true,clock:()=>now});
 assert.equal(api.gameSessionEpoch(),start+2);
 assert.equal(Object.keys(res.market).length,0);
 assert.match(res.reason,/session ended/);
});

test('NBA explorer freshness uses only signed-in matching private snapshots',()=>{
 const {nbaExplorerStatus}=require('../propline_private_client');
 const gameSnapshot={gameId:'g',tipoff:e.commence_time,observedAt:q.observed_at,groups:['h2h','spreads','totals']};
 const propQuotes=[{...q,game_id:'g',bookmaker:'hardrockbet'}];
 const state={gameId:'g',gameSnapshot,propQuotes,now};
 assert.match(nbaExplorerStatus({...state,signedIn:false}),/sign in/);
 assert.doesNotMatch(nbaExplorerStatus({...state,signedIn:false}),/1 fresh|oldest paired/);
 const live=nbaExplorerStatus({...state,signedIn:true});
 assert.match(live,/moneyline, spread, total/);
 assert.match(live,/oldest paired quote 1 min old/);
 assert.match(live,/1 fresh matched player quotes/);
 const expired=nbaExplorerStatus({...state,signedIn:true,now:now+15*60000});
 assert.match(expired,/No fresh prices confirmed/);
 assert.doesNotMatch(expired,/oldest paired|fresh matched player/);
 assert.match(nbaExplorerStatus({...state,signedIn:true,gameId:'other'}),/No fresh prices confirmed/);
 assert.match(nbaExplorerStatus({...state,signedIn:true,gameSnapshot:{...gameSnapshot,observedAt:new Date(now+1000).toISOString()},propQuotes:[]}),/No fresh prices confirmed/);
 assert.match(nbaExplorerStatus({...state,signedIn:true,gameSnapshot:{...gameSnapshot,tipoff:new Date(now-1).toISOString()},propQuotes:[]}),/No fresh prices confirmed/);
});
test('NBA explorer page wires status to private market checks, not legacy status file',()=>{
 const fs=require('node:fs'),vm=require('node:vm'),api=require('../propline_private_client');
 const page=fs.readFileSync('nba.html','utf8');
 assert.ok(!page.includes("fetch('./data/nba_market_status.json'"));
 const source=page.slice(page.indexOf('function rememberNBAGameOdds('),page.indexOf('function nbaPriceStampFresh('));
 const status={},select={value:'0'};
 const sandbox={Date,$:id=>id==='nba-market-status'?status:select,games:[{id:'g'}],nbaPrivateGameSnapshot:null,nbaPrivateQuotes:[],
   window:{CookGameCaptureConfig:{signedIn:()=>true},PropShopPrivateOdds:{...api,client:{nbaGenerationState:()=>({version:'test-version',available:true})}}}};
 vm.createContext(sandbox);vm.runInContext(source,sandbox);
 const recent=new Date(Date.now()-60000).toISOString(),future=new Date(Date.now()+3600000).toISOString();
 sandbox.rememberNBAGameOdds({id:'g',date:future},{groups:['spreads'],observedAt:recent,boardGeneration:'test-version'});
 assert.match(status.textContent,/Selected game: spread/);
 sandbox.window.CookGameCaptureConfig.signedIn=()=>false;sandbox.renderNBAMarketStatus();
 assert.match(status.textContent,/sign in/);
 assert.doesNotMatch(status.textContent,/Selected game: spread/);
 assert.ok(page.includes("rememberNBAGameOdds(game,snapshot)"));
});

test('NBA quote refresh is per-game, request ordered, held prices never actionable',()=>{
 const {createNBAQuoteCache,mainNBAQuote,mainNBAQuoteState,exactNBAQuote}=require('../propline_private_client');
 const cache=createNBAQuoteCache(),a={...q,game_id:'a',player_id:'p',market:'ra',side:'over',bookmaker:'hardrockbet',display_selection:'Over 15.5',line:15.5},b={...a,game_id:'b'};
 const c={gameId:'a',playerId:'p',market:'ra',side:'over'};
 let token=cache.begin(['a','b']);cache.finish(token,'a',[a]);cache.finish(token,'b',[b]);
 assert.equal(mainNBAQuote(c,cache.snapshot(now),now).line,15.5);
 const old=cache.begin(['a']),newer=cache.begin(['a']);
 cache.finish(newer,'a',null);assert.equal(cache.finish(old,'a',[a]),false);
 const held=cache.snapshot(now);assert.equal(held.length,2);
 assert.equal(mainNBAQuote(c,held,now),null);
 assert.equal(exactNBAQuote(c,15.5,held,now),null);
 assert.equal(mainNBAQuoteState(c,held,now).status,'held');
 assert.equal(mainNBAQuoteState(c,held,now+16*60000).status,'stale');
 assert.equal(mainNBAQuote({...c,gameId:'b'},held,now).line,15.5);
 token=cache.begin(['a']);cache.finish(token,'a',[{...a,line:16.5}]);
 assert.equal(mainNBAQuote(c,cache.snapshot(now),now).line,16.5);
 token=cache.begin(['a']);cache.finish(token,'a',[]);
 assert.equal(mainNBAQuoteState(c,cache.snapshot(now),now).status,'missing');
 assert.equal(cache.snapshot(now).length,1);
 token=cache.begin(['b']);cache.clear();assert.equal(cache.finish(token,'b',[b]),false);assert.deepEqual(cache.snapshot(now),[]);
});

test('NBA generation cache reads one full board per unchanged published generation',async()=>{
 let tick=now,version=q.observed_at,price=-115;
 const counts={manifest:0,board:0};
 const client=createClient({clock:()=>tick,credential:async()=>({accessToken:'session',publishableKey:'public'}),fetchImpl:async(url)=>{
  if(url.includes('board_manifest')){counts.manifest++;return {ok:true,json:async()=>[{fetched_at:version,quote_count:1}]};}
  counts.board++;
  assert.equal(new URL(url).searchParams.get('fetched_at'),'eq.'+version);
  return {ok:true,json:async()=>[{provider_event_id:'1',chunk_index:0,quote_count:1,fetched_at:version,markets:[{...q,observed_at:version,american_odds:price}]}]};
 }});
 for(let i=0;i<5;i++){tick=now+i*60000;assert.equal((await client.board('basketball_nba','1'))[0].american_odds,-115);}
 assert.deepEqual(counts,{manifest:5,board:1});
 tick+=60000;version=new Date(tick-1000).toISOString();price=-120;
 assert.equal((await client.board('basketball_nba','1'))[0].american_odds,-120);
 assert.deepEqual(counts,{manifest:6,board:2});
 tick+=16*60000;
 await assert.rejects(client.board('basketball_nba','1'),/expired/);
 assert.equal(counts.board,2);
});
test('NBA 402 places manifest, board and list into cooldown without affecting NFL',async()=>{
 let tick=now,calls=0;
 const client=createClient({clock:()=>tick,credential:async()=>({accessToken:'session',publishableKey:'public'}),fetchImpl:async(url)=>{
  calls++;if(url.includes('football_nfl')||url.includes('/rpc/'))return {ok:true,json:async()=>[]};
  return {ok:false,status:402};
 }});
 await assert.rejects(client.board('basketball_nba','1'),/unavailable/);
 tick+=60000;client.clear();
 await assert.rejects(client.board('basketball_nba','1'),/cooldown/);
 await assert.rejects(client.events('basketball_nba'),/cooldown/);
 assert.equal(calls,1);
 assert.deepEqual(await client.board('football_nfl','1'),[]);
 assert.equal(calls,2);
 tick+=240001;
 await assert.rejects(client.board('basketball_nba','1'),/unavailable/);
 assert.equal(calls,3);
});
test('NBA pin rejects a mixed generation, no fallback request',async()=>{
 let chunks=0;
 const client=createClient({clock:()=>now,credential:async()=>({accessToken:'session',publishableKey:'public'}),fetchImpl:async(url)=>{
  if(url.includes('board_manifest'))return {ok:true,json:async()=>[{fetched_at:q.observed_at,quote_count:1}]};
  chunks++;return {ok:true,json:async()=>[{provider_event_id:'1',chunk_index:0,quote_count:1,fetched_at:new Date(now-2000).toISOString(),markets:[q]}]};
 }});
 await assert.rejects(client.board('basketball_nba','1'),/refresh in progress/);
 assert.equal(chunks,1);
});
test('NBA coalesces same-generation boards and rejects in-flight data after session clear',async()=>{
 let release,reads=0;
 const client=createClient({clock:()=>now,credential:async()=>({accessToken:'session',publishableKey:'public'}),fetchImpl:async(url)=>{
  if(url.includes('board_manifest'))return {ok:true,json:async()=>[{fetched_at:q.observed_at,quote_count:1}]};
  reads++;return new Promise(resolve=>{release=resolve;});
 }});
 const a=client.board('basketball_nba','1'),b=client.board('basketball_nba','1');
 const results=Promise.allSettled([a,b]);
 await new Promise(resolve=>setImmediate(resolve));assert.equal(reads,1);client.clear();
 release({ok:true,json:async()=>[{provider_event_id:'1',chunk_index:0,quote_count:1,fetched_at:q.observed_at,markets:[q]}]});
 assert.deepEqual((await results).map(x=>x.status),['rejected','rejected']);
});
test('NBA 429 honors longer Retry-After and makes no data request',async()=>{
 let tick=now,calls=0;
 const client=createClient({clock:()=>tick,credential:async()=>({accessToken:'session',publishableKey:'public'}),fetchImpl:async()=>{
  calls++;return {ok:false,status:429,headers:{get:()=> '600'}};
 }});
 await assert.rejects(client.board('basketball_nba','1'),/unavailable/);
 tick+=300001;
 await assert.rejects(client.board('basketball_nba','1'),/cooldown/);
 assert.equal(calls,1);
 tick+=300001;
 await assert.rejects(client.board('basketball_nba','1'),/unavailable/);assert.equal(calls,2);
});

test('NBA generation change holds all previous-gen player quotes until refreshed',async()=>{
 const api=require('../propline_private_client');
 let tick=now,version=q.observed_at,releaseSecond,delay=false,boardReads=0;
 const client=createClient({clock:()=>tick,credential:async()=>({accessToken:'session',publishableKey:'public'}),fetchImpl:async(url)=>{
  if(url.includes('board_manifest'))return {ok:true,json:async()=>[{fetched_at:version,quote_count:2}]};
  const id=new URL(url).searchParams.get('provider_event_id').slice(3);boardReads++;
  const payload={ok:true,json:async()=>[{provider_event_id:id,chunk_index:0,quote_count:1,fetched_at:version,markets:[{...q,provider_event_id:id,observed_at:version}]}]};
  if(delay&&id==='2')return new Promise(resolve=>{releaseSecond=()=>resolve(payload)});
  return payload;
 }});
 const make=(id,raw)=>api.nbaBridge({id,home:e.home,away:e.away},raw,[{players:[{id:'p',name:'Player One',team:e.away}]}],{teams:{[e.away]:['p']}});
 const a=make('a',await client.board('basketball_nba','1')),b=make('b',await client.board('basketball_nba','2'));
 const ca={gameId:'a',playerId:'p',market:'points',side:'over'},cb={...ca,gameId:'b'};
 assert.equal(a[0].board_generation,version);
 assert.equal(api.mainNBAQuote(ca,api.currentNBAQuotes([...a,...b],client.nbaGenerationState()),tick).line,23.5);
 tick+=60000;version=new Date(tick-1000).toISOString();delay=true;
 const current=make('a',await client.board('basketball_nba','1'));
 const pending=client.board('basketball_nba','2');
 await new Promise(resolve=>setImmediate(resolve));
 const mixed=api.currentNBAQuotes([...current,...b],client.nbaGenerationState());
 assert.equal(api.mainNBAQuote(ca,mixed,tick).line,23.5);
 assert.equal(api.mainNBAQuote(cb,mixed,tick),null);
 assert.equal(api.mainNBAQuoteState(cb,mixed,tick).status,'held');
 releaseSecond();const next=make('b',await pending);
 assert.equal(api.mainNBAQuote(cb,api.currentNBAQuotes([...current,...next],client.nbaGenerationState()),tick).line,23.5);
 assert.equal(boardReads,4);
});

test('NBA cooldown, invalid manifest and session clear hold existing generation prices',async()=>{
 const api=require('../propline_private_client');
 let tick=now,mode='ok';
 const client=createClient({clock:()=>tick,credential:async()=>({accessToken:'session',publishableKey:'public'}),fetchImpl:async(url)=>{
  if(url.includes('board_manifest'))return mode==='402'?{ok:false,status:402}:{ok:true,json:async()=>mode==='invalid'?[]:[{fetched_at:q.observed_at,quote_count:1}]};
  return {ok:true,json:async()=>[{provider_event_id:'1',chunk_index:0,quote_count:1,fetched_at:q.observed_at,markets:[q]}]};
 }});
 const quote={...(await client.board('basketball_nba','1'))[0],game_id:'g',player_id:'p',side:'over'};
 assert.equal(client.nbaGenerationState().available,true);
 const candidate={gameId:'g',playerId:'p',market:'points',side:'over'};
 for(const next of ['invalid','402']){
  tick+=60000;mode=next;
  await assert.rejects(client.board('basketball_nba','1'));
  assert.equal(client.nbaGenerationState().available,false);
  const current=api.currentNBAQuotes([quote],client.nbaGenerationState());
  assert.equal(api.mainNBAQuote(candidate,current,tick),null);
  assert.equal(api.mainNBAQuoteState(candidate,current,tick).status,'held');
 }
 client.clear();assert.equal(client.nbaGenerationState().available,false);
 assert.equal(api.mainNBAQuote(candidate,api.currentNBAQuotes([quote],client.nbaGenerationState()),tick),null);
});

test('NBA status no longer calls earlier generation game odds and props current',()=>{
 const api=require('../propline_private_client'),v=q.observed_at;
 const snap={gameId:'g',tipoff:e.commence_time,observedAt:v,groups:['spreads'],boardGeneration:v};
 const prop={...q,game_id:'g',bookmaker:'hardrockbet',board_generation:v};
 const params={signedIn:true,gameId:'g',gameSnapshot:snap,propQuotes:[prop],now};
 assert.match(api.nbaExplorerStatus({...params,generationState:{available:true,version:v}}),/Selected game: spread/);
 const held=api.nbaExplorerStatus({...params,generationState:{available:true,version:new Date(now).toISOString()}});
 assert.doesNotMatch(held,/Selected game: spread|1 fresh matched/);
 assert.match(held,/last confirmed only/);
});

test('actual NBA page quote action refuses a previous generation',()=>{
 const fs=require('node:fs'),vm=require('node:vm'),api=require('../propline_private_client'),page=fs.readFileSync('nba.html','utf8');
 let state={available:true,version:q.observed_at};
 const quote={...q,game_id:'g',player_id:'p',side:'over',bookmaker:'hardrockbet',board_generation:q.observed_at};
 const sandbox={Date:class extends Date{static now(){return now}},nbaPrivateQuotes:[quote],nbaPrivateGameStates:new Map(),
  window:{CookGameCaptureConfig:{signedIn:()=>true},PropShopPrivateOdds:{...api,client:{nbaGenerationState:()=>state}}}};
 vm.createContext(sandbox);
 vm.runInContext(page.slice(page.indexOf('function nbaPrivateQuoteFor('),page.indexOf('function nbaPrivateValue(')),sandbox);
 const c={gameId:'g',playerId:'p',market:'points',side:'over'};
 assert.equal(sandbox.nbaPrivateQuoteFor(c,23.5).line,23.5);
 state={available:true,version:new Date(now).toISOString()};
 assert.equal(sandbox.nbaPrivateQuoteFor(c,23.5),null);
 assert.equal(sandbox.nbaMainQuoteState(c).status,'held');
});
