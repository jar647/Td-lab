'use strict';
// In-memory bridge from the existing finalized private Hard Rock board to an
// immutable independent NBA receipt. No writes, provider calls or public prices.
const {verify}=require('./game_nba_slate_receipt');
const {audit}=require('./game_nba_ats_validation');
const crypto=require('node:crypto');
const SPORT='basketball_nba',AGE=5*60000,MAX_CHUNKS=36,MAX_QUOTES=50000;
const stamp=x=>typeof x==='string'?Date.parse(x):NaN,finite=Number.isFinite;
const price=x=>Number.isSafeInteger(x)&&Math.abs(x)>=100&&Math.abs(x)<=100000;
const line=x=>finite(x)&&Number.isInteger(x*2)&&Math.abs(x)<=60;
const nonempty=x=>typeof x==='string'&&x.length>0;
const fresh=(t,now)=>finite(t)&&t<=now&&now-t<=AGE;
function eligible(receipt,now){
 if(!verify(receipt)||!finite(now)||now<stamp(receipt.completed_at))throw Error('Unverified frozen receipt');
 return receipt.records.filter(r=>r.grade===null&&stamp(r.captured_at)<=now&&now<stamp(r.starts_at));
}
function indexBoard(manifest,chunks,now){
 const t=stamp(manifest?.fetched_at);
 if(manifest?.sport!==SPORT||!fresh(t,now)||!Number.isSafeInteger(manifest.quote_count)||manifest.quote_count<1||manifest.quote_count>MAX_QUOTES||
    !Array.isArray(chunks)||chunks.length<1||chunks.length>MAX_CHUNKS)throw Error('Board generation unavailable');
 const groups=new Map();let count=0;
 for(const c of chunks){
  if(c?.sport!==SPORT||stamp(c.fetched_at)!==t||!nonempty(c.provider_event_id)||!Number.isSafeInteger(c.chunk_index)||c.chunk_index<0||
   !Array.isArray(c.markets)||!Number.isSafeInteger(c.quote_count)||c.quote_count<1||c.markets.length!==c.quote_count)throw Error('Incomplete board chunk');
  let g=groups.get(c.provider_event_id);
  if(!g){g={indices:new Set(),rows:[],home:null,away:null,tip:null};groups.set(c.provider_event_id,g);}
  if(g.indices.has(c.chunk_index))throw Error('Duplicate board chunk');
  g.indices.add(c.chunk_index);
  for(const r of c.markets){
   const tip=stamp(r?.commence_time);
   if(r?.provider_event_id!==c.provider_event_id||!nonempty(r.home)||!nonempty(r.away)||r.home===r.away||!finite(tip))throw Error('Invalid event identity');
   if(g.home!==null&&(g.home!==r.home||g.away!==r.away||g.tip!==tip))throw Error('Conflicting event identity');
   g.home=r.home;g.away=r.away;g.tip=tip;g.rows.push(r);count++;
  }
 }
 if(count!==manifest.quote_count||[...groups.values()].some(g=>[...g.indices].some(i=>i>=g.indices.size)))throw Error('Board generation count mismatch');
 return {groups,fetched:t};
}
function bind(receipt,manifest,chunks,now){
 const records=eligible(receipt,now),counts={frozen:receipt.records.length,not_pregame:receipt.records.length-records.length,
  stale_board:0,missing_fixture:0,ambiguous_fixture:0,missing_or_ambiguous_pair:0,quote_precedes_forecast:0,invalid_quote:0,bound:0};
 const privateEntries=[];
 const finish=()=>{
  if(counts.frozen!==Object.keys(counts).filter(k=>k!=='frozen').reduce((n,k)=>n+counts[k],0))throw Error('Coverage failed reconciliation');
  const checked=audit(receipt.records,privateEntries,{asOf:new Date(now).toISOString(),settlementVerified:false});
  if(checked.coverage.awaiting_grade!==counts.bound||checked.coverage.eligible!==0)throw Error('Bound entries failed independent reference audit');
  return {privateEntries,report:{schema:'nba-private-board-binding-v1',status:counts.bound?'RESEARCH_BINDINGS_VALIDATED_IN_MEMORY':'NO_VALID_PREGAME_BINDINGS',coverage:counts,
   settlement_verified:false,provider_requests:0,db_writes:0,promotion:false}};
 };
 if(!records.length)return finish();
 if(!fresh(stamp(manifest?.fetched_at),now)){counts.stale_board=records.length;return finish();}
 const board=indexBoard(manifest,chunks,now);
 for(const r of records){
  const matches=[...board.groups.entries()].filter(([,g])=>g.home===r.home_team&&g.away===r.away_team&&g.tip===stamp(r.starts_at));
  if(!matches.length){counts.missing_fixture++;continue;}
  if(matches.length!==1){counts.ambiguous_fixture++;continue;}
  const [event,g]=matches[0],f=stamp(r.captured_at);
  const candidates=g.rows.filter(q=>q.provider_market==='spreads'&&q.market==='spreads'&&q.line_type==='main');
  const h=candidates.filter(q=>q.side===g.home),a=candidates.filter(q=>q.side===g.away);
  if(candidates.length!==2||h.length!==1||a.length!==1){counts.missing_or_ambiguous_pair++;continue;}
  const x=h[0],y=a[0],times=[stamp(x.observed_at),stamp(y.observed_at)];
  if(!times.every(finite)||!times.every(t=>fresh(t,now)&&t<=board.fetched)||Math.abs(times[0]-times[1])>120000||
   !line(x.line)||y.line!==-x.line||!price(x.american_odds)||!price(y.american_odds)||
   [x,y].some(q=>q.player_name!==null||q.threshold!==null||q.suspended_at||q.is_stale||q.period||q.team)){
   counts.invalid_quote++;continue;
  }
  if(Math.min(...times)<f||board.fetched<f){counts.quote_precedes_forecast++;continue;}
  const entry={entry_key:crypto.createHash('sha256').update(JSON.stringify(['v2-research-board',r.key,event,manifest.fetched_at])).digest('hex'),
   sport:'NBA',cohort:'scheduled_primary',game_id:r.game_id,forecast_ref:r.key,model_version:r.model_version,provider_event_id:event,
   market:'spreads',forecast_at:r.captured_at,forecast_start:r.starts_at,tipoff:r.starts_at,board_fetched_at:manifest.fetched_at,
   observed_at:new Date(Math.min(...times)).toISOString(),last_observed_at:new Date(Math.max(...times)).toISOString(),recorded_at:new Date(now).toISOString(),
   model_value:r.forecast.margin,market_value:-x.line,first_line:x.line,second_line:y.line,first_price:x.american_odds,second_price:y.american_odds};
  privateEntries.push(entry);counts.bound++;
 }
 return finish();
}

// Aggregate-only coverage for all three exact main game markets. This shares
// the finalized-generation and frozen-receipt checks, not the spread ledger.
const GAME_MARKETS=['spreads','h2h','totals'];
function gameMarketCoverage(receipt,manifest,chunks,now){
 const records=eligible(receipt,now);
 const fields=['not_pregame','stale_board','missing_fixture','ambiguous_fixture','missing_or_ambiguous_pair','quote_precedes_forecast','invalid_quote','bound'];
 const coverage=Object.fromEntries(GAME_MARKETS.map(m=>[m,Object.fromEntries(fields.map(k=>[k,k==='not_pregame'?receipt.records.length-records.length:0]))]));
 const finish=()=>{
  for(const m of GAME_MARKETS)if(fields.reduce((n,k)=>n+coverage[m][k],0)!==receipt.records.length)throw Error('Market coverage failed reconciliation');
  return {schema:'nba-private-game-market-coverage-v1',frozen:receipt.records.length,coverage,settlement_verified:false,promotion:false};
 };
 if(!records.length)return finish();
 if(!fresh(stamp(manifest?.fetched_at),now)){for(const m of GAME_MARKETS)coverage[m].stale_board=records.length;return finish();}
 const board=indexBoard(manifest,chunks,now);
 for(const r of records){
  const matches=[...board.groups.values()].filter(g=>g.home===r.home_team&&g.away===r.away_team&&g.tip===stamp(r.starts_at));
  for(const m of GAME_MARKETS){
   const c=coverage[m];
   if(!matches.length){c.missing_fixture++;continue;}
   if(matches.length!==1){c.ambiguous_fixture++;continue;}
   const g=matches[0],f=stamp(r.captured_at);
   const rows=g.rows.filter(q=>q.provider_market===m&&q.market===m&&q.line_type==='main');
   const [side1,side2]=m==='totals'?['Over','Under']:[g.home,g.away];
   const a=rows.filter(q=>q.side===side1),b=rows.filter(q=>q.side===side2);
   if(rows.length!==2||a.length!==1||b.length!==1){c.missing_or_ambiguous_pair++;continue;}
   const x=a[0],y=b[0],times=[stamp(x.observed_at),stamp(y.observed_at)];
   const validLine=m==='h2h'?x.line===null&&y.line===null:m==='spreads'?line(x.line)&&y.line===-x.line:
    finite(x.line)&&x.line>0&&x.line<=500&&Number.isInteger(x.line*2)&&y.line===x.line;
   if(!validLine||!times.every(t=>fresh(t,now)&&t<=board.fetched)||Math.abs(times[0]-times[1])>120000||
     [x,y].some(q=>!price(q.american_odds)||q.player_name!==null||q.threshold!==null||q.suspended_at||q.is_stale||q.period||q.team)){
    c.invalid_quote++;continue;
   }
   if(Math.min(...times)<f||board.fetched<f){c.quote_precedes_forecast++;continue;}
   c.bound++;
  }
 }
 return finish();
}
module.exports={eligible,bind,gameMarketCoverage,MAX_CHUNKS,MAX_QUOTES};
