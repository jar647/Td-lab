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
 assert.equal((await client.board('basketball_nba','1')).length,1);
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
