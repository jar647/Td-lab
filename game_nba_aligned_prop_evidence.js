'use strict';
// Private NBA research only. Never publish this receipt (it contains player
// draw evidence). Caller authenticates roster, crosswalk sources and the
// immutable private publication timestamp; a digest isn't proof of time.
const crypto=require('node:crypto');
const zlib=require('node:zlib');
const N=100000,AGE=300000,VERSION='nba-aligned-prop-evidence-v2';
const MARKETS={player_points:'points',player_rebounds:'rebounds',player_assists:'assists',
 player_points_rebounds_assists:'PRA',player_points_rebounds:'Points + Rebounds',
 player_points_assists:'Points + Assists',player_rebounds_assists:'Rebounds + Assists',
 player_threes:'threes',player_steals:'steals',player_blocks:'blocks',player_blocks_steals:'Steals + Blocks'};
const CORE_MARKETS=Object.keys(MARKETS).slice(0,3);
const COMPONENTS={'PRA':['points','rebounds','assists'],'Points + Rebounds':['points','rebounds'],
 'Points + Assists':['points','assists'],'Rebounds + Assists':['rebounds','assists'],'Steals + Blocks':['steals','blocks']};
const SUM='sum1',B64=/^[A-Za-z0-9+/]+={0,2}$/;
function selectedMarkets(keys){
 if(!Array.isArray(keys)||!keys.length||new Set(keys).size!==keys.length||keys.some(k=>typeof k!=='string'||!Object.hasOwn(MARKETS,k)))fail();
 return keys.map(k=>MARKETS[k]);
}
const stamp=x=>typeof x==='string'&&/(?:Z|[+-]\d\d:\d\d)$/.test(x)?Date.parse(x):NaN;
const iso=x=>new Date(x).toISOString();
const id=x=>typeof x==='string'&&/^\d+$/.test(x);
const pid=x=>typeof x==='string'&&/^nba:\d+$/.test(x);
const hash=x=>crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex');
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const finite=Number.isFinite;
const exactName=x=>typeof x==='string'?x.normalize('NFC').trim().replace(/\s+/g,' ').toLowerCase():null;
const fail=()=>{throw Error('Aligned evidence unavailable');};
const same=(a,b)=>a&&b&&a.game_id===b.game_id&&a.home_team===b.home_team&&a.away_team===b.away_team&&stamp(a.starts_at)===stamp(b.starts_at);
function fixture(game){
 const f={game_id:String(game?.id??''),home_team:game?.home,away_team:game?.away,starts_at:game?.date};
 if(!id(f.game_id)||!f.home_team||!f.away_team||f.home_team===f.away_team||!finite(stamp(f.starts_at)))fail();
 return f;
}
function identityMap(game,roster,crosswalk,started){
 const f=fixture(game),tip=stamp(f.starts_at),at=stamp(roster?.generated_at);
 if(!same(f,crosswalk)||!(crosswalk.provider_event_id===null||id(crosswalk.provider_event_id))||!finite(at)||at>started||started-at>72*3600000||
    !Array.isArray(crosswalk.players)||crosswalk.players.length>50)fail();
 const memberships=new Map();
 for(const team of [f.home_team,f.away_team]){
  const ids=roster.teams?.[team];
  if(!Array.isArray(ids)||!ids.length)fail();
  for(const raw of ids){const key=String(raw);if(!id(key)||memberships.has(key))fail();memberships.set(key,team);}
 }
 const byProvider=new Map(),byModel=new Set();
 for(const p of crosswalk.players){
  if(!pid(p.provider_player_id)||!id(p.model_player_id)||byProvider.has(p.provider_player_id)||byModel.has(p.model_player_id)||
    memberships.get(p.model_player_id)!==p.team||typeof p.source!=='string'||!p.source.trim()||typeof p.name_key!=='string'||!p.name_key.trim()||
    !finite(stamp(p.verified_at))||stamp(p.verified_at)>started||!finite(stamp(p.valid_until))||stamp(p.valid_until)<=started)fail();
  byProvider.set(p.provider_player_id,p);byModel.add(p.model_player_id);
 }
 return byProvider;
}
function pack(values,participation=false){
 if(!Array.isArray(values)||values.length!==N)fail();
 const b=Buffer.alloc(N*2);let max=0;
 for(let i=0;i<N;i++){
  const v=values[i];
  if(participation){if(!finite(v)||v<0||v>80)fail();b.writeUInt16LE(v>0?1:0,i*2);max=Math.max(max,v>0?1:0);}
  else {if(!Number.isSafeInteger(v)||v<0||v>65535)fail();b.writeUInt16LE(v,i*2);max=Math.max(max,v);}
 }
 // The legacy uint16 vector remains a valid representation. Only choose a
 // bitpacked representation if it is shorter; never round or truncate a draw.
 const encode=raw=>zlib.deflateRawSync(raw,{level:9}).toString('base64');
 let best=encode(b),width=Math.max(1,32-Math.clz32(max));
 for(const w of new Set([width,...(width<8?[8]:[])])){
  if(w>=16)continue;
  const raw=Buffer.alloc(N*w/8);let a=0,n=0,j=0;
  for(let i=0;i<N;i++){
   a|=b.readUInt16LE(i*2)<<n;n+=w;
   while(n>=8){raw[j++]=a&255;a>>>=8;n-=8;}
  }
  if(n||a||j!==raw.length)fail();
  const candidate=`b1:${w}:${encode(raw)}`;
  if(candidate.length<best.length)best=candidate;
 }
 return best;
}
function unpack(s){
 if(typeof s!=='string'||s.length>400000)fail();
 const m=/^b1:([1-9]|1[0-5]):([A-Za-z0-9+/]+={0,2})$/.exec(s),w=m?Number(m[1]):16,encoded=m?m[2]:s;
 if(!B64.test(encoded))fail();
 const compressed=Buffer.from(encoded,'base64');if(compressed.toString('base64')!==encoded)fail();
 const length=N*w/8,{buffer:raw,engine}=zlib.inflateRawSync(compressed,{maxOutputLength:length,info:true});
 if(raw.length!==length||engine.bytesWritten!==compressed.length)fail();
 if(w===16)return raw;
 const out=Buffer.alloc(N*2),mask=(1<<w)-1;let a=0,n=0,j=0;
 for(let i=0;i<N;i++){
  while(n<w){a|=raw[j++]<<n;n+=8;}
  out.writeUInt16LE(a&mask,i*2);a>>>=w;n-=w;
 }
 if(n||a||j!==raw.length)fail();
 return out;
}
function marketVector(markets,market){
 const m=markets?.[market];if(!m)fail();
 if(m.values!==SUM)return unpack(m.values);
 // Fixed same-player component list; no arbitrary references, recursive
 // aliases, or implicit eligibility for an unqualified market.
 if(!Object.hasOwn(COMPONENTS,market))fail();
 const parts=COMPONENTS[market].map(k=>{const p=markets[k];if(!p||p.values===SUM)fail();return unpack(p.values);});
 const out=Buffer.alloc(N*2);
 for(let i=0;i<N*2;i+=2){const v=parts.reduce((s,p)=>s+p.readUInt16LE(i),0);if(v>65535)fail();out.writeUInt16LE(v,i);}
 return out;
}
function eligibility(row){
 const role=row.roleEvidence;
 return row.eligible===true&&row.reviewRequired===false&&role?.eligible===true&&role.roleStatus==='SUPPORTED'&&
   String(role.playerId)===String(row.playerId)&&role.team===row.team&&['NOT LISTED','ACTIVE','AVAILABLE','PROBABLE'].includes(role.status)&&
   Array.isArray(role.holdReasons)&&role.holdReasons.length===0;
}
// Accept only the in-memory output of the trusted, single game-first run.
// Exported separately for deterministic tests; never accept it from a client.
function sealAligned(game,roster,crosswalk,analysis,started,finished,marketKeys=CORE_MARKETS){
 const selected=selectedMarkets(marketKeys);
 const f=fixture(game),tip=stamp(f.starts_at),g=analysis?.gameOutcomes;
 if(!finite(started)||!finite(finished)||started>finished||finished>=tip||
    game.status!=='STATUS_SCHEDULED'||analysis?.reason!==null||stamp(analysis.generatedAt)!==started||
    !g||g.gameId!==f.game_id||g.homeTeam!==f.home_team||g.awayTeam!==f.away_team||stamp(g.date)!==tip||
    g.status!==game.status||typeof g.outcomeSetId!=='string'||!g.outcomeSetId||
    !analysis.model||!analysis.inputTimes||Object.keys(analysis.inputTimes).length!==3||
    !['games','injuries','rosters'].every(k=>finite(stamp(analysis.inputTimes[k]))&&stamp(analysis.inputTimes[k])<=started&&g.inputTimes?.[k]===analysis.inputTimes[k])||
    analysis.inputTimes.rosters!==roster.generated_at||!Array.isArray(analysis.rows)||!analysis.playerMinutes)fail();
 const byProvider=identityMap(game,roster,crosswalk,started);
 const players=[];
 const home=pack(g.home),away=pack(g.away);
 for(let i=0;i<N;i++)if(g.home[i]===g.away[i])fail();
 for(const [provider,p] of byProvider){
  if(stamp(p.valid_until)<=finished)continue;
  const rows=analysis.rows.filter(r=>String(r.playerId)===p.model_player_id&&Object.values(MARKETS).includes(r.market));
  const minutes=analysis.playerMinutes[p.model_player_id];
  const markets={};
  for(const market of selected){
   const group=rows.filter(r=>r.market===market);
   if(group.some(r=>r.gameId!==f.game_id||r.team!==p.team||exactName(r.name)!==p.name_key||r.outcomeSetId!==g.outcomeSetId||
      !['over','under'].includes(r.side)||!['games','injuries','rosters'].every(k=>r.inputTimes?.[k]===analysis.inputTimes[k]))||
      new Set(group.map(r=>r.side)).size!==group.length)fail();
   const accepted=group.filter(eligibility);
   if(!accepted.length)continue;
   // Both directions must preserve the identical ordered draw outcomes.
   if(group.some(r=>r.samples!==group[0].samples))fail();
   const values=pack(group[0].samples);
   if(Object.hasOwn(COMPONENTS,market)){
    const components=COMPONENTS[market].map(m=>{
     const c=rows.filter(r=>r.market===m);
     if(!c.length||new Set(c.map(r=>r.side)).size!==c.length||c.some(r=>r.gameId!==f.game_id||
       r.team!==p.team||exactName(r.name)!==p.name_key||r.outcomeSetId!==g.outcomeSetId||
       !['over','under'].includes(r.side)||!['games','injuries','rosters'].every(k=>r.inputTimes?.[k]===analysis.inputTimes[k])||
       r.samples!==c[0].samples))fail();
     if(!Array.isArray(c[0].samples)||c[0].samples.length!==N||c[0].samples.some(v=>!Number.isSafeInteger(v)||v<0||v>65535))fail();
     return c[0].samples;
    });
    for(let i=0;i<N;i++)if(group[0].samples[i]!==components.reduce((sum,c)=>sum+c[i],0))fail();
   }
   if(!Array.isArray(minutes)||minutes.length!==N||minutes.some((v,i)=>v===0&&group[0].samples[i]!==0))fail();
   markets[market]={sides:accepted.map(r=>r.side).sort(),values};
  }
  // All selected markets were independently checked above. Replace a
  // combined vector only when every exact component already exists in this
  // same player's eligible market map; otherwise retain its own vector.
  for(const [m,parts] of Object.entries(COMPONENTS))if(Object.hasOwn(markets,m)&&parts.every(k=>Object.hasOwn(markets,k))){
   const original=unpack(markets[m].values);
   markets[m].values=SUM;
   if(!marketVector(markets,m).equals(original))fail();
  }
  if(!Object.keys(markets).length)continue;
  players.push({provider_player_id:provider,model_player_id:p.model_player_id,team:p.team,name_key:p.name_key,
   verified_at:p.verified_at,valid_until:p.valid_until,source:p.source,
   participation:pack(minutes,true),markets});
 }
 const data={schema:VERSION,status:'RESEARCH_ONLY',promotion:false,draws:N,fixture:f,
  provider_event_id:crosswalk.provider_event_id,outcome_set:g.outcomeSetId,model:analysis.model,
  started_at:iso(started),completed_at:iso(finished),input_times:analysis.inputTimes,home,away,players};
 return {...data,digest:hash(data)};
}
function captureAligned(game,feed,injuries,roster,context,crosswalk,clock=Date.now,marketKeys=CORE_MARKETS){
 selectedMarkets(marketKeys);
 const started=clock();
 // Run identity checks before the expensive simulation, even if no props
 // survive. Odds and candidate lines never enter the model.
 identityMap(game,roster,crosswalk,started);
 const matches=Array.isArray(feed?.games)?feed.games.filter(g=>String(g.id)===String(game.id)):[];
 if(game.status!=='STATUS_SCHEDULED'||started>=stamp(game.date)||matches.length!==1||
    matches[0].status!==game.status||!same(fixture(game),fixture(matches[0])))fail();
 const analysis=require('./nba_game_first').analyze(game,feed,injuries,roster,context,started,
  {count:N,mainOnly:true,includeUnderResearch:true,includeAlignedParticipation:true});
 return sealAligned(game,roster,crosswalk,analysis,started,clock(),marketKeys);
}
function evaluateAligned(receipt,publication,ticket,capturedAt,asOf){
 const hold=status=>({status,joint:null});
 try{
  const {digest,...data}=receipt;
  const now=stamp(asOf),capture=stamp(capturedAt),pub=stamp(publication?.published_at),start=stamp(receipt.fixture?.starts_at);
  if(receipt.schema!==VERSION||receipt.status!=='RESEARCH_ONLY'||receipt.promotion!==false||receipt.draws!==N||
     !hex(digest)||hash(data)!==digest||!(receipt.provider_event_id===null||id(receipt.provider_event_id))||!Array.isArray(receipt.players)||receipt.players.length>50||
     !finite(now)||!finite(capture)||capture>now||now-capture>AGE||!finite(start)||now>=start||
     !finite(stamp(receipt.started_at))||!finite(stamp(receipt.completed_at))||stamp(receipt.started_at)>stamp(receipt.completed_at))return hold('ALIGNED_RECEIPT_UNVERIFIED');
  // This metadata must come from an authenticated *private* immutable store,
  // not an arbitrary user timestamp or public artifact with raw player data.
  if(publication?.status!=='PRIVATE_PREGAME_PUBLICATION_VERIFIED'||publication.receipt_digest!==digest||
     publication.object_digest!==hash(receipt)||!finite(pub)||pub<stamp(receipt.completed_at)||pub+999>capture||pub+999>=start)return hold('PUBLICATION_UNVERIFIED');
  if(ticket?.fixture_ambiguous!==false||!id(ticket?.provider_event_id)||(receipt.provider_event_id!==null&&ticket.provider_event_id!==receipt.provider_event_id)||
     ticket.home!==receipt.fixture.home_team||ticket.away!==receipt.fixture.away_team||stamp(ticket.starts_at)!==start||
     !Array.isArray(ticket.legs)||ticket.legs.length<1||ticket.legs.length>3)return hold('FIXTURE_UNVERIFIED');
  const h=unpack(receipt.home),a=unpack(receipt.away),legs=[],used=new Set(),contracts=new Set(),gameMarkets=new Set();let identityExpiry=Infinity;
  for(const q of ticket.legs){
   const first=stamp(q?.observed),last=stamp(q?.last_observed),key=JSON.stringify([q.market,q.participant,q.side,q.line]);
   if(q.event!==ticket.provider_event_id||!finite(first)||!finite(last)||first>last||last-first>120000||
      first<pub+999||last>capture||now-first>AGE)return hold('QUOTE_CHRONOLOGY_UNVERIFIED');
   if(contracts.has(key))return hold('INVALID_TICKET_MARKET');contracts.add(key);
   if(!Object.hasOwn(MARKETS,q.market)){if(gameMarkets.has(q.market))return hold('INVALID_TICKET_MARKET');gameMarkets.add(q.market);}
   if(Object.hasOwn(MARKETS,q.market)){
    const matches=receipt.players.filter(p=>p.provider_player_id===q.participant);
    if(matches.length!==1||used.has(q.participant))return hold('PLAYER_IDENTITY_UNVERIFIED');
    used.add(q.participant);const p=matches[0],m=p.markets[MARKETS[q.market]];
    if(q.name_key!==p.name_key||typeof p.name_key!=='string'||!p.name_key.trim())return hold('PLAYER_IDENTITY_UNVERIFIED');
    if(!pid(q.participant)||!m||!m.sides.includes(q.side)||!['over','under'].includes(q.side)||
       stamp(p.verified_at)>stamp(receipt.started_at)||!finite(stamp(p.valid_until))||stamp(p.valid_until)<=now||
       !finite(q.line)||q.line<0||!Number.isSafeInteger(q.line*2))return hold('PLAYER_EVIDENCE_HELD');
    identityExpiry=Math.min(identityExpiry,stamp(p.valid_until));
    const v=marketVector(p.markets,MARKETS[q.market]),played=unpack(p.participation);
    legs.push(i=>{const j=i*2,active=played.readUInt16LE(j);if(active>1)fail();if(!active){if(v.readUInt16LE(j)!==0)fail();return 'no_action';}
     const d=(v.readUInt16LE(j)-q.line)*(q.side==='over'?1:-1);return d>0?'win':d<0?'loss':'push';});
   }else if(q.market==='h2h'||q.market==='spreads'){
    if(q.side!==q.participant||![ticket.home,ticket.away].includes(q.side)||
       (q.market==='h2h'?q.line!==null:!finite(q.line)||!Number.isSafeInteger(q.line*2)))return hold('INVALID_TICKET_MARKET');
    legs.push(i=>{const j=i*2,d=(h.readUInt16LE(j)-a.readUInt16LE(j))*(q.side===ticket.home?1:-1)+(q.line??0);
     return d>0?'win':d<0?'loss':'push';});
   }else if(q.market==='totals'){
    if(q.participant!=='game'||!['Over','Under'].includes(q.side)||!finite(q.line)||q.line<0||!Number.isSafeInteger(q.line*2))return hold('INVALID_TICKET_MARKET');
    legs.push(i=>{const j=i*2,d=(h.readUInt16LE(j)+a.readUInt16LE(j)-q.line)*(q.side==='Over'?1:-1);
     return d>0?'win':d<0?'loss':'push';});
   }else return hold('INVALID_TICKET_MARKET');
  }
  if(!used.size)return hold('PLAYER_EVIDENCE_REQUIRED');
  const bins=new Map();let wins=0;
  for(let i=0;i<N;i++){const outcomes=legs.map(fn=>fn(i)),key=outcomes.join('|');bins.set(key,(bins.get(key)||0)+1);if(outcomes.every(x=>x==='win'))wins++;}
  return {status:'ALIGNED_RESEARCH_VERIFIED',joint:{status:'RESEARCH_ONLY',draws:N,all_win_count:wins,
   all_win_probability:wins/N,identity_valid_until:iso(identityExpiry),outcome_counts:[...bins].map(([k,count])=>({outcomes:k.split('|'),count})),
   settlement_verified:false,validated:false,promotion:false}};
 }catch{return hold('ALIGNED_EVIDENCE_INVALID');}
}
module.exports={captureAligned,sealAligned,evaluateAligned,identityMap,pack,unpack,marketVector,MARKETS,CORE_MARKETS};
if(require.main===module){
 try{
  const raw=require('node:fs').readFileSync(0,'utf8');
  if(Buffer.byteLength(raw)>32000000)fail();
  const x=JSON.parse(raw);
  // Private subprocess mode for a trusted server operator. No odds, user-
  // supplied analysis, clock or market subset may enter the capture. Never
  // print a raw receipt to an interactive terminal or publish as an artifact.
  if(process.argv.length===3&&process.argv[2]==='--capture-private'){
   if(process.stdout.isTTY||!x||typeof x!=='object'||Array.isArray(x)||
      Object.keys(x).sort().join(',')!=='context,crosswalk,feed,game,injuries,roster')fail();
   const r=captureAligned(x.game,x.feed,x.injuries,x.roster,x.context,x.crosswalk,Date.now,Object.keys(MARKETS));
   if(!r.players.length){process.exitCode=3;}
   else {const out=JSON.stringify(r),bytes=Buffer.byteLength(out);if(bytes>1500000){
    // Report only counts and encoded sizes, never partial draw evidence.
    const diagnostic={payload_bytes:bytes,eligible_players:r.players.length,market_vectors:0,
     game_vector_bytes:r.home.length+r.away.length,participation_bytes:0,base_vector_bytes:0,combined_vector_bytes:0};
    for(const p of r.players){diagnostic.participation_bytes+=p.participation.length;
     for(const [market,v] of Object.entries(p.markets)){diagnostic.market_vectors++;
      diagnostic[Object.hasOwn(COMPONENTS,market)?'combined_vector_bytes':'base_vector_bytes']+=v.values.length;}}
    process.stdout.write(JSON.stringify(diagnostic));process.exitCode=2;
   }else process.stdout.write(out);}
  }else{
  if(process.argv.length!==2)fail();
  if(!Array.isArray(x.tickets)||x.tickets.length>384||!Array.isArray(x.evidence)||x.evidence.length>16)fail();
  const result=x.tickets.map(t=>{
   if(t?.fixture_ambiguous===true)return {status:'FIXTURE_UNVERIFIED',joint:null};
   const matched=x.evidence.filter(e=>e.receipt?.fixture?.home_team===t.home&&e.receipt?.fixture?.away_team===t.away&&stamp(e.receipt?.fixture?.starts_at)===stamp(t.starts_at)&&
    (e.receipt?.provider_event_id===null||e.receipt?.provider_event_id===t.provider_event_id));
   return matched.length===1?evaluateAligned(matched[0].receipt,matched[0].publication,t,x.capturedAt,x.asOf):
    {status:'ALIGNED_RECEIPT_UNVERIFIED',joint:null};
  });
  process.stdout.write(JSON.stringify(result));
  }
 }catch{process.exitCode=1;}
}



