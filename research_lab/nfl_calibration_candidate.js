'use strict';
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs');
const supported=new Set(['rushYards','recYards','receptions','rushRecYards']);
function probability(candidate,market,hits,draws,engineVersion){
 if(!supported.has(market)||engineVersion!==candidate.engine_version)return null;
 if(candidate.schema!=='nfl-marginal-calibration-candidate-v1'||candidate.status!=='research_only')throw Error('Invalid research calibration candidate');
 const m=candidate.markets[market];
 if(!m||!Number.isFinite(m.intercept)||!Number.isFinite(m.slope)||m.slope<=0)throw Error('Invalid calibration coefficients');
 if(!Number.isSafeInteger(draws)||draws<1||!Number.isSafeInteger(hits)||hits<0||hits>draws)throw Error('Invalid trial counts');
 const p=Math.max(1e-6,Math.min(1-1e-6,(hits+.5)/(draws+1)));
 const z=Math.max(-35,Math.min(35,m.intercept+m.slope*Math.log(p/(1-p))));
 return 1/(1+Math.exp(-z));
}
if(require.main===module){
 const candidate=JSON.parse(fs.readFileSync('research_lab/local/nfl_marginal_calibration_candidate.json'));
 const engine=fs.readFileSync('nfl_game_engine.js');
 assert.equal(crypto.createHash('sha256').update(engine).digest('hex'),candidate.engine_sha256);
 assert.deepEqual(new Set(Object.keys(candidate.markets)),supported);
 const version=candidate.engine_version;
 for(const [key,m] of Object.entries(candidate.markets)){
  for(const e of m.parity_examples)assert.ok(Math.abs(probability(candidate,key,e.hits,e.draws,version)-e.expected)<1e-12);
  let last=0;
  for(let h=0;h<=100000;h++){
   const p=probability(candidate,key,h,100000,version);
   assert.ok(p>=last&&p<=1);last=p;
  }
 }
 assert.equal(probability(candidate,'passYards',500,1000,version),null);
 assert.equal(probability(candidate,'rushYards',500,1000,'other-engine'),null);
 assert.throws(()=>probability(candidate,'rushYards',1001,1000,version));
 assert.throws(()=>probability(candidate,'rushYards',-1,1000,version));
 console.log('Four markets: Python/JS parity, 100k threshold monotonicity, unsupported markets, engine version, trial count safeguards passed.');
}
module.exports={probability};
