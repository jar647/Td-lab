const assert=require('node:assert/strict'),test=require('node:test'),fs=require('node:fs');
const engine=require('../nba_game_first');
const row=(id,market='rebounds',boost=.12)=>({key:id+'|'+market,gameId:'same',playerId:id,name:'Player '+id,market,forecast:10,minutes:30,matchupBoost:boost,matchupGames:8,eligible:true,matchupRating:{score:85,factors:[]},samples:[4,8,9,10,11,12,13,14],reason:'Observed opponent weakness'});
test('odds-free OVER recommendations support five legs and distinct players in same game',()=>{const result=engine.build([row('1'),row('1','points'),...['2','3','4','5','6'].map(id=>row(id))]);assert.equal(result.picks.length,5);assert.equal(new Set(result.picks.map(r=>r.playerId)).size,5);assert.equal(result.topThree.length,3);assert(result.picks.every(r=>r.side==='over'));assert.equal(engine.build([row('1')],{maxLegs:2}).picks.length,1)});
test('line-specific downside evidence distinguishes wins, pushes and losses without claiming pricing verification',()=>{
 const r={...row('risk'),median:10.5,distribution:{p10:6.8,p90:13.3},volumeEvidence:{minutesCV:.12}};
 const integer=engine.candidate(r,[],{[r.key]:10});
 assert(integer);assert.equal(integer.riskEvidence.overFrequency,4/8);assert.equal(integer.riskEvidence.pushFrequency,1/8);assert.equal(integer.riskEvidence.lossFrequency,3/8);
 assert.equal(integer.riskEvidence.nonWinFrequency,4/8);assert.equal(integer.riskEvidence.medianMargin,.5);assert.equal(integer.riskEvidence.minutesCV,.12);assert.equal(integer.riskEvidence.pricingVerified,false);
 const half=engine.candidate(r,[],{[r.key]:9.5});assert(half);assert.equal(half.riskEvidence.pushFrequency,0);assert.equal(half.riskEvidence.lossFrequency,3/8);assert.equal(half.score,integer.score);
});
test('alternate line recomputes exact strict-over frequency, including integer pushes',()=>{const r=row('1');assert.equal(engine.chance(r,10),4/8);assert(engine.chance(r,7.5)>engine.chance(r,11.5));const built=engine.build([r],{lines:{[r.key]:9.5}});assert.equal(built.picks[0].line,9.5);assert.equal(built.picks[0].probability,5/8);assert.equal(engine.build([r],{lines:{[r.key]:100}}).picks.length,0)});
test('reject NaN, wrong-side evidence, stale eligibility and exclusions',()=>{for(const r of [{...row('1'),side:'under'},row('1','points',NaN),{...row('1'),eligible:false},{...row('1'),matchupGames:NaN},{...row('1'),forecast:NaN}])assert.equal(engine.candidate(r),null);assert.equal(engine.build([row('1')],{excludedMarkets:['rebounds']}).picks.length,0);assert.equal(engine.chance(row('1'),NaN),null)});
test('an adverse simulated adjustment does not veto independently supported OVER matchup evidence',()=>{const supported=row('supported','rebounds',-.1);const candidate=engine.candidate(supported);assert(candidate,'75+ eligible research must not be blocked by the sign of a modeled projection boost');assert.equal(candidate.score,85);assert.equal(candidate.matchupBoost,-.1);assert.equal(engine.build([supported]).picks.length,1);assert.equal(engine.candidate({...supported,matchupRating:{score:74,side:'over',factors:[]}}),null,'Rating minimum still applies');assert.equal(engine.candidate({...supported,reviewRequired:true}),null,'Safety review is still mandatory');assert.equal(engine.candidate({...supported,matchupBoost:NaN}),null,'Non-finite model adjustments still fail closed');});
test('joint probability comes from aligned outcomes and conflicting pairs are excluded',()=>{const a={...row('a'),samples:[10,10,10,10,10,0,0,0]},b={...row('b'),samples:[0,0,0,10,10,10,10,10]};const r=engine.build([a,b]);assert.equal(r.picks.length,1);const positive=engine.build([a,{...b,samples:a.samples}]);assert.equal(positive.picks.length,2);assert.equal(positive.jointHitRate,5/8);assert.notEqual(positive.jointHitRate,(5/8)**2)});
test('same-game joint outcomes cannot mix different or unverified simulation batches',()=>{
 const a={...row('a'),outcomeSetId:'batch-a'},b={...row('b'),outcomeSetId:'batch-b'};
 assert.equal(engine.build([a,b]).picks.length,1);
 assert.equal(engine.build([a,row('b')]).picks.length,1);
 assert.equal(engine.build([a,{...b,outcomeSetId:'batch-a'}]).picks.length,2);
});
const possessions=require('../nba_possession_engine');
const matchups=require('../nba_matchup_discovery');
test('actual NBA matchup and game-first engines select the same supported role-based alternate lines',()=>{
 const clock=Date.parse('2026-11-04T18:00Z'),stamp=new Date(clock).toISOString(),positions=['PG','SG','SF','PF','C'],teams=['A','B','C','D','E','F'];
 const rosters={generated_at:stamp,teams:{},players:{}},availability={generated_at:stamp,status:'ok',injuries:[]};
 for(const team of teams){
  rosters.teams[team]=[...positions.map(position=>team+position),team+'Cbench'];
  for(const position of positions)rosters.players[team+position]={team,name:team+' '+position,position};
  rosters.players[team+'Cbench']={team,name:team+' C bench',position:'C'};
 }
 const player=(team,position,i)=>{
  const rebounds=team==='A'&&position==='C'?18+i%3:8;
  return {id:team+position,name:team+' '+position,team,position,starter:true,stats:{MIN:'40',PTS:'20',FG:'10-20','3PT':'0-0',FT:'0-0',OREB:'2',DREB:String(rebounds-2),REB:String(rebounds),AST:String(team==='A'&&position==='PG'?9:3),TO:'2'}};
 };
 const rotation=(team,i)=>[...positions.map(position=>player(team,position,i)),{...player(team,'C',i),id:team+'Cbench',name:team+' C bench',starter:false,stats:{...player(team,'C',i).stats,REB:'8',OREB:'2',DREB:'6'}}];
 const games=[];
 for(let i=0;i<10;i++)for(let pair=0;pair<3;pair++)games.push({id:'prior-'+i+'-'+pair,date:new Date(clock-(11-i)*86400000).toISOString(),status:'STATUS_FINAL',season_type:2,home:teams[pair*2],away:teams[pair*2+1],players:[...rotation(teams[pair*2],i),...rotation(teams[pair*2+1],i)]});
 const input={generated_at:stamp,games},next={id:'next',home:'A',away:'B',date:new Date(clock+6*3600000).toISOString(),status:'STATUS_SCHEDULED'};
 // Starter-only research requires explicit, current projected lineup evidence.
 const context={generated_at:stamp,sources:{lineups:{retrieved_at:stamp}},games:{[next.id]:{tipoff:next.date,observed_at:stamp,teams:Object.fromEntries(['A','B'].map(team=>[team,{status:'PROJECTED',starters:positions.map(position=>({name:team+' '+position}))}]))}}};
 const withoutLineup=engine.analyze(next,input,availability,rosters,null,clock);
 assert.equal(withoutLineup.rows.length,0,'No projected starters means no supported starter prop rows');
 const priorDraws=possessions.draws;let draws=0,analysis,research;
 try{
  possessions.draws=(...args)=>{draws++;return priorDraws(...args)};
  analysis=engine.analyze(next,input,availability,rosters,context,clock);
  research=matchups.analyze(next,input,rosters,availability,clock,{context});
 }finally{possessions.draws=priorDraws}
 assert.equal(draws,1,'The actual shared role helper and matchup analyzer must reuse game-first draws');
 assert.equal(analysis.reason,null);assert(research.candidates.length>0);assert(analysis.rows.length>0);assert(analysis.rows.every(r=>!String(r.playerId).endsWith('bench')),'Bench props must stay excluded');
 const aliases={pr:'Points + Rebounds',pa:'Points + Assists',ra:'Rebounds + Assists',pra:'PRA'};
 for(const pick of research.candidates){
  const r=analysis.rows.find(r=>String(r.playerId)===String(pick.playerId)&&r.market===(aliases[pick.market]||pick.market)&&r.side===pick.side);
  assert(r,'Every shared supported matchup market has a game-first row');assert.equal(r.roleEvidence.roleStatus,'SUPPORTED');
  assert.equal(r.selectedLineEvidence.line,pick.recommendedOverLine);assert.deepEqual(r.selectedLineEvidence,pick.selectedLineEvidence);
  assert.equal(r.selectedLineEvidence.sampleKind,'role_adjusted_history');assert.deepEqual(r.inputTimes,r.roleEvidence.inputTimes);
 }
 const ticket=engine.build(analysis.rows);assert(ticket.bestSingle);const leading=analysis.rows.find(r=>r.key===ticket.bestSingle.key);assert(leading?.selectedLineEvidence?.available);assert(ticket.bestSingle.line<=leading.selectedLineEvidence.line,'Default line cannot exceed the supported history selection');assert(ticket.bestSingle.probability>=.5,'Default role-supported line must also pass the simulation floor');
 assert.equal(ticket.bestSingle.probability,ticket.bestSingle.samples.filter(x=>ticket.bestSingle.side==='under'?x<ticket.bestSingle.line:x>ticket.bestSingle.line).length/1000);
 assert(analysis.rows.every(r=>r.samples.length===1000&&r.outcomeSetId===analysis.rows[0].outcomeSetId));
 const unders=new Map(analysis.rows.filter(r=>r.side==='under').map(r=>[r.playerId+'|'+r.market,r]));
 for(const r of analysis.rows.filter(r=>r.side==='over')){
  const other=unders.get(r.playerId+'|'+r.market);
  assert(other);assert.equal(r.samples,other.samples,'Both directions must reuse one identical simulation array');
  assert.equal(r.distribution,other.distribution,'Both directions must share empirical distribution');
  const sorted=[...r.samples].sort((a,b)=>a-b);
  const q=p=>{const index=(sorted.length-1)*p;return sorted[Math.floor(index)]+(sorted[Math.ceil(index)]-sorted[Math.floor(index)])*(index%1)};
  assert.equal(r.median,q(.5));assert.equal(r.distribution.p10,q(.1));assert.equal(r.distribution.p90,q(.9));
  assert.equal(r.distribution.sampleCount,r.samples.length);
  assert(r.distribution.p10<=r.median&&r.median<=r.distribution.p90);
 }
});
const read=n=>JSON.parse(fs.readFileSync('data/'+n+'.json'));const feed=read('nba_games'),inj=read('nba_injuries'),roster=read('nba_rosters'),context=read('nba_game_context');const now=Math.max(...[feed,inj,roster].map(d=>Date.parse(d.generated_at)))+1000;
// Published snapshots update independently. Assess the actual timestamps; a
// newer injury report must not make an older game feed appear fresh.
const upcoming=feed.games.filter(g=>g.status==='STATUS_SCHEDULED'&&Date.parse(g.date)>now),checked=[];
const game=upcoming.find(g=>{const analysis=engine.analyze(g,feed,inj,roster,context,now);checked.push({game:g,analysis});return analysis.reason===null&&analysis.rows.length>0});
test('real cache either supports player research or visibly withholds unsupported inputs',t=>{
 if(!game){
  const cases=checked.length?checked:[{game:feed.games.find(g=>Number.isFinite(Date.parse(g.date))),analysis:null}];
  for(const entry of cases){
   const a=entry.analysis||engine.analyze(entry.game,feed,inj,roster,context,now);
   if(a.reason!==null){assert.equal(typeof a.reason,'string');assert(a.reason.length)}
   assert.deepEqual(a.rows,[]);assert.equal(engine.build(a.rows).picks.length,0);
   // A supported base rotation can still fail an uncertain in/out draw.
   // Freshness and cutoff failures must also be enforced before simulation.
   if(/Fresh game, injury and roster|closed after tipoff/.test(a.reason||''))assert.throws(()=>possessions.build(entry.game,feed,inj,roster,now,{context}),error=>error.message===a.reason);
  }
  t.diagnostic('Actual cache withheld: '+(cases[0].analysis?.reason||'No supported pregame player opportunities'));return;
 }
 const a=engine.analyze(game,feed,inj,roster,context,now);assert.equal(a.reason,null);assert(a.rows.length);const ticket=engine.build(a.rows);assert(ticket.picks.every(r=>r.score>=engine.minimumScore(r.market)));assert.equal(ticket.bestSingle===null,ticket.topThree.length===0);assert(a.rows.every(r=>r.samples.length===1000&&r.reason.includes(r.name)&&r.reason.includes('Pace')&&r.minutes>=20));const exclude=ticket.picks[0]?.market||'points';assert(engine.build(a.rows,{excludedMarkets:[exclude]}).picks.every(r=>r.market!==exclude));const copied=JSON.stringify(a.rows);engine.build(a.rows,{lines:{[a.rows[0].key]:1000}});assert.equal(JSON.stringify(a.rows),copied);const outName=(inj.injuries||[]).filter(p=>/OUT|INACTIVE|DOUBTFUL/.test(p.status)).map(p=>p.player);assert(!a.rows.some(r=>outName.includes(r.name)));
});
test('missing, stale and post-tipoff inputs produce visible reasons and no invented picks',()=>{
 const fixture=game||upcoming[0]||{id:'freshness-test',home:'A',away:'B',status:'STATUS_SCHEDULED',date:new Date(now+6*3600000).toISOString()};
 for(const analysis of [engine.analyze(fixture,feed,null,roster,null,now),engine.analyze(fixture,{...feed,generated_at:'2000-01-01'},inj,roster,context,now),engine.analyze(fixture,feed,inj,roster,context,Date.parse(fixture.date)+1)]){assert.equal(typeof analysis.reason,'string');assert(analysis.reason.length);assert.deepEqual(analysis.rows,[]);assert.equal(engine.build(analysis.rows).picks.length,0)}
 assert.equal(engine.build([]).jointHitRate,null);
 // Independent synthetic snapshots isolate the freshness boundary without
 // altering any real cache timestamp or pretending missing history exists.
 const clock=Date.parse('2026-11-01T12:00:00Z'),stamp=new Date(clock).toISOString(),synthetic={id:'freshness-boundary',home:'A',away:'B',status:'STATUS_SCHEDULED',date:new Date(clock+6*3600000).toISOString()},emptyFeed={generated_at:stamp,games:[]},availability={generated_at:stamp,status:'ok',injuries:[]},rosters={generated_at:stamp,teams:{}};
 const check=(f,at=clock,g=synthetic)=>engine.analyze(g,f,availability,rosters,null,at);
 assert.match(check(emptyFeed).reason,/At least eight earlier complete shooting box scores/,'coherent fresh snapshots pass freshness but do not invent historical evidence');
 assert.match(check({...emptyFeed,generated_at:new Date(clock-12*3600000).toISOString()}).reason,/At least eight earlier/,'the exact 12-hour boundary remains allowed');
 const stale={...emptyFeed,generated_at:new Date(clock-12*3600000-1).toISOString()};assert.throws(()=>possessions.build(synthetic,stale,availability,rosters,clock),/Fresh game, injury and roster/);assert.match(check(stale).reason,/Fresh game, injury and roster/);
 const near={...synthetic,date:new Date(clock+3600000).toISOString()};assert.match(check(emptyFeed,clock+15*60000,near).reason,/At least eight earlier/);assert.match(check(emptyFeed,clock+15*60000+1,near).reason,/At least eight earlier/,'No special late injury expiry');assert.match(check(emptyFeed,Date.parse(near.date)-1,near).reason,/At least eight earlier/);assert.match(check(emptyFeed,Date.parse(near.date),near).reason,/closed after tipoff/);
});

test('history-selected alternate must also have simulated support without lowering conventional floors',()=>{
 const r=row('1');
 const role={eligible:true,roleStatus:'SUPPORTED',status:'ACTIVE',playerId:'1',team:'A',historyGames:10,projectedMinutes:30,minutesLow:29,minutesHigh:31,holdReasons:[],sampleKind:'role_adjusted_history',selectionSamples:{rebounds:Array(10).fill(10)}};
 const input={...r,team:'A',roleEvidence:role,samples:[4,5,5,6,6,7,8,9]};
 const result=engine.candidate(input);
 assert(result);assert(result.line<result.defaultLineEvidence.line);
 assert(result.probability>=.5);assert(result.selectedLineEvidence.simulationFrequency>=.5);
 assert.equal(result.score,85);
 assert.equal(engine.candidate({...input,samples:Array(8).fill(2)}),null);
 assert.equal(engine.candidate({...input,matchupRating:{score:79}}),null);
});

test('paired market pricing removes vig, accounts for pushes and leaves matchup evidence unchanged',()=>{
 const input={...row('priced'),samples:[5,7,8,8,9,10,11,12],median:8.5,distribution:{p10:6.4,p90:11.3,sampleCount:8},volumeEvidence:{minutesCV:.12}};
 const pick=engine.candidate(input,[],{[input.key]:8});
 assert(pick);assert.equal(pick.score,85);
 assert.equal(pick.riskEvidence.pushFrequency,2/8);
 assert.equal(pick.riskEvidence.lossFrequency,2/8);
 assert.equal(pick.riskEvidence.overFrequency,4/8);
 assert(pick.underRisks.some(x=>x.includes('Push frequency')));
 const before=JSON.stringify(pick);
 const quote={line:8,over:-130,under:110,book:'Test book',observedAt:'2026-11-04T18:00:00Z'};
 const value=engine.marketValue(pick,quote);
 assert(value);
 const fair=(130/230)/(130/230+100/210);
 assert(Math.abs(value.noVigOver-fair)<1e-12);
 assert(Math.abs(value.conditionalWin-2/3)<1e-12);
 assert(Math.abs(value.edge-(2/3-fair))<1e-12);
 assert(Math.abs(value.expectedReturn-(.5*100/130-.25))<1e-12);
 assert.equal(JSON.stringify(pick),before,'Pricing must not rewrite independent projections or score');
 for(const q of [null,{...quote,line:8.5},{...quote,under:undefined},{...quote,over:-99},{...quote,book:''},{...quote,observedAt:'invalid'}])assert.equal(engine.marketValue(pick,q),null);
 const alt=engine.candidate(input,[],{[input.key]:8.5});
 assert(alt);assert.equal(alt.score,pick.score);assert.equal(alt.riskEvidence.pushFrequency,0);
 assert.equal(engine.marketValue(alt,quote),null,'A quote at another line cannot price the selected prop');
});

test('price movement separates vig from fair probability and rejects incomparable or future observations',()=>{
 const input={...row('movement'),game:{date:'2026-11-04T20:00:00Z'}};
 const pick=engine.candidate(input,[],{[input.key]:9.5});
 assert(pick);
 const prior={key:pick.key,line:9.5,over:-110,under:-110,book:'Test book',observedAt:'2026-11-04T17:00:00Z'};
 const latest={...prior,over:-130,under:110,observedAt:'2026-11-04T18:00:00Z'};
 const asOf=Date.parse('2026-11-04T18:05:00Z');
 const movement=engine.priceMovement(pick,prior,latest,asOf);
 assert(movement);
 assert.equal(movement.elapsedMinutes,60);assert.equal(movement.currentQuoteAgeMinutes,5);
 assert.equal(movement.overOddsBefore,-110);assert.equal(movement.overOddsAfter,-130);
 assert(Math.abs(movement.noVigOverChange-((130/230)/(130/230+100/210)-.5))<1e-12);
 assert(Math.abs(movement.overroundChange-(130/230+100/210-220/210))<1e-12);
 for(const q of [{...latest,key:'different'},{...latest,book:'Other'},{...latest,line:10.5},{...latest,observedAt:prior.observedAt},{...latest,observedAt:'2026-11-04T18:06:00Z'}])assert.equal(engine.priceMovement(pick,prior,q,asOf),null);
 assert.equal(engine.priceMovement(pick,prior,{...latest,observedAt:'2026-11-04T20:00:00Z'},Date.parse('2026-11-04T21:00:00Z')),null);
 const symmetric=engine.priceMovement(pick,prior,{...latest,over:-120,under:-120},asOf);
 assert(symmetric);assert.equal(symmetric.noVigOverChange,0);assert(symmetric.overroundChange>0);
});

test('alternate-line risk flags describe downside and workload without changing matchup score',()=>{
 const input={...row('trap'),median:10.5,distribution:{p10:4.5,p90:13.3,sampleCount:8},volumeEvidence:{minutesCV:.25}};
 const standard=engine.candidate(input);
 const lower=engine.candidate(input,[],{[input.key]:6.5});
 assert(standard);assert(lower);
 // The conventional rebound grid omits 8.5; 7.5 and 9.5 tie around 75%, so the higher line wins.
 assert.equal(standard.line,9.5);
 assert.equal(lower.probability,7/8);
 assert.equal(lower.score,standard.score);
 assert.equal(lower.matchupQuality,standard.matchupQuality);
 assert.equal(lower.trapEvidence.referenceLine,standard.line);
 assert.equal(lower.trapEvidence.belowReference,true);
 assert.equal(lower.trapEvidence.pricingStatus,'UNPRICED');
 assert.equal(lower.trapEvidence.calibrated,false);
 const flags=lower.trapEvidence.flags.map(x=>x.code);
 for(const code of ['LOWER_THAN_RESEARCH_LINE','DOWNSIDE_EXPOSURE','VARIABLE_MINUTES','HIGH_FREQUENCY_UNPRICED'])assert(flags.includes(code),code);
 assert(!standard.trapEvidence.flags.some(x=>x.code==='LOWER_THAN_RESEARCH_LINE'||x.code==='HIGH_FREQUENCY_UNPRICED'));
 const unknown=engine.candidate(row('unknown'));
 assert(unknown);assert(!unknown.trapEvidence.flags.some(x=>x.code==='VARIABLE_MINUTES'||x.code==='DOWNSIDE_EXPOSURE'));
 const stable=engine.candidate({...input,volumeEvidence:{minutesCV:.05}},[],{[input.key]:6.5});
 assert(stable);assert(!stable.trapEvidence.flags.some(x=>x.code==='VARIABLE_MINUTES'));
 assert.equal(stable.score,lower.score);
 assert.equal(engine.candidate({...input,matchupRating:{score:79}},[],{[input.key]:6.5}),null);
});

test('NBA book comparison accepts optional paired prices without changing the research line',()=>{
 const compare=require('../nba_book_compare').compare;
 const samples=Array.from({length:200},(_,i)=>i<100?10:i<150?8:6);
 const input={line:'8',odds:'-130',samples,projection:8.5,recommendedLine:9.5,side:'over'};
 const single=compare(input),paired=compare({...input,oppositeOdds:'+110'});
 assert.equal(single.status,'compared');assert.equal(single.noVig,null);
 assert.equal(paired.win,.5);assert.equal(paired.push,.25);assert.equal(paired.loss,.25);
 assert(Math.abs(paired.noVig-(130/230)/(130/230+100/210))<1e-12);
 assert(Math.abs(paired.overround-(130/230+100/210-1))<1e-12);
 assert(Math.abs(paired.modelFairGap-(2/3-paired.noVig))<1e-12);
 assert(Math.abs(paired.expectedReturn-(.5*100/130-.25))<1e-12);
 assert(paired.text.includes('original suggested OVER 9.5 is unchanged'));
 assert(paired.text.includes('Not a validated edge'));
 assert.equal(compare({...input,oppositeOdds:'-90'}).status,'invalid');
 const missing=compare({...input,samples:[],oppositeOdds:'+110'});
 assert.equal(missing.modelFairGap,null);assert.equal(missing.expectedReturn,null);
 assert(Number.isFinite(missing.noVig));
 const under=compare({...input,side:'under',odds:'+110',oppositeOdds:'-130'});
 assert(Math.abs(under.noVig+paired.noVig-1)<1e-12);
 assert.equal(under.win,.25);assert.equal(under.push,.25);
});

test('NBA price screen keeps fair-market gap separate from offered-price edge and never issues PLAY',()=>{
 const compare=require('../nba_book_compare').compare;
 const samples=Array.from({length:1000},(_,i)=>i<580?10:5);
 const input={line:'7.5',samples,side:'over'};
 const thin=compare({...input,odds:'-130',oppositeOdds:'+130'});
 assert.equal(thin.priceScreen,'PASS_MARGIN');
 assert(thin.priceEdge<.05);assert.equal(thin.play,false);
 const margin=compare({...input,odds:'-110'});
 assert.equal(margin.priceScreen,'RESEARCH_MARGIN_MET');
 assert(margin.priceEdge>=.05);assert(margin.expectedReturn>=.04);
 assert.equal(margin.noVig,null);assert.equal(margin.play,false);
 assert.equal(compare({...input,odds:'-250'}).priceScreen,'PASS_PRICE');
 assert.equal(compare({...input,samples:[],odds:'-110'}).priceScreen,'HOLD_OUTCOMES');
 assert.equal(compare({...input,samples:Array(1000).fill(8),line:'8',odds:'-110'}).priceScreen,'HOLD_OUTCOMES');
});

test('manual paired NBA price history is local, exact-line, pregame and timestamped',()=>{
 const {saveQuote,HISTORY_KEY}=require('../nba_book_compare');
 const map=new Map(),storage={getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v)};
 const now=Date.parse('2026-11-04T17:00:00Z'),row={key:'game|player|points',side:'over',game:{date:'2026-11-04T20:00:00Z',status:'STATUS_SCHEDULED'}};
 const quote={book:'Hard Rock',line:'19.5',odds:'-110',oppositeOdds:'-110',now};
 assert.equal(saveQuote(storage,row,quote).saved,true);
 assert.equal(saveQuote(storage,row,quote).saved,false);
 const next=saveQuote(storage,row,{...quote,odds:'-120',oppositeOdds:'-120',now:now+60000});
 assert(next.saved);assert.equal(next.movement.fairChange,0);assert(next.movement.vigChange>0);
 assert.equal(saveQuote(storage,row,{...quote,line:'20.5',now:now+120000}).movement,null);
 assert.equal(saveQuote(storage,row,{...quote,book:'Other',now:now+120000}).movement,null);
 assert.equal(saveQuote(storage,row,{...quote,oppositeOdds:'',now:now+180000}).saved,false);
 assert.equal(saveQuote(storage,row,{...quote,now:Date.parse(row.game.date)}).saved,false);
 assert.equal(JSON.parse(map.get(HISTORY_KEY)).length,4);
 map.set(HISTORY_KEY,'invalid');assert.equal(saveQuote(storage,row,{...quote,now:now+180000}).saved,false);assert.equal(map.get(HISTORY_KEY),'invalid');
});

test('competitive game primary does not promote a conservative history milestone',()=>{
 const input={...row('example','points'),forecast:23.08,median:26,matchupRating:{score:98,factors:[]},samples:[...Array(580).fill(26),...Array(170).fill(25),...Array(250).fill(15)],selectedLineEvidence:{available:true,side:'over',line:14.5,frequency:.9,sampleKind:'role_adjusted_history',policy:'historical'}};
 const base=engine.build([input]);assert.equal(base.bestSingle.line,14.5);
 const result=engine.build([input],{competitivePrimary:true});assert.equal(result.bestSingle.line,25.5);assert.equal(result.bestSingle.score,98);assert.equal(result.bestSingle.probability,.58);assert.equal(result.bestSingle.primaryLineKind,'competitive');assert.equal(result.bestSingle.saferAlternate.line,14.5);assert.equal(result.topThree[0].line,25.5);assert.equal(result.qualifying[0].line,25.5);
 const noLine={...input,samples:Array(1000).fill(16),forecast:16,median:16};
 const pass=engine.build([noLine],{competitivePrimary:true});assert.equal(pass.bestSingle,null);assert.equal(pass.topThree.length,0);assert.equal(pass.picks.length,0);assert.equal(pass.qualifying[0].primaryLineKind,'alternate_only');
 const manual=engine.build([input],{competitivePrimary:true,lines:{[input.key]:19.5}});assert.equal(manual.bestSingle,null);assert.equal(manual.qualifying[0].line,19.5);assert.equal(manual.qualifying[0].primaryLineKind,'manual');
 assert.equal(engine.build([{...input,matchupRating:{score:79}}],{competitivePrimary:true}).qualifying.length,0);
});
