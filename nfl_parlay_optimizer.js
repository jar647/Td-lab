/* Offered-line research search on the existing NFL engine's aligned outcomes. */
(function(root,factory){const common=typeof module==='object'&&module.exports;
 const api=factory(common?require('./nfl_parlay'):root.PropShopNFLParlay,common?require('./nfl_book_review'):root.PropShopNFLBookReview,common?require('./market_odds'):root.CookItUpPricing,common?require('./nfl_goal1'):root.PropVaultGoal1);
 if(common)module.exports=api;root.PropShopNFLParlayOptimizer=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(parlay,book,pricing,goal){
 'use strict';
 const finite=x=>typeof x==='number'&&Number.isFinite(x),clamp=x=>Math.max(0,Math.min(1,x)),mean=a=>a.reduce((s,x)=>s+x,0)/Math.max(1,a.length);
 const game=c=>String(c.fixture?.game_id??c.fixture?.id??''),player=c=>String(c.p?.player_id??'');
 const personName=c=>[String(c.p?.team||'').trim().toLowerCase(),String(c.p?.player||'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]/g,'')].join('|');
 const limits=['Simulation frequencies are uncalibrated. Historical workload consistency is not confirmation of game-day usage.','Same-game legs use aligned outcomes. Distinct games are combined under an explicit independence assumption.','A bounded search compares supported exact lines; it does not establish the globally optimal ticket or a betting edge.','Individual leg odds are not multiplied. The actual combined book price must be entered after selection.'];
 function empty(reason,count=0){return {available:false,status:'PASS',legs:[],requested:count,shortfall:count,reason,jointFrequency:null,groups:[],limits:[...limits],calibrated:false,play:false};}
 function prepare(candidates,offers,simulations,now,research,priceScreen){
  if(!Array.isArray(candidates)||!Array.isArray(offers)||offers.length>120||typeof simulations?.get!=='function'||!finite(now))return [];
  const byKey=new Map(),ambiguous=new Set(),badGames=new Set(),fixtures=new Map(),physical=new Map(),fixtureKey=c=>JSON.stringify([game(c),c.fixture?.home,c.fixture?.away,c.fixture?.kickoff_at]);
  for(const c of candidates){if(!c?.key)continue;const g=game(c),f=fixtureKey(c),p=JSON.stringify([c.fixture?.home,c.fixture?.away,Date.parse(c.fixture?.kickoff_at)]);
   if(fixtures.has(g)&&fixtures.get(g)!==f)badGames.add(g);else fixtures.set(g,f);
   if(physical.has(p)&&physical.get(p)!==g){badGames.add(g);badGames.add(physical.get(p))}else physical.set(p,g);
   if(byKey.has(c.key)&&JSON.stringify([player(c),g,c.market,c.side,c.researchScore,f])!==JSON.stringify([player(byKey.get(c.key)),game(byKey.get(c.key)),byKey.get(c.key).market,byKey.get(c.key).side,byKey.get(c.key).researchScore,fixtureKey(byKey.get(c.key))]))ambiguous.add(c.key);else byKey.set(c.key,c)}
  const out=[],seen=new Set();
  for(const offer of offers){
   const c=byKey.get(offer?.candidateKey),line=book.parseLine(offer?.line),price=research&&!priceScreen?null:pricing.quote(offer?.odds);
   if(!c||ambiguous.has(c.key)||badGames.has(game(c))||!parlay.eligible(c,now)||line===null||line<goal.MIN_ALT[c.market]-.5||((!research||priceScreen)&&!price)||priceScreen&&price.american<-200||research&&line!==(c.side==='under'?c.line:c.line-.5))continue;
   const sim=simulations.get(game(c)),rows=sim?.playerOutcomes;
   if(!sim?.outcomeSetId||!Number.isSafeInteger(sim.count)||sim.count<1000||sim.count>100000||!Array.isArray(rows))continue;
   const matching=rows.filter(r=>r.id===player(c)&&r.market===c.market),row=matching[0];
   if(matching.length!==1||row.outcomeSetId!==sim.outcomeSetId||!Array.isArray(row.values)||row.values.length!==sim.count)continue;
   let valid=true;for(const value of row.values)if(!Number.isSafeInteger(value)||value<0){valid=false;break}if(!valid)continue;
   const identity=JSON.stringify([c.key,line]);if(seen.has(identity))continue;seen.add(identity);
   const win=new Uint32Array(Math.ceil(sim.count/32)),nonLoss=new Uint32Array(win.length);let wins=0,pushes=0;
   for(let i=0;i<sim.count;i++){const value=row.values[i],bit=1<<(i%32);if(c.side==='under'?value<=line:value>=line)nonLoss[i>>>5]|=bit;if(c.side==='under'?value<line:value>line){win[i>>>5]|=bit;wins++}else if(value===line)pushes++}
   const rate=wins/sim.count;
   // Avoid constructing a ticket around an unsupported long shot or a token
   // threshold. Exact harder lines remain available in the ordinary reviewer.
   if(rate<parlay.MIN_DRAFT_FREQUENCY||rate>parlay.MAX_DRAFT_FREQUENCY)continue;
   const edge=priceScreen?(rate*price.decimal+pushes/sim.count-1):0;
   if(priceScreen&&edge<=0)continue;
   const volume=c.market==='passYards'?'passAttempts':c.market==='rushYards'?'rushAttempts':c.market==='rushRecYards'?'rushRecOpportunities':'targets';
   const history=(c.p.last5GameStats||[]).map(r=>r?.[volume]).filter(finite),avg=mean(history),spread=avg>0?Math.sqrt(mean(history.map(v=>(v-avg)**2)))/avg:1;
   const stability=(1-clamp(spread))*.75+clamp(history.length/5)*.25;
   out.push({c,offer,line,price,edge,gap:finite(c.valueGap)?c.valueGap:0,win,nonLoss,rate,pushes,game:game(c),player:player(c),batch:sim.outcomeSetId,count:sim.count,stability,
    fixtureKey:fixtureKey(c),volume,workload:avg,historyGames:history.length,quality:(c.researchScore-60)/40,identity});
  }
  return out;
 }
 function bitCount(bits){
  bits-=(bits>>>1)&0x55555555;
  bits=(bits&0x33333333)+((bits>>>2)&0x33333333);
  return Math.imul((bits+(bits>>>4))&0x0f0f0f0f,0x01010101)>>>24;
 }
 function metrics(legs,detail=false){
  const groups=new Map();for(const leg of legs){if(!groups.has(leg.game))groups.set(leg.game,[]);groups.get(leg.game).push(leg)}
  const result=[],correlations=[];
  for(const [id,rows]of groups){const first=rows[0];if(rows.some(r=>r.count!==first.count||r.batch!==first.batch||r.fixtureKey!==first.fixtureKey))return null;
   let wins=0,nonLoss=0;
   if(rows.length===1){wins=Math.round(first.rate*first.count);nonLoss=wins+first.pushes}
   else for(let i=0;i<first.win.length;i++){
    let w=first.win[i],n=first.nonLoss[i];for(let j=1;j<rows.length;j++){w&=rows[j].win[i];n&=rows[j].nonLoss[i]}
    wins+=bitCount(w);nonLoss+=bitCount(n);
   }
   if(detail)for(let a=0;a<rows.length;a++)for(let b=a+1;b<rows.length;b++){
    const x=rows[a],y=rows[b];let both=0;for(let i=0;i<x.win.length;i++)both+=bitCount(x.win[i]&y.win[i]);
    const joint=both/first.count,independent=x.rate*y.rate,den=Math.sqrt(pxVariance(x.rate)*pxVariance(y.rate));
    correlations.push({a:x.offer.id,b:y.offer.id,gameId:id,jointFrequency:joint,ratio:independent?joint/independent:null,coefficient:den?(joint-independent)/den:null});
   }
   result.push({gameId:id,outcomeSetId:first.batch,parlay:{count:first.count,legs:rows.length,allWinCount:wins,nonLossCount:nonLoss,pushOnlyCount:nonLoss-wins,lossCount:first.count-nonLoss,allWinRate:wins/first.count,nonLossRate:nonLoss/first.count,pushOnlyRate:(nonLoss-wins)/first.count,lossRate:1-nonLoss/first.count}});
  }
  return {groups:result,correlations,jointFrequency:result.reduce((n,g)=>n*g.parlay.allWinRate,1),independentGames:result.length>1};
 }
 const pxVariance=p=>p*(1-p);
 function optimize(candidates,offers,simulations,{count=3,mode='across',gameId,gameIds,now=Date.now(),research=false,onePlayer=false,priceScreen=false,rankByGap=false}={}){
  if(!Number.isInteger(count)||count<2||count>10||!['same','across','custom'].includes(mode)||mode==='same'&&!gameId)return empty('Choose two to ten legs and a supported ticket type.',count);
  const selectedGames=new Set(Array.isArray(gameIds)?gameIds.filter(x=>x!==null&&x!==undefined&&String(x).trim()).map(String):[]);
  if(mode==='custom'&&!selectedGames.size)return empty('Select at least one matchup for a custom ticket.',count);
  const pool=prepare(candidates,offers,simulations,now,research,priceScreen).filter(r=>(mode!=='same'||r.game===String(gameId))&&(mode!=='custom'||selectedGames.has(r.game)));
  const intrinsic=r=>(r.quality+r.stability)/2;
  pool.sort((a,b)=>(rankByGap?b.gap-a.gap:0)||b.rate-a.rate||intrinsic(b)-intrinsic(a)||a.identity.localeCompare(b.identity));
  const distinctPlayers=priceScreen||onePlayer&&research;
  if(pool.length<(research?2:count))return empty('Not enough distinct lines meet current score, history and 50–75% simulated hit requirements. No filler legs were added.',count);
  let beam=[{legs:[],last:-1,key:'',score:0}],best=null,shorter=null;
  for(let depth=1;depth<=count;depth++){
   const next=[];
   for(const prior of beam)for(let index=prior.last+1;index<pool.length;index++){
    const r=pool[index];if(prior.legs.some(p=>p.player===r.player&&(distinctPlayers||p.game!==r.game||p.c.market===r.c.market)||distinctPlayers&&personName(p.c)===personName(r.c)&&!!String(r.c.p?.player||'').trim()||mode==='across'&&p.game===r.game))continue;
    const legs=[...prior.legs,r],m=metrics(legs);if(!m||m.jointFrequency<=0)continue;
    const quality=mean(legs.map(intrinsic));
    const score=rankByGap?mean(legs.map(x=>x.gap)):priceScreen?.7*Math.pow(m.jointFrequency,1/legs.length)+.2*quality+.1*mean(legs.map(x=>clamp(x.edge))):m.jointFrequency;
    next.push({legs,last:index,score,quality,key:legs.map(r=>r.identity).sort().join('|')});
   }
   next.sort((a,b)=>b.score-a.score||b.quality-a.quality||a.key.localeCompare(b.key));beam=next.slice(0,48);if(!beam.length){if(research&&best?.legs.length>=2)break;return empty(distinctPlayers?'No complete distinct-player ticket found for '+count+' legs. Choose fewer legs; no filler was added.':'Available book lines cannot form a complete supported ticket with distinct player markets and compatible shared outcomes.',count);}best=beam[0];
   if(depth===count-1&&depth>=2)shorter={count:depth,jointFrequency:priceScreen?metrics(best.legs).jointFrequency:best.score};
  }
  const final=metrics(best.legs,true);
  return {available:true,status:'READY',requested:count,shortfall:count-best.legs.length,objective:best.score,shorter,groups:final.groups,correlations:final.correlations,jointFrequency:final.jointFrequency,independentGames:final.independentGames,
   legs:best.legs.map(r=>({...r.c,offerId:r.offer.id,bookLine:r.line,bookOdds:r.price?.american??null,offered:!research,scenarioRate:r.rate,pushRate:r.pushes/r.count,
    selectionReason:r.c.researchScore+'/100 matchup; '+(100*r.rate).toFixed(1)+'% simulated at the exact book '+(r.c.side==='under'?'UNDER':'OVER')+' '+r.line+'. Recent workload '+r.workload.toFixed(1)+' '+({passAttempts:'pass attempts',rushAttempts:'carries',rushRecOpportunities:'carries + targets',targets:'targets'}[r.volume])+'/game across '+r.historyGames+' recorded appearances. '+(final.independentGames?'Adds a distinct game.':'Counted jointly with this game’s other legs; targets and carries compete.')})),
   reason:research?(best.legs.length<count?'Found '+best.legs.length+' compatible qualifying legs of '+count+' requested. No filler legs added.':'Research draft selected by simulated all-legs hit frequency.'):'Best all-legs hit frequency found among the eligible entered lines.',limits:[...limits],calibrated:false,play:false};
 }
 return {optimize};
});
