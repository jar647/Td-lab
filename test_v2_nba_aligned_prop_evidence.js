'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {sealAligned,evaluateAligned,identityMap}=require('./game_nba_aligned_prop_evidence');
const N=100000,started=Date.parse('2027-01-01T15:00:00Z'),finished=started+1000,tip='2027-01-01T19:00:00Z';
const iso=t=>new Date(t).toISOString();
const roster={generated_at:iso(started-1000),teams:{Home:['123','456'],Away:['789']}};
const game={id:'999',home:'Home',away:'Away',date:tip,status:'STATUS_SCHEDULED'};
const mapping={game_id:'999',home_team:'Home',away_team:'Away',starts_at:tip,provider_event_id:'777',players:[
 {provider_player_id:'nba:100',model_player_id:'123',team:'Home',name_key:'alpha player',source:'test-only official crosswalk',verified_at:iso(started-1000),valid_until:iso(Date.parse(tip)+1000)},
 {provider_player_id:'nba:200',model_player_id:'789',team:'Away',name_key:'beta player',source:'test-only official crosswalk',verified_at:iso(started-1000),valid_until:iso(Date.parse(tip)+1000)}]};
const inputTimes={games:iso(started-1000),injuries:iso(started-1000),rosters:roster.generated_at};
const fill=fn=>Array.from({length:N},(_,i)=>fn(i%4));
function analysis(){
 const inputTimes={games:iso(started-1000),injuries:iso(started-1000),rosters:roster.generated_at};
 const p=fill(i=>[20,10,0,15][i]),q=fill(i=>[5,12,7,8][i]);
 const row=(id,team,samples,side)=>({playerId:id,name:id==='123'?'Alpha Player':'Beta Player',team,market:'points',side,samples,gameId:'999',outcomeSetId:'same-run',inputTimes,eligible:true,reviewRequired:false,
  roleEvidence:{eligible:true,roleStatus:'SUPPORTED',playerId:id,team,status:'ACTIVE',holdReasons:[]}});
 return {reason:null,generatedAt:iso(started),model:'synthetic-test',inputTimes,gameOutcomes:{gameId:'999',homeTeam:'Home',awayTeam:'Away',date:tip,status:'STATUS_SCHEDULED',
  outcomeSetId:'same-run',inputTimes,home:fill(i=>[110,90,105,100][i]),away:fill(i=>[100,110,100,105][i])},
  rows:[row('123','Home',p,'over'),row('123','Home',p,'under'),row('789','Away',q,'over')],playerMinutes:{'123':fill(i=>i===2?0:32),'789':fill(()=>30)}};
}
const receipt=sealAligned(game,roster,mapping,analysis(),started,finished);
const objectDigest=r=>require('node:crypto').createHash('sha256').update(JSON.stringify(r)).digest('hex');
const pub={status:'PRIVATE_PREGAME_PUBLICATION_VERIFIED',receipt_digest:receipt.digest,object_digest:objectDigest(receipt),published_at:iso(finished+2000)};
const capture=iso(finished+5000),now=iso(finished+6000),observed=iso(finished+4000);
const quote=(market,participant,side,line)=>({event:'777',market,participant,side,line,...(market.startsWith('player_')?{name_key:participant==='nba:100'?'alpha player':'beta player'}:{}),observed,last_observed:observed});
const prop=quote('player_points','nba:100','over',15),money=quote('h2h','Home','Home',null);
const ticket=(...legs)=>({provider_event_id:'777',home:'Home',away:'Away',starts_at:tip,fixture_ambiguous:false,legs});
const go=(t,r=receipt,p=pub)=>evaluateAligned(r,p,t,capture,now);
test('exact crosswalk, same draw joint and distinct DNP/push',()=>{
 const x=go(ticket(prop,money));assert.equal(x.status,'ALIGNED_RESEARCH_VERIFIED');
 assert.equal(x.joint.draws,N);assert.equal(x.joint.all_win_count,25000);
 assert.equal(x.joint.all_win_probability,.25);
 assert.deepEqual(x.joint.outcome_counts,[{outcomes:['win','win'],count:25000},{outcomes:['loss','loss'],count:25000},
  {outcomes:['no_action','win'],count:25000},{outcomes:['push','loss'],count:25000}]);assert.equal(x.joint.promotion,false);
});
test('second player same game uses aligned draws, not marginal multiplication',()=>{
 const x=go(ticket(prop,quote('player_points','nba:200','over',6)));
 assert.equal(x.status,'ALIGNED_RESEARCH_VERIFIED');assert.equal(x.joint.all_win_probability,0);
});
test('wrong ID and duplicate player blocked',()=>{
 assert.equal(go(ticket({...prop,participant:'nba:123'},money)).status,'PLAYER_IDENTITY_UNVERIFIED');
 assert.equal(go(ticket(prop,{...prop,side:'under'})).status,'PLAYER_IDENTITY_UNVERIFIED');
});
test('crosswalk wrong team, duplicate model ID, expired, future evidence held',()=>{
 for(const mutate of [m=>m.players[0].team='Away',m=>m.players[1].model_player_id='123',m=>m.players[0].verified_at=iso(started+1),
 m=>m.players[0].valid_until=iso(started),m=>m.players[1].provider_player_id=m.players[0].provider_player_id,m=>m.provider_event_id='unknown']){
  const m=structuredClone(mapping);mutate(m);assert.throws(()=>identityMap(game,roster,m,started));
 }
});
test('roster cross-team duplicate or stale roster rejected',()=>{
 const r=structuredClone(roster);r.teams.Away.push('123');assert.throws(()=>identityMap(game,r,mapping,started));
 assert.throws(()=>identityMap(game,{...roster,generated_at:iso(started-73*3600000)},mapping,started));
});
test('wrong game, distinct outcome set, cloned shuffled vector, missing minutes all reject',()=>{
 for(const mutate of [a=>a.rows[0].gameId='222',a=>a.rows[0].outcomeSetId='other',a=>a.rows[1].samples=[...a.rows[1].samples].reverse(),
 a=>delete a.playerMinutes['123'],a=>a.gameOutcomes.home[0]=a.gameOutcomes.away[0],a=>a.rows[0].samples[0]=NaN,
 a=>a.gameOutcomes.home.length=99999,a=>a.inputTimes.games=iso(started+1000)]){
  const a=analysis();mutate(a);assert.throws(()=>sealAligned(game,roster,mapping,a,started,finished));
 }
});
test('unsupported side does not become eligible; DNP data is mandatory',()=>{
 const a=analysis();a.rows[0].reviewRequired=true;const r=sealAligned(game,roster,mapping,a,started,finished);
 assert.equal(go(ticket(prop,money),r,{...pub,receipt_digest:r.digest,object_digest:objectDigest(r)}).status,'PLAYER_EVIDENCE_HELD');
});
test('receipt tampering, missing private publication or quote before freeze blocked',()=>{
 assert.equal(go(ticket(prop,money),{...receipt,model:'tampered'}).status,'ALIGNED_RECEIPT_UNVERIFIED');
 assert.equal(go(ticket(prop,money),receipt,{...pub,status:'PREGAME_PUBLICATION_VERIFIED'}).status,'PUBLICATION_UNVERIFIED');
 assert.equal(go(ticket({...prop,observed:iso(started)},money)).status,'QUOTE_CHRONOLOGY_UNVERIFIED');
 assert.equal(go(ticket(prop,money),receipt,{...pub,published_at:capture}).status,'PUBLICATION_UNVERIFIED');
});
test('exact fixture and supported main contracts only',()=>{
 for(const t of [{...ticket(prop,money),fixture_ambiguous:true},{...ticket(prop,money),provider_event_id:'123'},
 {...ticket(prop,money),home:'Other'},{...ticket(prop,money),starts_at:iso(Date.parse(tip)+1)}])assert.equal(go(t).status,'FIXTURE_UNVERIFIED');
 assert.equal(go(ticket(prop,{...money,line:1})).status,'INVALID_TICKET_MARKET');
 assert.equal(go(ticket({...prop,line:15.2},money)).status,'PLAYER_EVIDENCE_HELD');
 assert.equal(go(ticket(money)).status,'PLAYER_EVIDENCE_REQUIRED');
});

test('odds-independent frozen fixture binds later; provider names must agree',()=>{
 const r=sealAligned(game,roster,{...mapping,provider_event_id:null},analysis(),started,finished);
 const p={...pub,receipt_digest:r.digest,object_digest:objectDigest(r)};
 assert.equal(go(ticket(prop,money),r,p).status,'ALIGNED_RESEARCH_VERIFIED');
 assert.equal(go(ticket({...prop,name_key:'wrong player'},money),r,p).status,'PLAYER_IDENTITY_UNVERIFIED');
 assert.equal(go(ticket({...prop,name_key:null},money),r,p).status,'PLAYER_IDENTITY_UNVERIFIED');
 const wrong=analysis();wrong.rows[0].name='Wrong Player';assert.throws(()=>sealAligned(game,roster,mapping,wrong,started,finished));
});
test('expired identity cannot be used even though fixture is still pregame',()=>{
 const m=structuredClone(mapping);m.players[0].valid_until=iso(finished+3000);
 const r=sealAligned(game,roster,m,analysis(),started,finished);
 assert.equal(go(ticket(prop,money),r,{...pub,receipt_digest:r.digest,object_digest:objectDigest(r)}).status,'PLAYER_EVIDENCE_HELD');
});

test('publication object digest must bind the exact stored receipt',()=>{
 assert.equal(go(ticket(prop,money),receipt,{...pub,object_digest:'f'.repeat(64)}).status,'PUBLICATION_UNVERIFIED');
});


function expanded(){
 const a=analysis(),base=a.rows[0],r=fill(i=>[6,4,0,3][i]),ast=fill(i=>[7,2,0,4][i]),
  st=fill(i=>[1,0,0,2][i]),bl=fill(i=>[0,1,0,1][i]),th=fill(i=>[2,1,0,1][i]);
 const rows={rebounds:r,assists:ast,steals:st,blocks:bl,threes:th,
  'PRA':base.samples.map((v,i)=>v+r[i]+ast[i]),'Points + Rebounds':base.samples.map((v,i)=>v+r[i]),
  'Points + Assists':base.samples.map((v,i)=>v+ast[i]),'Rebounds + Assists':r.map((v,i)=>v+ast[i]),
  'Steals + Blocks':st.map((v,i)=>v+bl[i])};
 for(const [market,samples] of Object.entries(rows))a.rows.push({...base,market,samples});
 return a;
}
test('expanded market selection is explicit, same-draw sums are checked',()=>{
 const {MARKETS,CORE_MARKETS}=require('./game_nba_aligned_prop_evidence');
 const a=expanded(),keys=Object.keys(MARKETS);
 const def=sealAligned(game,roster,mapping,a,started,finished);
 assert.deepEqual(Object.keys(def.players[0].markets),CORE_MARKETS.map(k=>MARKETS[k]));
 const r=sealAligned(game,roster,mapping,a,started,finished,keys);
 assert.deepEqual(Object.keys(r.players[0].markets),Object.values(MARKETS));
 const p={...pub,receipt_digest:r.digest,object_digest:objectDigest(r)};
 for(const k of keys){
  const x=go(ticket(quote(k,'nba:100','over',1.5),money),r,p);
  assert.equal(x.status,'ALIGNED_RESEARCH_VERIFIED');assert.equal(x.joint.draws,N);
  assert.equal(x.joint.promotion,false);
 }
 assert.equal(go(ticket(quote('player_points_rebounds_assists','nba:100','over',22.5),money)).status,'PLAYER_EVIDENCE_HELD');
 assert.equal(go(ticket(quote('player_points_rebounds_assists','nba:100','over',22.5),money),r,p).joint.all_win_probability,.25);
 for(const bad of [[],['player_fake'],['player_points','player_points']])assert.throws(()=>sealAligned(game,roster,mapping,a,started,finished,bad));
 a.rows.find(r=>r.market==='PRA').samples[0]++;
 assert.throws(()=>sealAligned(game,roster,mapping,a,started,finished,['player_points_rebounds_assists']));
});
test('expanded components cannot use different outcome sets or missing stats',()=>{
 for(const mutate of [a=>a.rows.find(r=>r.market==='rebounds').outcomeSetId='other',
   a=>a.rows=a.rows.filter(r=>r.market!=='assists')]){
  const a=expanded();mutate(a);
  assert.throws(()=>sealAligned(game,roster,mapping,a,started,finished,['player_points_rebounds_assists']));
 }
});

test('compact integer vectors retain every ordered draw, including uint16 boundaries',()=>{
 const {pack,unpack}=require('./game_nba_aligned_prop_evidence'),zlib=require('node:zlib');
 for(const width of [1,2,3,5,7,8,9,12,15,16]){
  let state=6472026;const max=2**width-1;
  const values=Array.from({length:N},()=>{state^=state<<13;state^=state>>>17;state^=state<<5;return (state>>>0)&max;});
  values[0]=0;values[1]=max;
  const raw=Buffer.alloc(N*2);values.forEach((v,i)=>raw.writeUInt16LE(v,i*2));
  const legacy=zlib.deflateRawSync(raw,{level:9}).toString('base64');
  const encoded=pack(values);assert.ok(encoded.length<=legacy.length);
  assert.deepEqual(unpack(encoded),raw);assert.deepEqual(unpack(legacy),raw);
 }
 const bits=pack(fill(i=>i===2?0:35),true);const active=unpack(bits);
 for(let i=0;i<N;i++)assert.equal(active.readUInt16LE(i*2),i%4===2?0:1);
 assert.throws(()=>unpack('b1:16:AAA='));assert.throws(()=>unpack('b1:1:AAA='));
 const good=zlib.deflateRawSync(Buffer.alloc(N*2));
 assert.throws(()=>unpack(Buffer.concat([good,Buffer.from([0])]).toString('base64')));
});

test('sum aliases preserve real joint bins and never create eligible component markets',()=>{
 const {MARKETS,pack,marketVector}=require('./game_nba_aligned_prop_evidence');
 const a=expanded(),r=sealAligned(game,roster,mapping,a,started,finished,Object.keys(MARKETS));
 const legacy=structuredClone(r);
 for(const market of Object.keys(r.players[0].markets)){
  const values=a.rows.find(x=>x.playerId==='123'&&x.market===market).samples;
  const reconstructed=marketVector(r.players[0].markets,market);
  for(let i=0;i<N;i++)assert.equal(reconstructed.readUInt16LE(i*2),values[i]);
  legacy.players[0].markets[market].values=pack(values);
 }
 assert.equal(r.players[0].markets.PRA.values,'sum1');
 delete legacy.digest;legacy.digest=objectDigest(legacy);
 const lp={...pub,receipt_digest:legacy.digest,object_digest:objectDigest(legacy)},rp={...pub,receipt_digest:r.digest,object_digest:objectDigest(r)};
 for(const k of Object.keys(MARKETS))for(const side of ['over','under']){
  const t=ticket(quote(k,'nba:100',side,7),money);
  assert.deepEqual(go(t,r,rp),go(t,legacy,lp));
 }
 // Only a combined market is eligible: retain its own exact vector and
 // do not add component markets that the selected-market gate excluded.
 const only=sealAligned(game,roster,mapping,a,started,finished,['player_points_rebounds_assists']);
 assert.deepEqual(Object.keys(only.players[0].markets),['PRA']);
 assert.notEqual(only.players[0].markets.PRA.values,'sum1');
 const missing=structuredClone(r.players[0].markets);delete missing.rebounds;
 assert.throws(()=>marketVector(missing,'PRA'));
 const recursive=structuredClone(r.players[0].markets);recursive.points.values='sum1';
 assert.throws(()=>marketVector(recursive,'PRA'));
 const overflow={points:{values:pack(fill(()=>65535))},rebounds:{values:pack(fill(()=>1))},'Points + Rebounds':{values:'sum1'}};
 assert.throws(()=>marketVector(overflow,'Points + Rebounds'));
});

