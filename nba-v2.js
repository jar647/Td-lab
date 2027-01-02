'use strict';
(function(root){
 const MARKETS=Object.freeze({
 h2h:'Moneyline',spreads:'Spread (ATS)',totals:'Game total',
 player_points:'Points',player_rebounds:'Rebounds',player_assists:'Assists',
 player_points_rebounds_assists:'Points + rebounds + assists',player_points_rebounds:'Points + rebounds',
 player_points_assists:'Points + assists',player_rebounds_assists:'Rebounds + assists',
 player_threes:'3-pointers',player_steals:'Steals',player_blocks:'Blocks',player_blocks_steals:'Steals + blocks'});
 const BOOKS=Object.freeze(['hardrock','draftkings','fanduel','betmgm','pinnacle']);
 const COUNTS=['fresh_pairs','hardrock_contracts','exact_three_peer_contracts','synchronized_contracts','insufficient_peers','incompatible_or_ambiguous'];
 const keys=(x,wanted)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===wanted.length&&wanted.every(k=>Object.prototype.hasOwnProperty.call(x,k));
 const count=x=>Number.isSafeInteger(x)&&x>=0&&x<=100000;
 function parseReport(raw,now=Date.now()){
  if(!keys(raw,['schema','state','reported_at','markets','promotion'])||raw.schema!=='nba-v2-coverage-v2'||raw.promotion!==false)return null;
  if(raw.state==='WAITING_FOR_LIVE_PILOT')return raw.reported_at===null&&raw.markets===null?raw:null;
  if(raw.state!=='COVERAGE_RECORDED'||typeof raw.reported_at!=='string'||!/(?:Z|[+]00:00)$/.test(raw.reported_at)||!Number.isFinite(Date.parse(raw.reported_at))||Date.parse(raw.reported_at)>now||!keys(raw.markets,Object.keys(MARKETS)))return null;
  for(const m of Object.keys(MARKETS)){
   const r=raw.markets[m];if(!keys(r,[...COUNTS,'pairs_per_book'])||!keys(r.pairs_per_book,BOOKS)||!COUNTS.every(k=>count(r[k]))||!BOOKS.every(k=>count(r.pairs_per_book[k])))return null;
   if(BOOKS.reduce((a,b)=>a+r.pairs_per_book[b],0)!==r.fresh_pairs||r.pairs_per_book.hardrock!==r.hardrock_contracts||r.exact_three_peer_contracts+r.insufficient_peers!==r.hardrock_contracts||r.synchronized_contracts+r.incompatible_or_ambiguous!==r.exact_three_peer_contracts)return null;
  }
  return raw;
 }
 function viewModel(report,now=Date.now()){
  const parsed=parseReport(report,now),recorded=parsed?.state==='COVERAGE_RECORDED';
  const rows=Object.entries(MARKETS).map(([key,label])=>({label,values:recorded?[...BOOKS.map(b=>parsed.markets[key].pairs_per_book[b]),parsed.markets[key].synchronized_contracts]:Array(6).fill(null)}));
  const sums=recorded?['hardrock_contracts','exact_three_peer_contracts','synchronized_contracts'].map(k=>Object.values(parsed.markets).reduce((n,r)=>n+r[k],0)):[null,null,null];
  return {recorded,rows,sums,title:recorded?'Coverage recorded':parsed?'Awaiting live pilot':'Report unavailable',
    detail:recorded?'Recorded research only. Live prices and verified plays are separate.':parsed?'No verified live V2 coverage has been published.':'No valid coverage report. No counts or plays are inferred.',
    reportedAt:recorded?parsed.reported_at:null};
 }
 function mount(doc,fetchImpl){
  const el=id=>doc.getElementById(id);const fmt=x=>x===null?'—':x.toLocaleString();
  const render=raw=>{
   const v=viewModel(raw);el('v2-state').classList.toggle('recorded',v.recorded);el('v2-state-title').textContent=v.title;el('v2-state-detail').textContent=v.detail;
   ['v2-contracts','v2-matches','v2-synced'].forEach((id,i)=>el(id).textContent=fmt(v.sums[i]));
   el('v2-timestamp').textContent=v.reportedAt?'Recorded '+new Date(v.reportedAt).toLocaleString()+' · historical snapshot':'No recorded live pilot available.';
   const tbody=el('v2-markets');tbody.replaceChildren();
   for(const row of v.rows){const tr=doc.createElement('tr'),th=doc.createElement('th');th.scope='row';th.textContent=row.label;tr.append(th);for(const n of row.values){const td=doc.createElement('td');td.textContent=fmt(n);tr.append(td)}tbody.append(tr)}
  };
  let pending=false;
  const refresh=async()=>{if(pending)return;pending=true;const btn=el('v2-refresh');btn.disabled=true;
   try{const res=await fetchImpl('./data/nba-v2-coverage.json',{cache:'no-store',credentials:'same-origin'});if(!res.ok)throw Error('Unavailable');render(await res.json())}catch(_){render(null)}finally{pending=false;btn.disabled=false}
  };
  render(null);el('v2-refresh').addEventListener('click',refresh);void refresh();
 }
 if(typeof module==='object'&&module.exports)module.exports={parseReport,viewModel,MARKETS,BOOKS};
 else root.addEventListener('DOMContentLoaded',()=>mount(document,root.fetch.bind(root)),{once:true});
})(typeof globalThis!=='undefined'?globalThis:this);
