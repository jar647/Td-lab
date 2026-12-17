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
  calls.push({url,opts});return {ok:true,json:async()=>url.includes('/rpc/')?[e]:[{provider_event_id:'1',chunk_index:0,quote_count:1,fetched_at:q.observed_at,markets:[q]}]};
 }});
 assert.equal((await client.events('basketball_nba')).length,1);
 const hydrated=await client.board('basketball_nba','1');assert.equal(hydrated.length,1);assert.equal(hydrated[0].bookmaker,'hardrockbet');
 assert.equal((await client.board('basketball_nba','1')).length,1);
 assert.equal(calls.length,2);assert.ok(calls.every(x=>x.url.includes('supabase.co')&&x.opts.headers.Authorization==='Bearer secret-session'));
 client.clear();await client.board('basketball_nba','1');assert.equal(calls.length,3);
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
});

test('NFL Model camel-case market keys map to exact sportsbook markets',()=>{
 const {exactNFLQuote}=require('../propline_private_client');
 for(const [model,market] of [['passYards','pass_yds'],['rushYards','rush_yds'],['recYards','rec_yds']]){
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
