const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {parseReport,viewModel,MARKETS,BOOKS}=require('../nba-v2.js');
const now=Date.parse('2027-01-01T15:00:00Z');
const waiting={schema:'nba-v2-coverage-v2',state:'WAITING_FOR_LIVE_PILOT',reported_at:null,markets:null,promotion:false};
const published=JSON.parse(fs.readFileSync('data/nba-v2-coverage.json','utf8'));
function report(){return {schema:'nba-v2-coverage-v2',state:'COVERAGE_RECORDED',reported_at:'2027-01-01T14:59:00Z',promotion:false,markets:Object.fromEntries(Object.keys(MARKETS).map(k=>[k,{fresh_pairs:4,hardrock_contracts:1,exact_three_peer_contracts:1,synchronized_contracts:1,insufficient_peers:0,incompatible_or_ambiguous:0,pairs_per_book:Object.fromEntries(BOOKS.map(b=>[b,b==='pinnacle'?0:1]))}]))}}
test('pending is unknown rather than fabricated zero counts',()=>{const v=viewModel(waiting,now);assert.equal(v.title,'Awaiting live pilot');assert.equal(v.rows.length,14);assert.deepEqual(v.sums,[null,null,null]);assert(v.rows.every(r=>r.values.every(x=>x===null)))});
test('verified aggregate reports render all fourteen markets and five books',()=>{let v=viewModel(report(),now);assert.deepEqual(v.sums,[14,14,14]);assert.deepEqual(v.rows[0].values,[1,1,1,1,0,1]);assert(v.recorded);assert.match(v.detail,/Recorded research only/)});
test('malformed, future, promoted or inconsistent report fails closed',()=>{
 for(const mutate of [r=>r.promotion=true,r=>r.reported_at='2027-01-01T16:00:00Z',r=>delete r.markets.h2h,r=>r.schema='nba-v2-coverage-v1',r=>delete r.markets.player_points,r=>r.markets.player_points.fresh_pairs=5,r=>r.markets.player_points.synchronized_contracts=2,r=>r.markets.player_points.price=-110,r=>r.markets.player_points.pairs_per_book.hardrock='1']){
  const r=report();mutate(r);assert.equal(parseReport(r,now),null);assert.deepEqual(viewModel(r,now).sums,[null,null,null]);
 }
});
test('dashboard page connects the report and existing navigation without exposing odds',()=>{
 const page=fs.readFileSync('nba-v2.html','utf8'),src=fs.readFileSync('nba-v2.js','utf8'),nba=fs.readFileSync('nba.html','utf8');
 assert.match(page,/src="\.\/nba-v2\.js"/);assert.match(page,/id="v2-markets"/);assert.match(page,/On hold/);
 assert.match(src,/\.\/data\/nba-v2-coverage\.json/);assert(!src.includes('supabase.co'));assert(!src.includes('api.prop-line.com'));assert(!src.includes('innerHTML'));
 assert.match(nba,/href="\.\/nba-v2\.html"/);
 for(const id of ['nba-slate','nba-tools','nba-parlay-builder'])assert(page.includes('./nba.html#'+id)&&nba.includes('id="'+id+'"'));
});


test('published aggregate contains only actual counts from the first verified expanded capture',()=>{
 const v=viewModel(published,Date.parse('2027-01-02T14:07:00Z'));assert(v.recorded);assert.deepEqual(v.sums,[1055,455,445]);assert.equal(v.rows.length,14);assert.equal(published.markets.player_steals.synchronized_contracts,0);assert.equal(published.markets.player_blocks.synchronized_contracts,0);assert.equal(published.markets.player_blocks_steals.synchronized_contracts,0);assert.equal(published.promotion,false);
});
