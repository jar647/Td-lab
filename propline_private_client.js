/* Private, cached Hard Rock quotes. Reads Supabase only; no provider key or calls. */
(function(root,factory){
 const api=factory(root);
 if(typeof module==='object'&&module.exports)module.exports=api;
 root.PropShopPrivateOdds=api;
 if(typeof document!=='undefined') {
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',()=>api.mount(),{once:true});
  else api.mount();
 }
})(typeof globalThis!=='undefined'?globalThis:this,function(root){
 'use strict';
 const BASE='https://sztsnosjypcokgwpquxx.supabase.co';
 const SPORTS=['basketball_nba','football_nfl'];
 let gameAuthEpoch=0;
 const gameSessionEpoch=()=>gameAuthEpoch;
 root.addEventListener?.('prop-shop-auth-change',()=>{gameAuthEpoch++;});
 const LABELS={h2h:'Moneyline',spreads:'Spread',totals:'Game total',points:'Points',rebounds:'Rebounds',assists:'Assists',pra:'PTS + REB + AST',pr:'Points + rebounds',pa:'Points + assists',ra:'Rebounds + assists',threes:'3-pointers',steals:'Steals',blocks:'Blocks',stocks:'Steals + Blocks',pass_yds:'Passing yards',pass_tds:'Passing TDs',rush_yds:'Rushing yards',rec_yds:'Receiving yards',receptions:'Receptions',anytime_td:'Anytime TD',first_td:'First TD'};
 const NBA_MARKET={'Steals + Blocks':'stocks','PRA':'pra','Points + Rebounds':'pr','Points + Assists':'pa','Rebounds + Assists':'ra','Points + Rebounds + Assists':'pra'};
 const isFresh=(q,now)=>q&&Number.isFinite(Date.parse(q.observed_at))&&Date.parse(q.observed_at)<=now&&now-Date.parse(q.observed_at)<=900000&&Date.parse(q.commence_time)>now&&Number.isSafeInteger(q.american_odds)&&Math.abs(q.american_odds)>=100;
 const nameKey=v=>String(v||'').split(',').reverse().map(s=>s.trim()).join(' ').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9 ]/g,'').replace(/\b(jr|sr|ii|iii|iv)\b/g,'').replace(/\s+/g,' ').trim();
 const normalizeTeam=v=>String(v||'').toLowerCase().replace('los angeles','la').replace(/[^a-z0-9]/g,'');
 const NFL_TEAMS={ARI:'Arizona Cardinals',ATL:'Atlanta Falcons',BAL:'Baltimore Ravens',BUF:'Buffalo Bills',CAR:'Carolina Panthers',CHI:'Chicago Bears',CIN:'Cincinnati Bengals',CLE:'Cleveland Browns',DAL:'Dallas Cowboys',DEN:'Denver Broncos',DET:'Detroit Lions',GB:'Green Bay Packers',HOU:'Houston Texans',IND:'Indianapolis Colts',JAX:'Jacksonville Jaguars',KC:'Kansas City Chiefs',LAC:'Los Angeles Chargers',LAR:'Los Angeles Rams',LV:'Las Vegas Raiders',MIA:'Miami Dolphins',MIN:'Minnesota Vikings',NE:'New England Patriots',NO:'New Orleans Saints',NYG:'New York Giants',NYJ:'New York Jets',PHI:'Philadelphia Eagles',PIT:'Pittsburgh Steelers',SEA:'Seattle Seahawks',SF:'San Francisco 49ers',TB:'Tampa Bay Buccaneers',TEN:'Tennessee Titans',WAS:'Washington Commanders'};
 const nflTeamKey=v=>{const code=String(v||'').toUpperCase();const canonical=({JAC:'JAX',LA:'LAR',WSH:'WAS'})[code]||code;return normalizeTeam(NFL_TEAMS[canonical]||v)};
 const strictNameKey=v=>String(v||'').split(',').reverse().map(s=>s.trim()).join(' ').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]/g,'');
 function createClient({credential,fetchImpl=root.fetch,clock=Date.now,base=BASE}={}){
  if(typeof credential!=='function'||base!==BASE)throw Error('Private odds login unavailable');
  let cache=new Map(),revision=0;
  // NBA only: one generation in memory, no persistent storage of private odds.
  let nbaGeneration=null,nbaBoards=new Map(),nbaHoldUntil=0,nbaManifestUsable=false;
  const NBA_HOLD_MS=300000;
  async function read(path,payload){
   const token=await credential();
   if(!token?.accessToken||!token?.publishableKey)throw Error('Sign in for private odds');
   const headers={apikey:token.publishableKey,Authorization:'Bearer '+token.accessToken,Accept:'application/json'};
   if(payload)headers['Content-Type']='application/json';
   const controller=typeof AbortController==='function'?new AbortController():null;
   let timer;
   try{
    const request=(async()=>{
     const response=await fetchImpl(base+'/rest/v1/'+path,{headers,method:payload?'POST':'GET',body:payload?JSON.stringify(payload):undefined,cache:'no-store',...(controller?{signal:controller.signal}:{})});
     if(!response.ok){const error=Error('Private odds temporarily unavailable');error.httpStatus=response.status;error.retryAfter=response.headers?.get?.('Retry-After');throw error;}
     const data=await response.json();
     if(!Array.isArray(data))throw Error('Invalid odds response');
     return data;
    })();
    const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>{controller?.abort();reject(Error('Private odds request timed out'));},12000);});
    return await Promise.race([request,timeout]);
   }finally{clearTimeout(timer);}
  }
  async function cached(key,loader){
   let entry=cache.get(key);
   if(entry&&clock()-entry.at<45000){const gen=revision;const value=await entry.promise;if(gen!==revision)throw Error('Private odds session changed');return value;}
   const gen=revision,promise=loader().catch(e=>{if(revision===gen)cache.delete(key);throw e;});
   cache.set(key,{at:clock(),promise});
   const value=await promise;if(gen!==revision)throw Error('Private odds session changed');
   return value;
  }
  async function nbaRead(path,payload){
   if(clock()<nbaHoldUntil)throw Error('Private odds temporarily unavailable; retry after cooldown');
   try{return await read(path,payload);}
   catch(error){
    if(error.httpStatus===402||error.httpStatus===429){
     const now=clock(),hint=String(error.retryAfter||'');
     const until=/^\d{1,8}$/.test(hint)?now+Number(hint)*1000:Date.parse(hint);
     nbaHoldUntil=Math.max(nbaHoldUntil,now+NBA_HOLD_MS,Number.isFinite(until)?until:0);
    }
    throw error;
   }
  }
  function nbaGenerationState(){
   const version=nbaGeneration?.version??null,time=Date.parse(version),now=clock();
   return {version,available:nbaManifestUsable&&clock()>=nbaHoldUntil&&Number.isFinite(time)&&time<=now&&now-time<900000};
  }
  async function nbaManifest(){
   const revisionAtStart=revision;
   try{
    if(clock()<nbaHoldUntil)throw Error('Private odds temporarily unavailable; retry after cooldown');
    const rows=await cached('manifest:basketball_nba',()=>nbaRead('prop_shop_odds_board_manifest?select=fetched_at,quote_count&sport=eq.basketball_nba&limit=2'));
    if(rows.length!==1||typeof rows[0]?.fetched_at!=='string'||!Number.isSafeInteger(rows[0].quote_count)||rows[0].quote_count<0)
     throw Error('Invalid private odds generation');
    const time=Date.parse(rows[0].fetched_at),now=clock();
    if(!Number.isFinite(time)||time>now||now-time>=900000)throw Error('Private odds generation expired');
    if(revisionAtStart!==revision)throw Error('Private odds session changed');
    nbaManifestUsable=true;
    return rows[0];
   }catch(error){
    if(revisionAtStart===revision)nbaManifestUsable=false;
    throw error;
   }
  }
  async function nbaBoard(eventId){
   const gen=revision,manifest=await nbaManifest(),version=manifest.fetched_at;
   if(gen!==revision)throw Error('Private odds session changed');
   if(nbaGeneration&&Date.parse(version)<Date.parse(nbaGeneration.version)){nbaManifestUsable=false;throw Error('Private odds generation regressed');}
   if(!nbaGeneration||nbaGeneration.version!==version){
    nbaGeneration={version,quoteCount:manifest.quote_count};nbaBoards.clear();
   }
   const generation=nbaGeneration;
   if(generation.quoteCount!==manifest.quote_count){nbaManifestUsable=false;throw Error('Private odds generation changed');}
   if(manifest.quote_count===0)return {rows:[],version};
   const key=String(eventId);
   let entry=nbaBoards.get(key);
   if(!entry){
    const promise=(async()=>{
     const query=new URLSearchParams({select:'fetched_at,provider_event_id,chunk_index,quote_count,markets',
      sport:'eq.basketball_nba',provider_event_id:'eq.'+key,fetched_at:'eq.'+version,order:'chunk_index.asc',limit:'1000'});
     const chunks=await nbaRead('prop_shop_odds_board_chunks?'+query);
     // A publication may have switched between the metadata and data reads.
     // No fallback read, no mixed generations and no unverified empty board.
     if(!chunks.length||chunks.length>=1000||chunks.some((c,i)=>c.provider_event_id!==key||
        Date.parse(c.fetched_at)!==Date.parse(version)||c.chunk_index!==i||
        !Number.isSafeInteger(c.quote_count)||c.quote_count<=0||!Array.isArray(c.markets)||c.markets.length!==c.quote_count))
      throw Error('Odds refresh in progress; retry shortly');
     const rows=chunks.flatMap(c=>c.markets);
     if(rows.length>manifest.quote_count||rows.some(q=>String(q?.provider_event_id)!==key))
      throw Error('Invalid private odds generation');
     return rows;
    })();
    entry={promise};nbaBoards.set(key,entry);
    if(nbaBoards.size>32)nbaBoards.delete(nbaBoards.keys().next().value);
    promise.catch(()=>{if(nbaGeneration===generation&&nbaBoards.get(key)===entry)nbaBoards.delete(key);});
   }
   const rows=await entry.promise;
   if(gen!==revision||generation!==nbaGeneration||!nbaGenerationState().available)
    throw Error('Private odds generation changed or unavailable');
   return {rows,version};
  }
  async function events(sport){
   if(!SPORTS.includes(sport))throw Error('Unsupported sport');
   if(sport==='basketball_nba'&&clock()<nbaHoldUntil)throw Error('Private odds temporarily unavailable; retry after cooldown');
   const rows=await cached('list:'+sport,()=>(sport==='basketball_nba'?nbaRead:read)('rpc/prop_shop_current_odds_events',{p_sport:sport}));
   return rows.filter(e=>Date.parse(e.commence_time)>clock()&&e.provider_event_id);
  }
  async function board(sport,eventId){
   if(!SPORTS.includes(sport)||!/^[A-Za-z0-9_-]{1,80}$/.test(String(eventId)))throw Error('Invalid event');
   const key=sport+'|'+eventId;
   const snapshot=sport==='basketball_nba'?await nbaBoard(eventId):null;
   const rows=snapshot?snapshot.rows:await cached(key,async()=>{
    const query=new URLSearchParams({select:'fetched_at,provider_event_id,chunk_index,quote_count,markets',sport:'eq.'+sport,provider_event_id:'eq.'+eventId,order:'chunk_index.asc'});
    const chunks=await read('prop_shop_odds_board_chunks?'+query);
    if(!chunks.length)return [];
    if(chunks.some((c,i)=>c.provider_event_id!==String(eventId)||c.fetched_at!==chunks[0].fetched_at||c.chunk_index!==i||!Array.isArray(c.markets)||c.markets.length!==c.quote_count))throw Error('Odds refresh in progress; retry shortly');
    return chunks.flatMap(c=>c.markets);
   });
   return rows.filter(q=>String(q.provider_event_id)===String(eventId)&&(!q.bookmaker||q.bookmaker==='hardrockbet')&&isFresh(q,clock())).map(q=>({...q,sport,provider:'PropLine',bookmaker:'hardrockbet',...(snapshot?{board_generation:snapshot.version}:{})}));
  }
  return {events,board,nbaGenerationState,clear:()=>{revision++;cache.clear();nbaBoards.clear();nbaGeneration=null;nbaManifestUsable=false;}};
 }
 // Per-game, request-ordered cache. A failed refresh preserves only display
 // evidence; it never supplies an actionable quote. A successful empty result
 // immediately removes the old board. Clearing invalidates outstanding work.
 function createNBAQuoteCache(){
  let serial=0;const active=new Map(),boards=new Map();
  function begin(ids){const token=++serial;for(const id of ids)active.set(String(id),token);return token;}
  function finish(token,id,rows){
   id=String(id);if(active.get(id)!==token)return false;
   if(Array.isArray(rows))boards.set(id,rows.filter(q=>String(q.game_id)===id).map(q=>({...q,refresh_failed:false})));
   else if(boards.has(id))boards.set(id,boards.get(id).map(q=>({...q,refresh_failed:true})));
   return true;
  }
  function snapshot(now=Date.now()){return [...boards.values()].flat().filter(q=>Date.parse(q.commence_time)>now);}
  function clear(){serial++;active.clear();boards.clear();}
  return {begin,finish,snapshot,clear};
 }
 // One observed NBA generation for every current price; old rows survive
 // only for last-confirmed display. No new network request is needed.
 function currentNBAQuotes(rows,state){
  return (rows||[]).map(q=>state?.available===true&&typeof state.version==='string'&&q.board_generation===state.version?q:{...q,refresh_failed:true});
 }
 function matchEvent(game,events){
  const starts=Date.parse(game.date||game.kickoff_at||game.commence_time);
  if(!Number.isFinite(starts))return null;
  const teamKey=game.kickoff_at?nflTeamKey:normalizeTeam;
  const matches=events.filter(e=>teamKey(e.home)===teamKey(game.home)&&teamKey(e.away)===teamKey(game.away)&&Math.abs(Date.parse(e.commence_time)-starts)<=7200000);
  return matches.length===1?matches[0]:null;
 }

 // Full-game, main-line quotes only. Pair opposing sides on exactly the
 // same event and line; never infer a price or choose among ambiguous mains.
 function gameMarket(event,rows,now=Date.now()){
  const market={},used=[];
  if(!event?.provider_event_id||!event.home||!event.away||Date.parse(event.commence_time)<=now)return {market,groups:[],observedAt:null};
  const valid=(rows||[]).filter(q=>q.provider_event_id===event.provider_event_id&&q.home===event.home&&q.away===event.away&&Date.parse(q.commence_time)===Date.parse(event.commence_time)&&q.bookmaker==='hardrockbet'&&q.line_type==='main'&&!q.player_name&&isFresh(q,now)&&Math.abs(q.american_odds)<=100000);
  const side=(code,name)=>{const matches=valid.filter(q=>q.market===code&&q.side===name);
   if(!matches.length||new Set(matches.map(q=>JSON.stringify([q.line,q.american_odds]))).size!==1)return null;
   return matches.sort((a,b)=>Date.parse(b.observed_at)-Date.parse(a.observed_at))[0];};
  const groups=[];
  const pair=(code,a,b,check,apply)=>{const x=side(code,a),y=side(code,b);if(!x||!y||!check(x,y))return;apply(x,y);groups.push(code);used.push(x,y);};
  pair('h2h',event.home,event.away,(x,y)=>x.line===null&&y.line===null,(x,y)=>Object.assign(market,{homeML:x.american_odds,awayML:y.american_odds}));
  pair('spreads',event.home,event.away,(x,y)=>Number.isFinite(x.line)&&Number.isFinite(y.line)&&Math.abs(x.line)<=40&&x.line===-y.line,(x,y)=>Object.assign(market,{homeSpread:x.line,homeATS:x.american_odds,awayATS:y.american_odds}));
  pair('totals','Over','Under',(x,y)=>Number.isFinite(x.line)&&x.line===y.line&&x.line>0&&x.line<=400&&(valid[0]?.sport!=='basketball_nba'||x.line>=100),(x,y)=>Object.assign(market,{total:x.line,over:x.american_odds,under:y.american_odds}));
  return {market,groups,observedAt:used.length?new Date(Math.min(...used.map(q=>Date.parse(q.observed_at)))).toISOString():null};
 }
 async function loadGameMarket(sport,game,{client=root.PropShopPrivateOdds?.client,signedIn=()=>root.CookGameCaptureConfig?.signedIn?.()===true,clock=Date.now,timeout=8000}={}){
  const empty=reason=>({market:{},groups:[],observedAt:null,reason});
  if(!client||!signedIn())return empty('Private odds unavailable; independent simulation only.');
  const epoch=gameSessionEpoch();
  let timer;
  try{
   const read=async()=>{const event=matchEvent(game,await client.events(sport));if(!event)return empty('No unique matching Hard Rock event.');
    if(epoch!==gameSessionEpoch()||!signedIn())return empty('Private odds session ended.');
    const rows=await client.board(sport,event.provider_event_id);if(epoch!==gameSessionEpoch()||!signedIn())return empty('Private odds session ended.');
    const result=gameMarket(event,rows,clock());
    if(sport==='basketball_nba'&&typeof client.nbaGenerationState==='function'){
     const state=client.nbaGenerationState();
     if(!state.available||rows.some(q=>q.board_generation!==state.version))return empty('Private odds generation changed; independent simulation only.');
     return {...result,boardGeneration:state.version,reason:result.groups.length?null:'No fresh paired main game markets.'};
    }
    return {...result,reason:result.groups.length?null:'No fresh paired main game markets.'};};
   return await Promise.race([read(),new Promise(resolve=>{timer=setTimeout(()=>resolve(empty('Private odds timed out; independent simulation only.')),timeout);})]);
  }catch(_){return empty('Private odds temporarily unavailable; independent simulation only.');}finally{clearTimeout(timer);}
 }
 function gameMarketNote(quote){
  if(!quote?.groups?.length)return quote?.reason||'Independent simulation only; no fresh matched game odds.';
  const labels={h2h:'moneyline',spreads:'spread',totals:'total'};
  return 'Hard Rock pregame snapshot · '+quote.groups.map(k=>labels[k]).join(', ')+' · oldest quote '+new Date(quote.observedAt).toLocaleString()+'. Missing or unmatched markets are omitted. Prices do not change the simulation draws.';
 }

 // The NBA explorer must describe the authenticated quotes actually loaded,
 // not the retired public board or a historical provider error.
 function nbaExplorerStatus({signedIn=false,gameId=null,gameSnapshot=null,propQuotes=[],generationState,now=Date.now()}={}){
  const suffix=' Matchup research does not require sportsbook odds.';
  if(!signedIn)return 'Hard Rock private odds: sign in to check current prices.'+suffix;
  const selected=gameId!=null&&String(gameId)!=='';
  if(generationState!==undefined)propQuotes=currentNBAQuotes(propQuotes,generationState);
  const matches=(propQuotes||[]).filter(q=>!q.refresh_failed&&q.bookmaker==='hardrockbet'&&isFresh(q,now)&&(!selected||String(q.game_id)===String(gameId)));
  const details=[];
  const stamp=Date.parse(gameSnapshot?.observedAt),tip=Date.parse(gameSnapshot?.tipoff);
  const groups=(gameSnapshot?.groups||[]).filter(k=>['h2h','spreads','totals'].includes(k));
  if((generationState===undefined||generationState?.available===true&&gameSnapshot?.boardGeneration===generationState.version)&&selected&&String(gameSnapshot?.gameId)===String(gameId)&&groups.length&&Number.isFinite(stamp)&&stamp<=now&&now-stamp<900000&&tip>now){
   const labels={h2h:'moneyline',spreads:'spread',totals:'total'};
   details.push('Selected game: '+[...new Set(groups)].map(k=>labels[k]).join(', ')+' · oldest paired quote '+Math.floor((now-stamp)/60000)+' min old.');
  }
  if(matches.length)details.push(matches.length+' fresh matched player quotes '+(selected?'for the selected game.':'across loaded games.'));
  if((propQuotes||[]).some(q=>q.refresh_failed&&isFresh(q,now)&&(!selected||String(q.game_id)===String(gameId))))details.push('Some prices are last confirmed only; refresh failed.');
  if(!details.length)details.push('No fresh prices confirmed '+(selected?'for the selected game.':'yet.')+' Open the private odds board or run a simulation with automatic odds to check.');
  return 'Hard Rock private odds: '+details.join(' ')+suffix;
 }
 function nbaBridge(game,rows,historicalGames,rosterData){
  if(!game||!rosterData?.teams)return [];
  const nameIDs=new Map();
  const sides=[game.home,game.away];
  for(const g of historicalGames||[])for(const p of g.players||[]){
   if(!sides.includes(p.team)||!(rosterData.teams[p.team]||[]).map(String).includes(String(p.id)))continue;
   const k=nameKey(p.name);if(!k)continue;
   if(!nameIDs.has(k))nameIDs.set(k,new Set());nameIDs.get(k).add(String(p.id));
  }
  const out=[];
  for(const r of rows){
   if(!r.player_name)continue;
   const milestone=r.line_type==='milestone'&&Number.isSafeInteger(r.threshold)&&r.threshold>0;
   const line=milestone?r.threshold-.5:r.line,side=milestone?'over':String(r.side).toLowerCase();
   if(!['over','under'].includes(side)||!Number.isFinite(line)||line<=0)continue;
   const ids=nameIDs.get(nameKey(r.player_name));
   if(ids?.size!==1)continue;
   out.push({game_id:String(game.id),player_id:[...ids][0],market:r.market,side,line,
     american_odds:r.american_odds,bookmaker:'hardrockbet',observed_at:r.observed_at,line_type:r.line_type,
     display_selection:milestone?r.side:r.side+' '+r.line,commence_time:r.commence_time,board_generation:r.board_generation});
  }
  return out;
 }
 // For cards, only attach a quote for the precise model selection. An integer
 // milestone is equivalent to a half-point over for integer-valued statistics.
 // A main quote is accepted only when all fresh rows agree on exact line and price.
 function uniqueMain(rows,now=Date.now()){
  const matches=rows.filter(q=>!q.refresh_failed&&q.bookmaker==='hardrockbet'&&q.line_type==='main'&&isFresh(q,now)&&Math.abs(q.american_odds)<=100000);
  if(!matches.length||new Set(matches.map(q=>JSON.stringify([q.line,q.american_odds]))).size!==1)return null;
  return matches.sort((a,b)=>Date.parse(b.observed_at)-Date.parse(a.observed_at))[0];
 }
 function mainState(matches,now){
  if(!matches.length)return {status:'missing'};
  const fresh=matches.filter(q=>isFresh(q,now)&&Math.abs(q.american_odds)<=100000);
  if(fresh.length&&fresh.every(q=>q.refresh_failed)){
   if(new Set(fresh.map(q=>JSON.stringify([q.line,q.american_odds]))).size!==1)return {status:'ambiguous'};
   const quote=fresh.sort((a,b)=>Date.parse(b.observed_at)-Date.parse(a.observed_at))[0];return {status:'held',quote,ageMinutes:Math.max(0,Math.floor((now-Date.parse(quote.observed_at))/60000))};
  }
  if(fresh.length){
   if(new Set(fresh.map(q=>JSON.stringify([q.line,q.american_odds]))).size!==1)return {status:'ambiguous'};
   return {status:'fresh',quote:fresh.sort((a,b)=>Date.parse(b.observed_at)-Date.parse(a.observed_at))[0]};
  }
  const observed=matches.map(q=>Date.parse(q.observed_at)).filter(Number.isFinite);
  return observed.length?{status:'stale',ageMinutes:Math.max(0,Math.floor((now-Math.max(...observed))/60000))}:{status:'stale',ageMinutes:null};
 }
 function mainNBAQuote(candidate,quotes,now=Date.now()){
  const market=NBA_MARKET[candidate.market]||candidate.market;
  return uniqueMain((quotes||[]).filter(q=>q.game_id===String(candidate.gameId)&&q.player_id===String(candidate.playerId)&&q.market===market&&q.side===candidate.side&&Number.isFinite(q.line)&&q.line>=.5&&q.line<=400&&Number.isInteger(q.line*2)),now);
 }
 function mainNBAQuoteState(candidate,quotes,now=Date.now()){
  const market=NBA_MARKET[candidate.market]||candidate.market;
  return mainState((quotes||[]).filter(q=>q.bookmaker==='hardrockbet'&&q.line_type==='main'&&q.game_id===String(candidate.gameId)&&q.player_id===String(candidate.playerId)&&q.market===market&&q.side===candidate.side&&Number.isFinite(q.line)&&q.line>=.5&&q.line<=400&&Number.isInteger(q.line*2)),now);
 }
 function mainNFLQuote(row,quotes,now=Date.now()){
  const market=({passYards:'pass_yds',passTDs:'pass_tds',rushYards:'rush_yds',recYards:'rec_yds'})[row?.market]||row?.market;
  if(!row?.p?.player||!['pass_yds','pass_tds','rush_yds','rec_yds','receptions','anytime_td'].includes(market))return null;
  const td=market==='anytime_td';
  const q=uniqueMain((quotes||[]).filter(q=>q.market===market&&strictNameKey(q.player_name)===strictNameKey(row.p.player)&&(td?q.side==='Yes':String(q.side).toLowerCase()===(row.side==='under'?'under':'over')&&Number.isFinite(q.line)&&q.line>=0&&q.line<=10000&&Number.isInteger(q.line*2))),now);
  return q?{...q,display_selection:td?'Anytime TD':q.side+' '+q.line}:null;
 }
 function mainNFLQuoteState(row,quotes,now=Date.now()){
  const market=({passYards:'pass_yds',passTDs:'pass_tds',rushYards:'rush_yds',recYards:'rec_yds'})[row?.market]||row?.market;
  if(!row?.p?.player||!['pass_yds','pass_tds','rush_yds','rec_yds','receptions','anytime_td'].includes(market))return {status:'missing'};
  const td=market==='anytime_td';
  const state=mainState((quotes||[]).filter(q=>q.bookmaker==='hardrockbet'&&q.line_type==='main'&&q.market===market&&strictNameKey(q.player_name)===strictNameKey(row.p.player)&&(td?q.side==='Yes':String(q.side).toLowerCase()===(row.side==='under'?'under':'over')&&Number.isFinite(q.line)&&q.line>=0&&q.line<=10000&&Number.isInteger(q.line*2))),now);
  return state.status==='fresh'?{...state,quote:{...state.quote,display_selection:td?'Anytime TD':state.quote.side+' '+state.quote.line}}:state;
 }
 function exactNBAQuote(candidate,line,quotes,now=Date.now()){
  const market=NBA_MARKET[candidate.market]||candidate.market;
  const matches=(quotes||[]).filter(q=>!q.refresh_failed&&q.game_id===String(candidate.gameId)&&q.player_id===String(candidate.playerId)&&q.market===market&&q.side===candidate.side&&q.line===line&&q.bookmaker==='hardrockbet'&&isFresh(q,now));
  if(!matches.length)return null;
  const order={main:0,alternate:1,milestone:2};
  const rank=q=>order[q.line_type]??1;
  const best=Math.min(...matches.map(rank));
  const chosen=matches.filter(q=>rank(q)===best);
  if(new Set(chosen.map(q=>q.american_odds)).size!==1)return null;
  return chosen.sort((a,b)=>Date.parse(b.observed_at)-Date.parse(a.observed_at))[0];
 }
 function exactNFLQuote(row,alt,quotes,now=Date.now()){
  const market=({passYards:'pass_yds',passTDs:'pass_tds',rushYards:'rush_yds',recYards:'rec_yds'})[row?.market]||row?.market;
  if(!row?.p?.player||!['pass_yds','pass_tds','rush_yds','rec_yds','receptions','anytime_td'].includes(market))return null;
  const td=market==='anytime_td',under=row.side==='under';
  const threshold=td?null:under?alt?.line:Number.isSafeInteger(alt?.line)?alt.line-.5:null;
  if(!td&&!Number.isFinite(threshold))return null;
  const candidates=(quotes||[]).filter(q=>{
   if(q.bookmaker!=='hardrockbet'||q.market!==market||strictNameKey(q.player_name)!==strictNameKey(row.p.player)||!isFresh(q,now))return false;
   if(td)return q.side==='Yes';
   if(q.line_type==='milestone')return !under&&q.threshold===alt.line;
   return String(q.side).toLowerCase()===(under?'under':'over')&&q.line===threshold;
  });
  const rank=q=>q.line_type==='main'?0:q.line_type==='milestone'?2:1;
  if(!candidates.length)return null;
  const best=Math.min(...candidates.map(rank)),chosen=candidates.filter(q=>rank(q)===best);
  if(new Set(chosen.map(q=>q.american_odds)).size!==1)return null;
  const q=chosen.sort((a,b)=>Date.parse(b.observed_at)-Date.parse(a.observed_at))[0];
  return {...q,display_selection:td?'Anytime TD':q.line_type==='milestone'?q.side:q.side+' '+q.line};
 }
 function mount(){
  const loc=root.location?.pathname||'';
  if(!/(?:\/|index\.html|nba\.html)$/.test(loc)||document.getElementById('prop-shop-private-odds'))return;
  const sport=loc.endsWith('nba.html')?'basketball_nba':'football_nfl';
  const auth=()=>root.CookGameCaptureConfig;
  const client=createClient({credential:()=>auth()?.credential()});
  root.PropShopPrivateOdds.client=client;
  const details=document.createElement('details');details.id='prop-shop-private-odds';details.className='private-odds-panel';details.style.cssText='margin:12px 0;padding:12px;border:1px solid #49645a;border-radius:10px';
  const summary=document.createElement('summary');summary.textContent='Hard Rock Bet · private pregame odds';details.append(summary);
  const status=document.createElement('p');status.className='muted';status.setAttribute('role','status');
  const games=document.createElement('select');games.setAttribute('aria-label','Odds game');
  const markets=document.createElement('select');markets.setAttribute('aria-label','Odds market');
  const search=document.createElement('input');search.type='search';search.placeholder='Find a player or team';search.setAttribute('aria-label','Filter odds');
  const refresh=document.createElement('button');refresh.type='button';refresh.textContent='Refresh from cache';
  const controls=document.createElement('div');controls.style.cssText='display:none;flex-wrap:wrap;gap:8px;margin:8px 0;';
  const setControlsVisible=visible=>{controls.hidden=!visible;controls.style.display=visible?'flex':'none'};
  for(const el of [games,markets,search,refresh]){el.style.maxWidth='100%';controls.append(el)}
  const output=document.createElement('div');output.style.overflowX='auto';const availability=document.createElement('p');availability.className='muted';availability.textContent='Confirm exact lines and regional availability in your Hard Rock app.';details.append(status,availability,controls,output);
  const main=document.querySelector('main')||document.querySelector('.wrap')||document.body;main.prepend(details);
  let boardRows=[],eventRows=[],seq=0;const clear=()=>{seq++;client.clear();boardRows=[];eventRows=[];games.replaceChildren();markets.replaceChildren();output.replaceChildren();setControlsVisible(false);status.textContent='Sign in with your existing simulator account to view private odds. Public matchup research is unchanged.'};
  const option=(select,value,label)=>{const o=document.createElement('option');o.value=value;o.textContent=label;select.append(o)};
  function render(){
   output.replaceChildren();
   const term=search.value.trim().toLowerCase();
   const visibleRows=sport==='basketball_nba'?currentNBAQuotes(boardRows,client.nbaGenerationState()).filter(q=>!q.refresh_failed):boardRows;
   const filtered=visibleRows.filter(q=>q.line_type==='main'&&isFresh(q,Date.now())&&q.market===markets.value&&(!term||String(q.player_name||q.side).toLowerCase().includes(term)));
   if(!filtered.length){output.textContent='No fresh matching quotes. Try another market or player.';return}
   filtered.sort((a,b)=>String(a.player_name||a.side).localeCompare(String(b.player_name||b.side))||((a.line??a.threshold??0)-(b.line??b.threshold??0))||String(a.side).localeCompare(String(b.side)));
   const table=document.createElement('table');table.style.width='100%';table.setAttribute('aria-label','Current Hard Rock odds');
   const header=document.createElement('tr');
   for(const title of ['Player / team','Line','Odds','Type']){const th=document.createElement('th');th.scope='col';th.textContent=title;header.append(th)}
   table.append(header);
   for(const row of filtered.slice(0,120)){
    const tr=document.createElement('tr');
    const line=row.threshold!=null?row.side:row.line!=null?row.side+' '+row.line:row.side;
    for(const v of [row.player_name||(['h2h','spreads'].includes(row.market)?row.side:'Game'),line,row.american_odds>0?'+'+row.american_odds:String(row.american_odds),row.line_type==='main'?'Main':'Alternate']){
     const cell=document.createElement('td');cell.textContent=v;tr.append(cell);
    }
    table.append(tr);
   }
   output.append(table);
   if(filtered.length>120){const p=document.createElement('p');p.className='muted';p.textContent='Showing 120 of '+filtered.length+' quotes. Search for a player to see their full market.';output.append(p)}
  }
  async function select(){
   const id=games.value,token=++seq;if(!id)return;
   boardRows=[];output.replaceChildren();status.textContent='Reading the private cached board…';
   try{
    const rows=await client.board(sport,id);if(token!==seq||!auth()?.signedIn?.())return;
    boardRows=rows;const previous=markets.value;markets.replaceChildren();
    const values=[...new Set(rows.map(q=>q.market))];
    values.sort((a,b)=>(a===(sport==='basketball_nba'?'points':'rec_yds')?-1:b===(sport==='basketball_nba'?'points':'rec_yds')?1:0)||String(a).localeCompare(String(b)));
    for(const m of values)option(markets,m,LABELS[m]||m);
    if(values.includes(previous))markets.value=previous;
    const last=Math.max(...rows.map(q=>Date.parse(q.observed_at)));
    status.textContent=rows.length?'Hard Rock Bet · newest quote '+new Date(last).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})+' · '+rows.length+' fresh outcomes.':'No fresh pregame quotes available.';
    render();
   }catch(e){if(token===seq)status.textContent=e.message||'Private odds unavailable';}
  }
  async function load(){
   if(!auth()?.signedIn?.()){clear();return}
   if(!details.open){status.textContent='Signed in · open to view the shared pregame board.';setControlsVisible(false);return}
   const token=++seq;status.textContent='Checking private odds…';setControlsVisible(true);output.replaceChildren();
   try{
    const previous=games.value;eventRows=await client.events(sport);if(token!==seq)return;
    games.replaceChildren();for(const e of eventRows)option(games,e.provider_event_id,e.away+' @ '+e.home);
    if(eventRows.some(e=>e.provider_event_id===previous))games.value=previous;
    if(!eventRows.length){boardRows=[];markets.replaceChildren();status.textContent='No fresh pregame board available. Automatic refresh will retry.';return}
    await select();
   }catch(e){if(token===seq)status.textContent=e.message||'Private odds unavailable'}
  }
  details.addEventListener('toggle',()=>{if(details.open)load()});
  root.addEventListener('prop-shop-auth-change',()=>{clear();load();for(const el of document.querySelectorAll('[data-private-game-result]')){el.textContent='Private odds session changed; run the simulation again.';delete el.dataset.privateGameResult;}for(const el of document.querySelectorAll('[data-private-game-status]'))el.textContent='Private odds session changed; run the simulation again.';});
  games.addEventListener('change',select);markets.addEventListener('change',render);search.addEventListener('input',render);
  refresh.addEventListener('click',()=>{client.clear();load()});
  clear();load();
  // Re-check expiry even when the panel remains open. Client requests are
  // Supabase cache reads only and never consume provider quota.
  root.setInterval?.(()=>{if(!auth()?.signedIn?.()){if(eventRows.length||boardRows.length)clear();return}if(details.open){render();load()}},60000);
  root.addEventListener('pagehide',()=>client.clear());
 }
 return {createClient,createNBAQuoteCache,currentNBAQuotes,matchEvent,nbaBridge,mainNBAQuote,mainNBAQuoteState,mainNFLQuote,mainNFLQuoteState,exactNBAQuote,exactNFLQuote,isFresh,gameMarket,loadGameMarket,gameMarketNote,nbaExplorerStatus,gameSessionEpoch,mount};
});

