'use strict';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto');
const ROOT=path.resolve(__dirname,'..'),read=(file,fallback={})=>fs.existsSync(path.join(ROOT,file))?JSON.parse(fs.readFileSync(path.join(ROOT,file),'utf8')):fallback;
const hash=files=>crypto.createHash('sha256').update(files.map(f=>fs.readFileSync(path.join(ROOT,f),'utf8')).join('\n')).digest('hex').slice(0,12);
const fresh=(stamp,now,h=24)=>Number.isFinite(Date.parse(stamp))&&Date.parse(stamp)<=now+300000&&now-Date.parse(stamp)<=h*3600000;
const nbaLinePolicy=require('../nba_prop_lines'),nbaMinimum=nbaLinePolicy.minimumScore;
const nbaAuto=require('../nba_auto_alt_ui');
const recommendationScore=(score,minimum=75)=>Number.isFinite(score)&&score>=minimum&&score<=100;
function nbaSelectionEvidence(row){
 const role=row.roleEvidence,line=row.selectedLineEvidence,defense=row.weakness;
 if(!role||!line)return null;
 const number=value=>typeof value==='number'&&Number.isFinite(value)?value:null;
 const text=value=>typeof value==='string'&&value.trim()?value:null;
 // Freeze only the evidence available to this producer at capture time.
 // Missing older fields stay explicit null; they are never reconstructed.
 return {role:{projectedMinutes:number(role.projectedMinutes),minutesLow:number(role.minutesLow),minutesHigh:number(role.minutesHigh),historyGames:number(role.historyGames),roleStatus:text(role.roleStatus)},
  line:{policy:text(line.policy),sampleKind:text(line.sampleKind)||text(role.sampleKind),frequency:number(line.frequency),milestone:number(line.milestone),strictOverLine:number(line.line)},
  defense:defense?{basis:text(defense.allowanceBasis),normalizedAllowed:number(defense.normalizedAllowed),normalizedLeagueAverage:number(defense.normalizedLeagueAverage),shrinkage:number(defense.shrinkage)}:null};
}
function captureSources(now=Date.now(),overrides={}){
 const fullScale=overrides.fullScaleResearch===true;
 if(fullScale&&!['NBA','NFL'].includes(overrides.onlySport))throw Error('Full-scale research must explicitly scope one sport');
 const researchDraws=fullScale?100000:10000;
 const picks=[],coverage=[],researchRows=[],researchCoverage=[],nflResearchRows=[],nflResearchCoverage=[],ticketRows=[],ticketCoverage=[];
 const attempt=(sport,run)=>{if(overrides.onlySport&&overrides.onlySport!==sport)return;try{run()}catch(e){coverage.push({sport,status:'error',reason:e.message})}};
 attempt('NBA',()=>{
  const matchups=overrides.nbaMatchups||require('../nba_matchup_discovery'),gf=overrides.nbaGameFirst||require('../nba_game_first');
  const feed=overrides.nbaInputs?.feed||read('data/nba_games.json'),rosters=overrides.nbaInputs?.rosters||read('data/nba_rosters.json'),injuries=overrides.nbaInputs?.injuries||read('data/nba_injuries.json'),context=overrides.nbaInputs?.context||read('data/nba_game_context.json');
  const selectionFiles=['nba_matchup_discovery.js','nba_prop_evidence.js','nba_prop_lines.js','nba_possession_engine.js','nba_game_context.js'];
  const version='nba-matchup-'+hash(selectionFiles),gameFirstVersion='nba-game-first-'+hash(['nba_game_first.js',...selectionFiles]);
  const competitiveVersion=nbaLinePolicy.COMPETITIVE_POLICY+'-'+hash(['nba_auto_alt_ui.js','nba_game_first.js',...selectionFiles]);
  const nowDay=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
  const games=(feed.games||[]).filter(g=>g.status==='STATUS_SCHEDULED'&&Date.parse(g.date)>now&&new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(g.date))===nowDay);
  const nbaDraftPool=[];
  for(const g of games){const result=matchups.analyze(g,feed,rosters,injuries,now,{context});
   for(const r of (result.ready===true?result.candidates:[]).filter(r=>r.eligible===true&&['over','under'].includes(String(r.side||'over').toLowerCase())&&recommendationScore(r.researchScore,nbaMinimum(r.market))&&(r.side!=='under'||nbaLinePolicy.underEvidence(r)&&Number.isFinite(r.recommendedOverLine))&&nbaLinePolicy.selectionMarket(r.market)))picks.push({sport:'NBA',board:'Best Props',gameId:String(g.id),startsAt:g.date,playerId:r.playerId,player:r.name,team:r.team,opponent:r.opponent,market:r.market,side:r.side==='under'?'under':'at_least',line:r.side==='under'?r.recommendedOverLine:r.baseline,score:r.researchScore,scoreKind:'Matchup score /100',modelVersion:version,label:r.name+' '+(r.side==='under'?'UNDER '+r.recommendedOverLine:r.baseline+'+')+' '+(matchups.labels[r.market]||r.market),reason:r.matchupRating.factors.map(f=>f.label+': '+f.points+'/'+f.max).join('; '),inputs:{recommendationScope:'best-props-visible',feed:r.roleEvidence?.inputTimes?.games||feed.generated_at,rosters:rosters.generated_at,injuries:injuries.generated_at,...r.roleEvidence?.inputTimes,context:context?.generated_at||null,selectionEvidence:nbaSelectionEvidence(r)}});
   if(!result.ready)coverage.push({sport:'NBA',gameId:String(g.id),status:'withheld',reason:result.reason});
   const analysis=fullScale?gf.analyze(g,feed,injuries,rosters,context,now,{count:100000,recommendationRowsOnly:true}):gf.analyze(g,feed,injuries,rosters,context,now),ticket=gf.build((analysis.rows||[]).filter(row=>nbaLinePolicy.selectionMarket(row.market)));
   // Track only the game-first best single, top three, or actual ticket, not every simulation candidate.
   // Alternate-line menus are research options, not independently recommended plays.
   const selected=new Map([...ticket.picks,...ticket.topThree,...(ticket.bestSingle?[ticket.bestSingle]:[])].map(p=>[p.key,p]));
   for(const r of [...selected.values()].filter(r=>nbaLinePolicy.recommendationSupported(r)&&recommendationScore(r.score,nbaMinimum(r.market)))){if(picks.some(p=>p.sport==='NBA'&&p.gameId===String(g.id)&&String(p.playerId)===String(r.playerId)&&p.market===r.market&&(p.side==='at_least'?'over':p.side)===r.side))continue;picks.push({sport:'NBA',board:'Game-first recommendations',gameId:String(g.id),startsAt:g.date,playerId:r.playerId,player:r.name,team:r.team,market:r.market,side:r.side,line:r.line,score:r.score,probability:r.probability,scoreKind:'Matchup score /100',modelVersion:gameFirstVersion,label:r.name+' '+r.side.toUpperCase()+' '+r.line+' '+r.market,reason:r.reason,inputs:{recommendationScope:'game-first-visible',...analysis.inputTimes,context:context?.generated_at||null,selectionEvidence:nbaSelectionEvidence(r)}});}
   const candidates=typeof gf.candidate==='function'?(analysis.rows||[]).map(row=>gf.candidate(row)).filter(Boolean):[];
   if(result.ready===true&&!analysis.reason){
    try{
     const parlay=require('../nba_parlay'),learning=require('../parlay_ticket_learning'),version='nba-ticket-'+hash(['nba_parlay.js','nba_game_first.js',...selectionFiles]);
     nbaDraftPool.push(...candidates);
     for(const count of [2,3,4,5]){
      const draft=parlay.generate(candidates,{count,mode:'sgp',gameId:String(g.id),now}),t=learning.nbaDraft(draft,{scope:String(g.id),mode:'same',version,now});
      if(t)ticketRows.push(t);ticketCoverage.push({sport:'NBA',mode:'same',scope:String(g.id),count,captured:!!t});
      const experiment=require('../parlay_weight_experiments').run(parlay,learning,candidates,{scope:String(g.id),mode:'same',count,version,now});
      ticketRows.push(...experiment.tickets);ticketCoverage.push(...experiment.coverage);
     }
    }catch(e){ticketCoverage.push({sport:'NBA',scope:String(g.id),error:e.message});}
   }
   for(const r of nbaAuto.shortlist(candidates)){
    const research=nbaAuto.research(r,now),line=research.competitive;
    if(research.status!=='research-only'||!line)continue;
    picks.push({sport:'NBA',board:'Competitive NBA Props',gameId:String(g.id),startsAt:g.date,
     playerId:r.playerId,player:r.name,team:r.team,market:r.market,side:r.side,line:line.line,
     score:r.score,scoreKind:'Matchup score /100',probability:line.frequency,modelVersion:competitiveVersion,
     label:r.name+' '+r.side.toUpperCase()+' '+line.line+' '+r.market,reason:r.reason,
     inputs:{recommendationScope:'competitive-props-visible',...analysis.inputTimes,context:context?.generated_at||null,
      selectionEvidence:nbaSelectionEvidence({...r,selectedLineEvidence:line})}});
   }
   if(result.ready===true&&!analysis.reason){
    const research=require('../nba_candidate_learning').candidates(g,analysis,picks,gameFirstVersion,now);
    researchRows.push(...research.rows);researchCoverage.push({gameId:String(g.id),...research.coverage});
   }
  }
  try{
   const parlay=require('../nba_parlay'),learning=require('../parlay_ticket_learning'),version='nba-ticket-'+hash(['nba_parlay.js','nba_game_first.js',...selectionFiles]);
   for(const count of [2,3,4,5]){const draft=parlay.generate(nbaDraftPool,{count,mode:'cross_game',now}),t=learning.nbaDraft(draft,{scope:nowDay,mode:'across',version,now});if(t)ticketRows.push(t);ticketCoverage.push({sport:'NBA',mode:'across',scope:nowDay,count,captured:!!t});const experiment=require('../parlay_weight_experiments').run(parlay,learning,nbaDraftPool,{scope:nowDay,mode:'across',count,version,now});ticketRows.push(...experiment.tickets);ticketCoverage.push(...experiment.coverage);}
  }catch(e){ticketCoverage.push({sport:'NBA',mode:'across',error:e.message});}
  coverage.push({sport:'NBA',status:!fresh(feed.generated_at,now,12)?'stale':'ok',games:games.length,bestPropsCandidates:picks.filter(p=>p.sport==='NBA'&&p.board==='Best Props').length});
  for(const p of picks.filter(p=>p.sport==='NBA'))p.inputs.recommendationMinimum=nbaMinimum(p.market);
  if(fullScale)return;
  const odds=overrides.nbaInputs?.odds||read('data/nba_market_odds.json');for(const p of picks.filter(p=>p.sport==='NBA')){const names={pr:'points_rebounds',pa:'points_assists',ra:'rebounds_assists',pra:'pra','Points + Rebounds':'points_rebounds','Points + Assists':'points_assists','Rebounds + Assists':'rebounds_assists',PRA:'pra','Steals + Blocks':'stocks'},side=p.side==='at_least'?'over':p.side,quoted=p.side==='at_least'?p.line-.5:p.line;const q=(odds.markets||[]).find(q=>String(q.game_id)===p.gameId&&String(q.player_id)===String(p.playerId)&&q.market===(names[p.market]||p.market)&&q.side===side&&q.line===quoted&&fresh(q.observed_at,now,1)&&Date.parse(q.observed_at)<=now&&Date.parse(q.observed_at)<Date.parse(p.startsAt)&&Number.isFinite(q.american_odds)&&Math.abs(q.american_odds)>=100);if(q){p.americanOdds=q.american_odds;p.priceObservedAt=q.observed_at;p.bookmaker=q.bookmaker;p.quotedLine=q.line;}}
 });
 attempt('NFL',()=>{
  const feed=overrides.nflInputs?.feed||read('data/matchups.json',[]),status=overrides.nflInputs?.status||read('data/status.json'),games=overrides.nflInputs?.games||read('data/game_picks.json');if(!fresh(status.generated_at,now,48)||!fresh(games.generated_at,now,48)){coverage.push({sport:'NFL',status:'stale',reason:'NFL feed older than 48 hours'});return;}
  const topPlays=require('../nfl_top_plays'),engine=overrides.nflEngine||require('../nfl_game_engine'),goal=require('../nfl_goal1');
  const defenseAudit=overrides.nflInputs?overrides.nflInputs.defenseAudit??null:read('data/defense_stats_audit.json');
  const records=require('../nfl_player_board').attachDefenseRanks(topPlays.mergeRecords(feed,status.rosterPlayers||[]),defenseAudit,status);
  const modelVersion='nfl-analyst-'+hash(['nfl_top_plays.js','nfl_goal1.js','nfl_game_engine.js','nfl_prop_weather.js']);
  const topPlaysVersion='nfl-top-plays-'+hash(['nfl_top_plays.js','nfl_goal1.js','nfl_player_board.js','nfl_td_matchup.js','nfl_game_engine.js','nfl_prop_weather.js']);
  const dateKey=t=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(t));
  const due=(games.games||[]).filter(g=>Date.parse(g.kickoff_at)>now&&Date.parse(g.kickoff_at)<now+7*86400000&&(!fullScale||dateKey(g.kickoff_at)===dateKey(now)));
  const nflDraftPool=[],nflResearchInputs=new Map();
  for(const g of due){const pool=records.filter(p=>[g.home,g.away].includes(p.team)&&[g.home,g.away].includes(p.opp));if(!pool.length)continue;
   let sim=null;
   try{
   sim=engine.simulate(pool,researchDraws,982451653,[],{collectSettlements:true,weatherFixture:g,weatherNow:now});const lookup=new Map(sim.markets.map(x=>[x.id+'|'+x.market+'|'+x.line,x]));
   const candidates=pool.flatMap(p=>topPlays.defs.map(d=>topPlays.choose(p,d,lookup,{fixture:g,now})).filter(Boolean)).sort((a,b)=>b.score-a.score);
   const selected=new Map([...goal.rankPlayers(candidates,3),...goal.buildTicket(candidates,4)].map(c=>[goal.marketId(c),c]));
   for(const c of [...selected.values()].filter(c=>recommendationScore(c.researchScore,goal.MIN_SCORE)))picks.push({sport:'NFL',board:'Game analyst (top 3/default ticket)',gameId:g.game_id,startsAt:g.kickoff_at,playerId:String(c.p.player_id),player:c.p.player,team:c.p.team,market:c.d.key,side:'at_least',line:c.line,score:c.researchScore,scoreKind:'NFL matchup score /100',modelVersion,label:c.p.player+' '+c.line+'+ '+c.d.label,reason:c.reasons.join(' '),probability:c.scenarioRate,inputs:{feed:status.generated_at,games:games.generated_at,rawRank:c.score,rating:c.rating??null}});

   }catch(error){coverage.push({sport:'NFL',gameId:g.game_id,status:'partial',reason:'Game analyst withheld: '+error.message})}
   // The compact game page and this adapter share one default selection model.
   // Capture the union of every category's visible top plays, even when a
   // player is outside the All-props top three. Independent TDs survive a
   // game-simulation failure. The retired full TD board emits no new picks;
   // its existing frozen records remain untouched in the append-only ledger.
   try{
    const displayed=topPlays.build(records,g,sim,{now,fixtures:games.games,feedGeneratedAt:status.generated_at,fixturesGeneratedAt:games.generated_at});
    if(sim&&displayed.ready){
     const poolCandidates=(displayed.parlayCandidates||[]).filter(c=>c.market!=='anytime_td').map(c=>({...c,fixture:displayed.fixture}));
     nflDraftPool.push(...poolCandidates);nflResearchInputs.set(String(g.game_id),{g,pool,sim,candidates:poolCandidates});
    }
    if(['pass','partial'].includes(displayed.status)&&displayed.reason)coverage.push({sport:'NFL',gameId:g.game_id,board:'Game top plays',status:displayed.status==='partial'?'partial':'withheld',reason:displayed.reason});
    for(const c of displayed.visible||[]){
     if(!recommendationScore(c.researchScore,goal.MIN_SCORE)||!['rushYards','recYards','rushRecYards','receptions','passYards','anytime_td'].includes(c.market)||!(c.market==='anytime_td'?c.side==='winner':(c.side==='at_least'||c.side==='under'&&c.rating?.side==='under'&&c.rating?.score===c.researchScore)&&Number.isFinite(c.line)&&c.line>0))continue;
     const touchdown=c.market==='anytime_td';

     picks.push({sport:'NFL',board:'Game top plays',gameId:g.game_id,startsAt:g.kickoff_at,playerId:String(c.p.player_id),player:c.p.player,team:c.p.team,opponent:c.p.opp,market:c.market,side:c.side,line:touchdown?null:c.line,score:c.researchScore,scoreKind:'NFL matchup score /100',modelVersion:topPlaysVersion,label:touchdown?c.p.player+' anytime rushing/receiving TD':c.p.player+' '+(c.side==='under'?'UNDER '+c.line:c.line+'+')+' '+c.d.label,reason:(c.reasons||[]).join(' '),...(Number.isFinite(c.scenarioRate)?{probability:c.scenarioRate}:{}),inputs:{feed:status.generated_at,games:games.generated_at,category:c.category,rawRank:c.score,weatherRank:c.weatherRank??null,weatherEffects:sim?.weatherEffects??null,rating:c.rating||null,roleLabel:c.roleLabel||null,opponentContext:c.opponentContext||null,depthChart:c.p.depthChart||null}});
    }
    if(sim&&displayed.ready){
     const research=require('../nfl_candidate_learning').capture(displayed.fixture,(displayed.parlayCandidates||[]).map(c=>({...c,fixture:displayed.fixture})),sim,picks,topPlaysVersion,now,require('../nfl_parlay').eligible);
     nflResearchRows.push(...research.rows);nflResearchCoverage.push({gameId:String(g.game_id),...research.coverage});
    }
   }catch(error){coverage.push({sport:'NFL',gameId:g.game_id,status:'partial',reason:'Game top plays withheld: '+error.message})}
  }
  try{
   const parlay=require('../nfl_parlay'),learning=require('../parlay_ticket_learning'),version='nfl-ticket-'+hash(['nfl_parlay.js','nfl_game_engine.js','nfl_goal1.js','nfl_top_plays.js','nfl_prop_weather.js','nfl_player_board.js','nfl_td_matchup.js']),plans=[];
   const add=(candidates,mode,scope,count)=>{const draft=parlay.generate(candidates,{count,mode:mode==='same'?'same':'across',gameId:mode==='same'?scope:undefined,now});if(!draft.shortfall&&draft.legs.length===count)plans.push({draft,mode,scope,count});else ticketCoverage.push({sport:'NFL',mode,scope,count,captured:false});};
   for(const [id,input] of nflResearchInputs)for(const count of [2,3,4,5])add(input.candidates,'same',id,count);
   const days=new Map();for(const c of nflDraftPool){const d=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(c.fixture.kickoff_at));if(!days.has(d))days.set(d,[]);days.get(d).push(c);}
   for(const [d,rows] of days)for(const count of [2,3,4,5])add(rows,'across',d,count);
   const shadow=require('../nfl_parlay_shadow'),shadowVersion=version+'-beam-'+hash(['nfl_parlay_shadow.js']);
   const required=new Map();for(const plan of plans)for(const c of plan.draft.legs){const id=String(c.fixture.game_id??c.fixture.id);if(!required.has(id))required.set(id,new Map());required.get(id).set(JSON.stringify([c.p.player_id,c.market]),{id:String(c.p.player_id),market:c.market});}
   // Capture all eligible standard markets for comparison, not just greedy selections.
   for(const [id,input] of nflResearchInputs){
    if(!required.has(id))required.set(id,new Map());
    for(const c of input.candidates)if(parlay.eligible(c,now))required.get(id).set(JSON.stringify([c.p.player_id,c.market]),{id:String(c.p.player_id),market:c.market});
   }
   const simulations=new Map();
   for(const [id,markets] of required){const input=nflResearchInputs.get(id);if(!input)continue;try{
    const next=engine.simulate(input.pool,researchDraws,982451653,[],{collectPlayerOutcomes:[...markets.values()],weatherFixture:input.g,weatherNow:now});
    if(next.count===input.sim.count&&next.seed===input.sim.seed&&next.modelVersion===input.sim.modelVersion&&(!input.sim.outcomeSetId||next.outcomeSetId===input.sim.outcomeSetId))simulations.set(id,next);else ticketCoverage.push({sport:'NFL',scope:id,error:'Outcome batch mismatch'});
   }catch(e){ticketCoverage.push({sport:'NFL',scope:id,error:e.message});}}
   for(const plan of plans){const t=learning.nflDraft(plan.draft,simulations,{scope:plan.scope,mode:plan.mode,version,now});if(t)ticketRows.push(t);ticketCoverage.push({sport:'NFL',mode:plan.mode,scope:plan.scope,count:plan.count,captured:!!t});}
   // Compare matched slots only; incomplete drafts are counted, never padded.
   const compare=(rows,mode,scope,count)=>{
    const draft=shadow.search(rows,simulations,{count,mode,gameId:mode==='same'?scope:undefined,now});
    const t=learning.nflDraft(draft,simulations,{scope,mode,version:shadowVersion,now});
    if(t)ticketRows.push(t);
    ticketCoverage.push({sport:'NFL',algorithm:'beam-shadow',mode,scope,count,captured:!!t,coverage:draft.coverage||null,reason:draft.reason});
   };
   for(const [id,input] of nflResearchInputs)for(const count of [2,3,4,5])compare(input.candidates,'same',id,count);
   for(const [d,rows] of days)for(const count of [2,3,4,5])compare(rows,'across',d,count);
  }catch(e){ticketCoverage.push({sport:'NFL',error:e.message});}
  if(fullScale)return;
  const tdPrices=overrides.nflInputs?.tdPrices||read('data/hardrock_anytime_td.json');
  if(fresh(tdPrices.retrieved_at_utc,now,1)){
   const norm=name=>String(name||'').split(',').reverse().join(' ').toLowerCase().replace(/[^a-z0-9]/g,'');
   for(const p of picks.filter(p=>p.sport==='NFL'&&p.market==='anytime_td')){
    const fixture=due.find(g=>g.game_id===p.gameId);
    const offered=(tdPrices.games||[]).filter(q=>{const m=q.fixture_metadata||{};return Date.parse(m.startTime)===Date.parse(p.startsAt)&&[m.participant1Abbr,m.participant2Abbr].sort().join('|')===[fixture.home,fixture.away].sort().join('|');});
    if(offered.length!==1)continue;
    const candidates=records.filter(r=>[fixture.home,fixture.away].includes(r.team)&&norm(r.player)===norm(p.player));
    const quotes=(offered[0].selections||[]).filter(q=>norm(q.player_name)===norm(p.player));
    if(candidates.length===1&&quotes.length===1){p.americanOdds=quotes[0].american_odds;p.priceObservedAt=tdPrices.retrieved_at_utc;p.bookmaker=tdPrices.source;p.priceFixture=offered[0].fixture_id;}
   }
  }
  coverage.push({sport:'NFL',status:coverage.some(c=>c.sport==='NFL'&&c.status==='partial')?'partial':'ok',games:due.length});
 });
 attempt('UFC',()=>{
  const schedule=read('ufc_schedule.json'),profiles=read('ufc_fighter_data.json'),history=read('ufc_history_data.json');if(!fresh(schedule.generated_at,now,168)){coverage.push({sport:'UFC',status:'stale',reason:'Saved schedule older than the app’s seven-day cache limit'});return;}
  const source=fs.readFileSync(path.join(ROOT,'ufc_app.js'),'utf8'),start=source.indexOf('function profileFor(c)'),end=source.indexOf('function topPick('),roundStart=source.indexOf('function confirmedRounds('),roundEnd=source.indexOf('function propQuoteKey(');if(start<0||end<start||roundStart<0)throw Error('UFC public pick source contract changed');
  const app=require('../ufc_app'),sandbox={root:{UFCMatchupResearch:require('../ufc_matchup_research'),UFCPropResearch:require('../ufc_prop_research'),UFCPickEngine:require('../ufc_pick_engine')},cache:profiles.fighters||{},cacheDate:profiles.generated_at,publicHistory:history.fighters||{},events:schedule.events||[],active:'',...app,fighterName:c=>c?.athlete?.displayName||c?.athlete?.fullName||c?.displayName||'Fighter TBD'};
  vm.createContext(sandbox);vm.runInContext(source.slice(start,end)+source.slice(roundStart,roundEnd),sandbox);
  const version='ufc-picks-'+hash(['ufc_app.js','ufc_pick_engine.js','ufc_matchup_research.js','ufc_prop_research.js']);let count=0;
  for(const event of schedule.events||[])for(const bout of event.competitions||[]){const at=Math.min(Date.parse(bout.date||bout.startDate||event.date),Date.parse(event.date));if(!Number.isFinite(at)||at<=now||at>now+7*86400000||bout.status?.type?.state!=='pre')continue;
   const fighters=[...(bout.competitors||[])].sort((a,b)=>(a.order||0)-(b.order||0));if(fighters.length!==2)continue;sandbox.active=String(event.id);const {pick,decision}=sandbox.fightPick(fighters,bout);count++;
   const common={sport:'UFC',gameId:String(bout.id),startsAt:new Date(at).toISOString(),modelVersion:version,team:null,inputs:{schedule:schedule.generated_at,profiles:profiles.generated_at,history:history.generated_at},score:null,scoreKind:'Evidence category (not /100)',confidence:decision?.confidence||'UNVALIDATED'};
   if(pick?.status==='pick')picks.push({...common,board:'Top fight pick',playerId:pick.side===0||pick.side===1?String(fighters[pick.side].id):null,player:pick.side===0||pick.side===1?sandbox.fighterName(fighters[pick.side]):null,market:pick.market,side:pick.market==='total'?/^Under /i.test(pick.label)?'under':'over':'winner',line:pick.line,method:pick.method,label:pick.label,reason:pick.reason});
   if(decision?.status==='PREDICTED_WINNER'&&(decision.side===0||decision.side===1))picks.push({...common,board:'Predicted winner',playerId:String(fighters[decision.side].id),player:decision.fighter,market:'winner',side:'winner',line:null,label:decision.fighter+' to win',reason:decision.reason});
  }
  coverage.push({sport:'UFC',status:'ok',bouts:count});
 });
 return {picks,coverage,researchRows,researchCoverage,nflResearchRows,nflResearchCoverage,ticketRows,ticketCoverage};
}
function resultSources(){const nba=read('data/nba_games.json'),nfl=read('data/recommendations/nfl_results.json'),history=read('ufc_history_data.json'),schedule=read('ufc_schedule.json');const bouts=new Map();
 for(const p of Object.values(history.fighters||{}))for(const b of p.recent_fights||[])if(/final|complete|post/i.test(b.status||''))bouts.set(String(b.bout_id),b);
 for(const event of schedule.events||[])for(const b of event.competitions||[]){if(bouts.has(String(b.id)))continue;const winner=(b.competitors||[]).find(c=>c.winner);if(b.status?.type?.completed||/CANCEL|POSTPON/i.test(b.status?.type?.name||''))bouts.set(String(b.id),{bout_id:String(b.id),status:b.status?.type?.completed?'final':b.status?.type?.name,winner:winner?.id||null,method_display:b.details?.text||b.status?.type?.detail||''});}
 return {nba,nfl,ufc:{bouts:[...bouts.values()]}};
}
module.exports={captureSources,resultSources,hash};
