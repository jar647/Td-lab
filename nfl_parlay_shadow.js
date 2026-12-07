'use strict';
// NFL weighted challenger. Public activation is controlled by the provisional adapter.
function buildModule(baseline,goal){
 const WEIGHTS=Object.freeze({joint:.55,matchup:.20,workload:.15,reliability:.10}),WIDTH=64,MAX_OPTIONS=640;
 const finite=x=>typeof x==='number'&&Number.isFinite(x),clamp=x=>Math.min(1,Math.max(0,x)),avg=a=>a.reduce((s,x)=>s+x,0)/a.length;
 const fixture=c=>String(c?.fixture?.game_id??c?.fixture?.id??''),person=c=>String(c.p.player_id),nameKey=c=>[c.p.team,String(c.p.player||'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]/g,'')].join('|');
 function role(c){
  const p=c.p,history=p.last5GameStats?.length?p.last5GameStats:p.seasonGameStats||[],played=history.filter(h=>h&&h.didNotPlay!==true&&h.played!==false);
  const value=h=>c.market==='passYards'?h.passAttempts:c.market==='rushYards'?h.rushAttempts:c.market==='rushRecYards'?(finite(h.rushAttempts)&&finite(h.targets)?h.rushAttempts+h.targets:null):h.targets;
  const volume=played.map(value).filter(x=>finite(x)&&x>=0),m=volume.length?avg(volume):0;
  const stability=volume.length>=3&&m>0?1-clamp(Math.sqrt(avg(volume.map(x=>(x-m)**2)))/m):.5;
  return {workload:stability,reliability:clamp(played.filter(h=>finite(h[c.market])&&h[c.market]>=0).length/8),workloadKnown:volume.length>=3&&m>0};
 }
 function bitCount(x){x-=(x>>>1)&0x55555555;x=(x&0x33333333)+((x>>>2)&0x33333333);return (((x+(x>>>4))&0x0f0f0f0f)*0x01010101)>>>24;}
 function search(candidates,simulations,{count=3,mode='across',gameId,gameIds=[],now=Date.now(),width=WIDTH}={}){
  const requested=Number.isInteger(count)&&count>=2&&count<=10?count:0;
  const empty=reason=>({legs:[],requested,shortfall:requested,reason,shadowOnly:true});
  if(!requested||!['same','across','custom'].includes(mode)||!finite(now)||!Array.isArray(candidates)||!(simulations instanceof Map)||!Number.isInteger(width)||width<1||width>128)return empty('Invalid research request');
  const selected=new Set(gameIds.map(String));
  if(mode==='same'&&!gameId||mode==='custom'&&!selected.size)return empty('Choose verified games');
  const signatures=new Map(),bad=new Set();
  for(const c of candidates){const id=fixture(c);if(!id)continue;const s=JSON.stringify([c.fixture.home,c.fixture.away,c.fixture.kickoff_at]);if(signatures.has(id)&&signatures.get(id)!==s)bad.add(id);else signatures.set(id,s);}
  const pool=[],seen=new Map(),ambiguous=new Set(),coverage={eligible:0,missingOutcome:0,rateMismatch:0,unknownWorkload:0,options:0};
  for(const c of candidates){
   const id=fixture(c);
   if(bad.has(id)||mode==='same'&&id!==String(gameId)||mode==='custom'&&!selected.has(id)||!baseline.eligible(c,now))continue;
   coverage.eligible++;
   const sim=simulations.get(id),rows=sim?.playerOutcomes?.filter(r=>String(r.id)===person(c)&&r.market===c.market&&r.outcomeSetId===sim.outcomeSetId);
   if(!sim?.outcomeSetId||!Number.isInteger(sim.count)||sim.count<1000||sim.count>100000||rows?.length!==1||!Array.isArray(rows[0].values)||rows[0].values.length!==sim.count||rows[0].values.some(v=>!finite(v)||v<0)){coverage.missingOutcome++;continue;}
   const values=rows[0].values,components=role(c);
   if(!components.workloadKnown)coverage.unknownWorkload++;
   for(const a of [c,...(Array.isArray(c.alternatives)?c.alternatives:[])]){
    if(!Number.isSafeInteger(a.line)||a.line<goal.MIN_ALT[c.market]||!finite(a.scenarioRate)||a.scenarioRate<baseline.MIN_DRAFT_FREQUENCY||a.scenarioRate>baseline.MAX_DRAFT_FREQUENCY)continue;
    const bits=new Uint32Array(Math.ceil(sim.count/32));let hits=0;
    for(let i=0;i<values.length;i++)if(values[i]>=a.line){bits[i>>>5]|=1<<(i&31);hits++;}
    const rate=hits/sim.count;
    if(Math.abs(rate-a.scenarioRate)>.000051||rate<baseline.MIN_DRAFT_FREQUENCY||rate>baseline.MAX_DRAFT_FREQUENCY){coverage.rateMismatch++;continue;}
    const key=JSON.stringify([id,person(c),c.market,a.line]),entry={key,id,person:person(c),name:nameKey(c),count:sim.count,rate,bits,matchup:clamp((c.weatherRank??c.researchScore)/100),...components,leg:{...c,line:a.line,scenarioRate:rate,hits:a.hits??c.hits,sample:a.sample??c.sample,modeledMean:a.modeledMean??c.modeledMean}};
    const old=seen.get(key);
    if(old){if(old.rate!==rate||old.matchup!==entry.matchup||old.workload!==entry.workload||old.reliability!==entry.reliability||old.name!==entry.name)ambiguous.add(key);continue;}
    seen.set(key,entry);
   }
  }
  for(const p of seen.values())if(!ambiguous.has(p.key))pool.push(p);
  coverage.options=pool.length;
  if(pool.length>MAX_OPTIONS)return {...empty('Candidate limit exceeded; no partial universe substituted'),coverage};
  // Exact same-game intersection; independent game groups explicitly assumed.
  const score=(legs,joint)=>WEIGHTS.joint*Math.pow(joint,1/legs.length)+WEIGHTS.matchup*avg(legs.map(p=>p.matchup))+WEIGHTS.workload*avg(legs.map(p=>p.workload))+WEIGHTS.reliability*avg(legs.map(p=>p.reliability));
  pool.sort((a,b)=>score([b],b.rate)-score([a],a.rate)||a.key.localeCompare(b.key));
  const compatible=(combo,p)=>!combo.some(q=>q.person===p.person||q.name===p.name&&q.name.split('|')[1]||mode==='across'&&q.id===p.id);
  function extend(prior,p,index){
   const groups=new Map(prior.groups),old=groups.get(p.id);let bits=p.bits,rate=p.rate;
   if(old){if(old.count!==p.count)return null;bits=new Uint32Array(p.bits.length);let hits=0;for(let i=0;i<bits.length;i++){bits[i]=old.bits[i]&p.bits[i];hits+=bitCount(bits[i]);}rate=hits/p.count;}
   if(rate<=0)return null;
   groups.set(p.id,{bits,rate,count:p.count});const joint=[...groups.values()].reduce((n,g)=>n*g.rate,1),legs=[...prior.legs,p];
   return {groups,legs,index,joint,score:score(legs,joint),key:JSON.stringify(legs.map(x=>x.key))};
  }
  let beam=[{groups:new Map(),legs:[],index:-1}],best=null,expansions=0;
  const compare=(a,b)=>b.score-a.score||a.key.localeCompare(b.key);
  for(let depth=1;depth<=requested;depth++){
   const next=[];
   for(const prior of beam)for(let i=prior.index+1;i<pool.length;i++){
    if(!compatible(prior.legs,pool[i]))continue;
    const state=extend(prior,pool[i],i);expansions++;if(state)next.push(state);
    // Keep only the best states periodically; identical ordering to a full sort,
    // without retaining every candidate's bitsets for a long ticket.
    if(next.length>=width*8){next.sort(compare);next.length=width;}
   }
   next.sort(compare);beam=next.slice(0,width);if(!beam.length)break;best=beam[0];
  }
  const legs=best?.legs.map(p=>p.leg)||[],shortfall=requested-legs.length;
  return {legs,requested,shortfall,jointProbability:shortfall?null:best.joint,objective:shortfall?null:best.score,weights:WEIGHTS,coverage,expansions,shadowOnly:true,reason:shortfall?'Bounded search did not find a complete compatible ticket; no filler added.':'Complete shadow research ticket'};
 }
 return {search,WEIGHTS,WIDTH};
}
(function(root){const common=typeof module==='object'&&module.exports;const api=buildModule(common?require('./nfl_parlay'):root.PropShopNFLParlay,common?require('./nfl_goal1'):root.PropVaultGoal1);if(common)module.exports=api;root.PropShopNFLParlayShadow=api;})(typeof globalThis!=='undefined'?globalThis:this);
