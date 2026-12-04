const assert=require('node:assert/strict');
const {build,possessionEstimate}=require('./leakline_nba_box_pbp');
const normalize=require('./leakline_nba_defense_data');
const pos=['PG','SG','SF','PF','C'];
const stat={fieldGoalsAttempted:10,fieldGoalsMade:5,freeThrowsAttempted:0,reboundsOffensive:1,reboundsTotal:5,turnovers:1,assists:3,threePointersAttempted:2,threePointersMade:1,points:11,minutes:'PT48M00.00S'};
function team(n){return {teamId:n,teamTricode:'T'+n,statistics:Object.fromEntries(Object.entries(stat).filter(([k])=>k!=='minutes').map(([k,v])=>[k,5*v])),players:pos.map((position,i)=>({personId:10*n+i,name:'Fixture',played:'1',position,statistics:{...stat}}))};}
const game={gameId:'G1',gameStatus:3,homeTeam:team(1),awayTeam:team(2)};
let number=0;const actions=[...game.homeTeam.players,...game.awayTeam.players].flatMap(p=>Array.from({length:10},(_,i)=>({actionNumber:++number,personId:p.personId,isFieldGoal:1,actionType:i<2?'3pt':'2pt',shotResult:[0,2,3,4,5].includes(i)?'Made':'Missed',shotDistance:i<2?25:3})));
const input={game,actions,boxSource:'fixture box',pbpSource:'fixture pbp',date:'2026-11-01T00:00:00Z',season:'2026-27'};
const r=build(input);
assert.equal(r.playerRows.length,10);assert.equal(r.defensiveGames.length,2);assert.equal(r.issues.length,0);
assert.equal(r.playerRows[0].proxy.rebPct,10);assert.equal(r.playerRows[0].proxy.astPct,15);assert.equal(r.playerRows[0].proxy.threeShare,.2);assert.equal(r.playerRows[0].proxy.shotMix.rim,8);
assert.equal(possessionEstimate(game.homeTeam.statistics),50);
const d=normalize.build(r.defensiveGames,{season:input.season,asOf:'2026-12-01T00:00:00Z'});
assert.equal(d.rows.length,50);assert.equal(d.rows.find(x=>x.team==='T2'&&x.position==='PG'&&x.market==='PRA').allowed,19);
const bad=structuredClone(input);bad.game.homeTeam.players[0].position='G';
assert.equal(build(bad).defensiveGames.length,1);assert.equal(build({...bad,positionMap:{'10':{verified:true,gameId:'G1',source:'fixture lineup',position:'PG'}}}).defensiveGames.length,2);
const wrong=build({...input,actions:actions.slice(1)});assert.equal(wrong.playerRows[0].proxy.shotMix,null);
assert.throws(()=>build({...input,actions:[...actions,actions[0]]}),/duplicate PBP shot/);
console.log('LeakLine core box-score and play-by-play fixture tests passed');

const espn=require('./leakline_nba_position_source');
const pg=structuredClone(game);pg.homeTeam.score=55;pg.awayTeam.score=55;pg.homeTeam.players[0].name='José Test';
const event={id:'E1',competitions:[{status:{type:{completed:true}},competitors:[{homeAway:'home',team:{abbreviation:'T1'},score:'55'},{homeAway:'away',team:{abbreviation:'T2'},score:'55'}]}]};
assert.equal(espn.matchEvent(pg,{events:[event]}),'E1');
assert.equal(espn.matchEvent(pg,{events:[event,event]}),null);
const summary={header:{id:'E1'},boxscore:{players:[{team:{abbreviation:'T1'},statistics:[{athletes:[{athlete:{displayName:'Jose Test',position:{abbreviation:'PG'}}}]}]}]}};
const mapped=espn.mapPositions(pg,summary,'E1','fixture ESPN');
assert.equal(mapped['10'].position,'PG');assert.match(mapped['10'].method,/proxy/);
assert.deepEqual(espn.mapPositions(pg,summary,'E2','fixture ESPN'),{});
summary.boxscore.players[0].statistics[0].athletes[0].athlete.position.abbreviation='G';
assert.deepEqual(espn.mapPositions(pg,summary,'E1','fixture ESPN'),{});
console.log('LeakLine cross-source position mapping fixtures passed');

const injuries=require('./leakline_nba_injury_data');
const injuryOpts={source:'fixture ESPN',asOf:'2026-12-04T22:00:00Z'};
const rawInjuries={injuries:[{id:'1',displayName:'Fixture team',injuries:[
{athlete:{id:'123',displayName:'Test player'},status:'Out',date:'2026-12-04T19:00:00Z'},
{athlete:{id:'124',displayName:'Other player'},status:'Day-To-Day',date:'2026-12-04T18:00:00Z'},
{athlete:{id:'125',displayName:'Unknown player'},status:'Unknown',date:'2026-12-04T19:00:00Z'},
{athlete:{id:'126',displayName:'Future report'},status:'Out',date:'2026-12-05T19:00:00Z'}
]}]};
const ir=injuries.normalize(rawInjuries,injuryOpts);
assert.deepEqual(ir.rows.map(x=>x.status),['OUT','DAY_TO_DAY']);assert.equal(ir.unresolved.length,2);assert.equal(ir.completeAvailability,false);assert.equal(ir.official,false);
assert.equal(injuries.normalize({injuries:[]},injuryOpts).completeAvailability,false);
assert.throws(()=>injuries.normalize({},injuryOpts),/Invalid injury feed/);
console.log('LeakLine injury evidence fixtures passed');

const archive=require('./leakline_nba_archive_data');
const aSource='https://basketball-data.billmill.org/nba/test.parquet';
const ar={season:'2026-27',asOf:'2026-12-04T22:00:00Z',positions:[
{playerId:'10',teamId:'1',date:'2026-11-30',position:'PG',source:aSource},
{playerId:'10',teamId:'1',date:'2026-12-01',position:'SG',source:aSource},
{playerId:'10',teamId:'2',date:'2026-11-30',position:'PF',source:aSource}
],injuries:[
{gameId:'226000001',playerId:'10',teamId:'1',reportAt:'2026-12-01T00:00:00Z',status:'QUESTIONABLE',archivedOfficialReport:true,source:aSource},
{gameId:'226000001',playerId:'10',teamId:'1',reportAt:'2026-12-01T03:00:00Z',status:'OUT',archivedOfficialReport:true,source:aSource}
]};
const ai=archive.index(ar,ar.season,ar.asOf);
assert.equal(ai.positionsFor(game,'2026-12-01T23:00:00Z')['10'].position,'PG');
assert.deepEqual(ai.positionsFor(game,'2026-12-01T01:00:00Z'),{});
assert.deepEqual(ai.positionsFor(game,'2026-12-20T01:00:00Z'),{});
const rosterAI=archive.index({...ar,rosterPositions:[
{playerId:'11',teamId:'1',date:'2026-11-30',position:'SG',source:'https://basketball-data.billmill.org/nba/stats/rosters_daily/test.parquet'},
{playerId:'12',teamId:'1',date:'2026-11-30',position:'F',source:'https://basketball-data.billmill.org/nba/stats/rosters_daily/test.parquet'}]},ar.season,ar.asOf);
assert.equal(rosterAI.positionsFor(game,'2026-12-01T23:00:00Z')['11'].position,'SG');
assert.equal(rosterAI.positionsFor(game,'2026-12-01T23:00:00Z')['12'],undefined);
assert.equal(ai.injuryFor({gameId:'0226000001',playerId:'10',teamId:'1',asOf:'2026-12-01T01:00:00Z',tipoff:'2026-12-01T02:00:00Z'}).status,'QUESTIONABLE');
assert.equal(ai.injuryFor({gameId:'0226000001',playerId:'10',teamId:'1',asOf:'2026-12-01T01:00:00Z',tipoff:'2026-12-01T02:00:00Z',maxAgeMs:1000}),null);
assert.equal(ai.injuryFor({gameId:'0226000001',playerId:'10',teamId:'2',asOf:'2026-12-01T01:00:00Z',tipoff:'2026-12-01T02:00:00Z'}),null);
console.log('LeakLine archived position and injury time-bound fixtures passed');

const coverage=require('./leakline_nba_coverage');
const coverageGame={gameId:'0022600001',gameStatus:3,gameDateTimeUTC:'2026-12-01T00:00:00Z',homeTeam:{teamTricode:'ATL'},awayTeam:{teamTricode:'BOS'}};
const coverageOpts={games:[coverageGame],season:'2026-27',asOf:'2026-12-02T00:00:00Z'};
const oneCovered={team:'ATL',gameId:coverageGame.gameId,season:coverageOpts.season,verified:true};
const cov=coverage.analyze({...coverageOpts,defensiveGames:[oneCovered]});
assert.equal(cov.expectedTeamGames,2);assert.equal(cov.coveredTeamGames,1);assert.equal(cov.leagueReady,false);
assert.deepEqual(cov.teams.find(t=>t.team==='BOS').recentMissing,[coverageGame.gameId]);
assert.throws(()=>coverage.analyze({...coverageOpts,defensiveGames:[oneCovered,oneCovered]}),/Duplicate team-game/);
assert.throws(()=>coverage.analyze({...coverageOpts,defensiveGames:[{...oneCovered,gameId:'bad'}]}),/not in completed schedule/);
console.log('LeakLine defensive schedule coverage fixtures passed');

const playerProfiles=require('./leakline_nba_player_profiles');
const baseProfile=r.playerRows[0];
const profileRows=Array.from({length:5},(_,i)=>({...structuredClone(baseProfile),gameId:'profile-'+i,date:new Date(Date.UTC(2026,10,i+1)).toISOString()}));
const profileOpts={season:input.season,asOf:'2026-12-01T00:00:00Z'};
const prof=playerProfiles.build(profileRows,profileOpts)[0];
assert.equal(prof.rebPct,10);assert.equal(prof.astPct,15);assert.equal(prof.threeShare,.2);assert.equal(prof.threeAttempts36,1.5);assert.equal(prof.shotMix.rim,.8);assert.equal(prof.trackingVerified,false);
assert.equal(playerProfiles.build(profileRows.slice(0,4),profileOpts).length,0);
const uneven=structuredClone(profileRows);uneven[0].proxy.fga=30;uneven[0].proxy.threeAttempts=10;
assert.equal(playerProfiles.build(uneven,profileOpts)[0].threeShare,18/70);
assert.throws(()=>playerProfiles.build([...profileRows,profileRows[0]],profileOpts),/Duplicate profile game/);
const missing=structuredClone(profileRows);missing[0].proxy.shotMix=null;
assert.equal(playerProfiles.build(missing,profileOpts)[0].shotMix,null);
console.log('LeakLine season-weighted player profile fixtures passed');

const fit=require('./leakline_nba_fit');
const fitBase={...prof,position:'C',last5Minutes:32,rebPct:15,per36:{PTS:24,REB:12,AST:6,'3PM':1,PRA:42},astPct:25,threeShare:.1,threeAttempts36:2,shotMix:{rim:.6,paintNonRim:.15,midrange:.15,three:.1}};
assert.equal(fit.screen(fitBase,'REB').profile,'interior-rebounder');
assert.equal(fit.screen(fitBase,'AST').profile,'creator');
assert.equal(fit.screen(fitBase,'PTS').profile,'paint-scorer');
assert.equal(fit.screen(fitBase,'PRA').eligible,true);
assert.equal(fit.screen(fitBase,'3PM').eligible,false);
assert.equal(fit.screen({...fitBase,last5Minutes:23},'REB').eligible,false);
assert.equal(fit.screen({...fitBase,threeShare:.6,shotMix:{rim:.1}},'REB').eligible,false);
assert.equal(fit.screen({...fitBase,position:'SG',threeShare:.55,threeAttempts36:8},'3PM').profile,'volume-three-shooter');
assert.equal(fit.screen({...fitBase,position:'SG',threeShare:.55,threeAttempts36:8},'3PM').proxyOnly,true);
console.log('LeakLine player archetype screening fixtures passed');

const matchup=require('./leakline_nba_matchups');
assert.equal(r.zoneRows.length,30);
assert.equal(r.zoneRows.find(x=>x.team==='T2'&&x.position==='PG'&&x.profile==='shot-zone-paint').allowed,8);
assert.equal(r.zoneRows.find(x=>x.team==='T2'&&x.position==='PG'&&x.profile==='shot-zone-perimeter').allowed,3);
assert.equal(wrong.zoneRows.length,15);
const matchAsOf='2026-12-01T00:00:00Z',matchSeason='2026-27';
const matchTeams=['T1','T2',...Array.from({length:28},(_,i)=>'X'+i)];
const matchRows=matchTeams.flatMap(team=>Array.from({length:15},(_,i)=>['PTS','REB','AST','3PM','PRA'].flatMap(market=>[{team,gameId:team+i,date:new Date(Date.UTC(2026,10,i+1)).toISOString(),season:matchSeason,position:'C',market,profile:'all',allowed:team==='T2'?30:15,possessions:100,verified:true},...(market==='PTS'?[{team,gameId:team+i,date:new Date(Date.UTC(2026,10,i+1)).toISOString(),season:matchSeason,position:'C',market,profile:'shot-zone-paint',allowed:team==='T2'?20:10,possessions:100,verified:true}]:[])]))).flat();
const matchOpts={profiles:[{...fitBase,playerId:'P',team:'T1',season:matchSeason}],defenseRows:matchRows,games:[{gameId:'UP',gameStatus:1,gameDateTimeUTC:'2026-12-01T02:00:00Z',homeTeam:{teamTricode:'T1'},awayTeam:{teamTricode:'T2'}}],scheduleCoverage:{leagueReady:true,season:matchSeason,asOf:matchAsOf},season:matchSeason,asOf:matchAsOf};
const mr=matchup.build(matchOpts);
assert.ok(mr.matches.some(x=>x.market==='PTS'&&x.shotZoneDefense.rank===30));
assert.ok(mr.matches.some(x=>x.market==='REB'));
assert.ok(mr.matches.some(x=>x.market==='PRA'&&x.componentLeaks.length>=2));
assert.ok(!mr.matches.some(x=>x.market==='3PM'));
assert.ok(mr.matches.every(x=>x.recommendationReady===false));
assert.ok(!matchup.build({...matchOpts,defenseRows:matchRows.filter(x=>x.profile==='all')}).matches.some(x=>x.market==='PTS'));
assert.equal(matchup.build({...matchOpts,scheduleCoverage:{leagueReady:false}}).matches.length,0);
console.log('LeakLine opponent matchup and shot-zone fixtures passed');

const pregame=require('./leakline_nba_pregame');
const pgNow='2026-12-04T23:10:00Z',pgTip='2026-12-05T00:00:00Z';
const pgGames=[{gameId:'UP1',gameStatus:1,gameDateTimeUTC:pgTip,homeTeam:{teamTricode:'ATL'},awayTeam:{teamTricode:'PHI'}},{gameId:'OLD1',gameStatus:3,gameDateTimeUTC:'2026-12-04T00:00:00Z',homeTeam:{teamTricode:'PHI'},awayTeam:{teamTricode:'BOS'}},{gameId:'OLD2',gameStatus:3,gameDateTimeUTC:'2026-12-02T00:00:00Z',homeTeam:{teamTricode:'PHI'},awayTeam:{teamTricode:'NYK'}}];
const pgReport={reportAt:'2026-12-04T23:00:00Z',retrievedAt:'2026-12-04T23:01:00Z',source:'https://ak-static.cms.nba.com/referee/injury/fixture.pdf',issues:[],notSubmitted:[],rows:[{gameDate:'2026-12-04',matchup:'PHI@ATL',team:'Philadelphia 76ers',name:'Test, Jose',status:'OUT'},{gameDate:'2026-12-04',matchup:'PHI@ATL',team:'Philadelphia 76ers',name:'Unknown, Player',status:'QUESTIONABLE'}]};
const pgRows=[{playerId:'P1',team:'PHI',name:'José Test',verified:true,date:'2026-12-03T00:00:00Z'}];
const pgOpts={games:pgGames,playerRows:pgRows,report:pgReport,asOf:pgNow};
const pgResult=pregame.build(pgOpts),pgPhi=pgResult.teams.find(t=>t.team==='PHI');
assert.equal(pgResult.reportFresh,true);
assert.equal(pgResult.matchedStatuses,1);assert.equal(pgResult.unmatchedStatuses,1);
assert.equal(pgPhi.statuses[0].playerId,'P1');assert.equal(pgPhi.statuses[0].status,'OUT');
assert.equal(pgPhi.backToBack,true);assert.equal(pgPhi.roadBackToBack,true);assert.equal(pgPhi.threeInFour,true);
assert.equal(pgPhi.contextVerified,false);assert.equal(pgPhi.availabilityComplete,false);
assert.equal(pregame.build({...pgOpts,report:{...pgReport,reportAt:'2026-12-04T18:00:00Z'}}).matchedStatuses,0);
assert.equal(pregame.build({...pgOpts,report:{...pgReport,issues:['bad parse']}}).reportFresh,false);
console.log('LeakLine pregame schedule and official injury identity fixtures passed');

const rosterData=require('./leakline_nba_roster');
const rosterSchedule={...pgGames[0],homeTeam:{teamTricode:'ATL',teamId:1},awayTeam:{teamTricode:'PHI',teamId:2}};
const rosterPayload={game:{gameId:'UP1',gameStatus:1,homeTeam:{teamId:1,teamTricode:'ATL',players:Array.from({length:5},(_,i)=>({personId:100+i,name:'H '+i,starter:'1'}))},awayTeam:{teamId:2,teamTricode:'PHI',players:[{personId:200,name:'José Test',starter:'0'},{personId:201,name:'Player Unknown',starter:'0'}]}}};
const rosterSource='https://cdn.nba.com/static/json/liveData/boxscore/boxscore_UP1.json';
const rosterOpts={scheduled:rosterSchedule,source:rosterSource,retrievedAt:'2026-12-04T23:08:00Z'};
const rosterResult=rosterData.normalize(rosterPayload,rosterOpts);
assert.equal(rosterResult[0].fiveStartersListed,true);
assert.equal(rosterResult[0].lineupConfirmed,false);
assert.equal(rosterResult[1].fiveStartersListed,false);
assert.throws(()=>rosterData.normalize(rosterPayload,{...rosterOpts,retrievedAt:pgTip}),/upcoming-game/);
const newPg=pregame.build({...pgOpts,rosters:rosterResult});
assert.equal(newPg.matchedStatuses,2);
assert.equal(newPg.teams.find(x=>x.team==='PHI').statuses[0].playerId,'200');
assert.equal(newPg.teams.find(x=>x.team==='PHI').rosterListed,true);
assert.equal(newPg.teams.find(x=>x.team==='PHI').availabilityComplete,false);
assert.equal(pregame.build({...pgOpts,rosters:rosterResult.map(x=>({...x,retrievedAt:'2026-12-04T22:00:00Z'}))}).matchedStatuses,1);
console.log('LeakLine official game roster and starter-evidence fixtures passed');

const archivedRoster={teamId:'2',date:'2026-12-04',source:'https://basketball-data.billmill.org/nba/stats/rosters_daily/season=2027/data.parquet',players:[{playerId:'300',name:'José Test'},{playerId:'301',name:'Player Unknown'},...Array.from({length:11},(_,i)=>({playerId:String(400+i),name:'Player '+i}))]};
const archivePgOpts={...pgOpts,games:[rosterSchedule,...pgGames.slice(1)],dailyRosters:[archivedRoster]};
const archivePg=pregame.build(archivePgOpts);
assert.equal(archivePg.matchedStatuses,2);
assert.equal(archivePg.dailyRosterTeams,1);
assert.equal(archivePg.teams.find(t=>t.team==='PHI').statuses[0].playerId,'300');
assert.equal(archivePg.teams.find(t=>t.team==='PHI').lineupConfirmed,false);
assert.equal(pregame.build({...archivePgOpts,dailyRosters:[{...archivedRoster,date:'2026-12-01'}]}).matchedStatuses,1);
assert.equal(pregame.build({...archivePgOpts,rosters:rosterResult}).teams.find(t=>t.team==='PHI').statuses[0].playerId,'200');
console.log('LeakLine daily NBA roster fallback fixtures passed');

const workloadData=require('./leakline_nba_workload');
const workRows=[20,20,20,20,20,30,30,30,30,30].map((minutes,i)=>({gameId:'W'+i,playerId:'300',name:'Jose Test',team:'PHI',season:'2026-27',date:new Date(Date.UTC(2026,10,20+i)).toISOString(),minutes,verified:true,source:'fixture box'}));
const workTeam={gameId:'UP1',team:'PHI',tipoff:pgTip,rosterPlayers:[{playerId:'300'}],reportFresh:true,statuses:[],unmatched:[],lineupConfirmed:false};
const workOpts={playerRows:workRows,pregame:{teams:[workTeam]},season:'2026-27',asOf:pgNow};
const work=workloadData.build(workOpts);
assert.equal(work.estimates.length,1);
assert.equal(work.estimates[0].baselineMinutes,28.5);
assert.equal(work.estimates[0].recommendationReady,false);
assert.equal(work.estimates[0].contextVerified,false);
assert.equal(workloadData.build({...workOpts,pregame:{teams:[{...workTeam,statuses:[{playerId:'300',status:'OUT'}]}]}}).blocked[0].reason,'Official status: OUT');
assert.equal(workloadData.build({...workOpts,pregame:{teams:[{...workTeam,rosterPlayers:[]}]}}).estimates.length,0);
assert.equal(workloadData.build({...workOpts,pregame:{teams:[{...workTeam,reportFresh:false}]}}).estimates.length,0);
assert.throws(()=>workloadData.build({...workOpts,playerRows:[...workRows,workRows[0]]}),/Duplicate workload game/);
console.log('LeakLine independent workload baseline fixtures passed');

const effectsData=require('./leakline_nba_effects');
const effectRows=(prefix,minutes,points)=>Array.from({length:5},(_,i)=>({gameId:prefix+i,minutes,PTS:points,source:'fixture box'}));
const effect=effectsData.estimate(effectRows('E',30,15),effectRows('C',36,12),'PTS');
assert.equal(effect.minutesDelta,-6);assert.equal(effect.rateMultiplier,1.5);
assert.equal(effect.exposedGames,5);assert.equal(effect.controlGames,5);assert.equal(effect.verified,false);
assert.equal(effectsData.estimate(effectRows('E',30,15).slice(1),effectRows('C',36,12),'PTS'),null);
assert.equal(effectsData.estimate(effectRows('E',30,15),effectRows('E',36,12),'PTS'),null);
assert.equal(effectsData.estimate(effectRows('E',30,15),effectRows('C',36,0),'PTS'),null);
const effGames=Array.from({length:10},(_,i)=>({gameId:String(226000010+i),gameStatus:3,gameDateTimeUTC:new Date(Date.UTC(2026,10,10+i,23)).toISOString(),homeTeam:{teamId:1,teamTricode:'PHI'},awayTeam:{teamId:2,teamTricode:'ATL'}}));
const effRows=effGames.flatMap((g,i)=>[{gameId:g.gameId,playerId:'300',team:'PHI',season:'2026-27',date:g.gameDateTimeUTC,minutes:i<5?30:36,PTS:i<5?15:12,verified:true,source:'fixture box'},...(i>=5?[{gameId:g.gameId,playerId:'301',team:'PHI',season:'2026-27',date:g.gameDateTimeUTC,minutes:25,PTS:10,verified:true,source:'fixture box'}]:[])]);
const effReports=effGames.slice(0,5).map(g=>({gameId:g.gameId,playerId:'301',teamId:'1',reportAt:new Date(Date.parse(g.gameDateTimeUTC)-3600000).toISOString(),status:'OUT',archivedOfficialReport:true,source:'fixture archive'}));
const effTeam={gameId:'UP1',team:'PHI',rosterPlayers:[{playerId:'300'},{playerId:'301'}],statuses:[{playerId:'301',status:'OUT',source:'fixture report'}],reportFresh:true};
const effOpts={games:effGames,playerRows:effRows,archiveInjuries:effReports,pregame:{teams:[effTeam]},season:'2026-27',asOf:pgNow};
const eff=effectsData.build(effOpts).effects.find(x=>x.market==='PTS'&&x.type==='teammate-out');
assert.equal(eff.rateMultiplier,1.5);
assert.equal(effectsData.build({...effOpts,archiveInjuries:effReports.slice(1)}).effects.length,0);
assert.equal(effectsData.build({...effOpts,archiveInjuries:effReports.map(r=>({...r,reportAt:'2026-12-01T00:00:00Z'}))}).effects.length,0);
console.log('LeakLine historical fatigue and teammate absence effect fixtures passed');

const snapshotData=require('./leakline_nba_snapshot');
const snapshotRows=workRows.map(r=>({...r,PTS:20,REB:10,AST:6,'3PM':1}));
const snapshotProfile={...fitBase,playerId:'300',team:'PHI',season:'2026-27',asOf:pgNow,sampleGames:10,sources:['fixture box'],last5Minutes:30};
const snapshotMatch={gameId:'UP1',team:'PHI',opponent:'ATL',playerId:'300',market:'REB',defense:{leak:.2,rank:28}};
const snapshotOpts={season:'2026-27',asOf:pgNow,playerRows:snapshotRows,profiles:[snapshotProfile],pregame:{teams:[workTeam]},workload:work,matchups:{matches:[snapshotMatch]},historicalEffects:{effects:[]},scheduleCoverage:{leagueReady:true,season:'2026-27',asOf:pgNow,coveredTeamGames:650,expectedTeamGames:650}};
const ss=snapshotData.build(snapshotOpts),sr=ss.research.find(x=>x.market==='REB');
assert.ok(sr);assert.ok(Math.abs(sr.baselineProjection-11.4)<1e-9);
assert.ok(Math.abs(sr.matchupProjection-13.68)<1e-9);
assert.equal(sr.recent.mean,10);assert.equal(sr.recent.median,10);
assert.equal(ss.verified,false);assert.equal(ss.candidates.length,0);
assert.ok(sr.blockers.includes('Starting lineup not confirmed'));
assert.equal(snapshotData.build({...snapshotOpts,scheduleCoverage:{leagueReady:false}}).research.find(x=>x.market==='REB').matchupProjection,null);
assert.equal(snapshotData.build({...snapshotOpts,workload:{estimates:[]}}).research.length,0);
assert.equal(snapshotData.build({...snapshotOpts,matchups:{matches:[]}}).research.find(x=>x.market==='REB').matchupProjection,null);
console.log('LeakLine unified research snapshot fixtures passed');

const researchCards=require('./leakline_nba_research_cards');
const rc=researchCards.compare(sr,{line:12.5,odds:-110});
assert.ok(Math.abs(rc.projection-13.68)<1e-9);
assert.ok(Math.abs(rc.difference-1.18)<1e-9);
assert.equal(rc.recommendationReady,false);
assert.equal(rc.breakEven,110/210);
assert.equal(researchCards.compare({...sr,matchupProjection:null},{line:12.5,odds:120}).projectionType,'Minutes-only baseline');
assert.throws(()=>researchCards.compare(sr,{line:12.3,odds:-110}),/valid research/);
const renderedResearch=researchCards.render({...sr,name:'<img src=x onerror=alert(1)>'},{line:12.5,odds:-110});
assert.match(renderedResearch,/RESEARCH ONLY \/ NOT A PLAY/);
assert.ok(!renderedResearch.includes('<img'));
assert.match(renderedResearch,/No rating, probability estimate or Quick Slip eligibility/);
console.log('LeakLine research-only cards and sportsbook comparison fixtures passed');

const backtestData=require('./leakline_nba_backtest');
const btGames=Array.from({length:6},(_,i)=>({gameId:'0022600'+String(100+i),gameStatus:3,gameDateTimeUTC:new Date(Date.UTC(2026,10,10+i,23)).toISOString(),homeTeam:{teamTricode:'ATL'},awayTeam:{teamTricode:'BOS'}}));
const btRows=btGames.map((g,i)=>({...baseProfile,playerId:'TEST',team:'ATL',gameId:g.gameId,date:g.gameDateTimeUTC,position:'C',minutes:36,REB:12,PTS:i===5?50:20,AST:6,'3PM':1,proxy:{...baseProfile.proxy,rebOpportunitiesEstimate:70}}));
const btOpts={games:btGames,playerRows:btRows,defenseRows:[],season:baseProfile.season,asOf:'2026-12-01T00:00:00Z'};
const bt=backtestData.build(btOpts);
const btPts=bt.predictions.find(x=>x.market==='PTS');
assert.ok(btPts);assert.equal(btPts.baselineProjection,20);assert.equal(btPts.actual,50);
assert.equal(btPts.historyGames,5);assert.equal(bt.pairedCount,0);assert.equal(bt.recommendationReady,false);
const btChanged=backtestData.build({...btOpts,playerRows:btRows.map((r,i)=>i===5?{...r,PTS:1,minutes:10}:r)});
assert.equal(btChanged.predictions.find(x=>x.market==='PTS').baselineProjection,20);
assert.equal(btChanged.predictions.find(x=>x.market==='PTS').actual,1);
assert.equal(backtestData.build({...btOpts,asOf:btGames[5].gameDateTimeUTC}).predictionCount,0);
const pairedMetric=backtestData.summarize([{actual:10,baselineProjection:8,matchupProjection:9},{actual:10,baselineProjection:14,matchupProjection:null}]);
assert.equal(pairedMetric.baselineMAE,3);assert.equal(pairedMetric.pairedBaselineMAE,2);assert.equal(pairedMetric.matchupMAE,1);
console.log('LeakLine chronological backtest and paired error fixtures passed');

const boundsData=require('./leakline_nba_defense_bounds');
const boundBad=build(bad);
assert.equal(boundBad.boundedGames.length,2);
assert.equal(boundBad.boundedGames.find(x=>x.team==='T2').unknown.PTS,11);
assert.equal(boundBad.boundedGames.find(x=>x.team==='T2').unknown.REB,5);
const bTeams='ATL BOS BKN CHA CHI CLE DAL DEN DET GSW HOU IND LAC LAL MEM MIA MIL MIN NOP NYK OKC ORL PHI PHX POR SAC SAS TOR UTA WAS'.split(' ');
const bGames=[],bRows=[];
for(let i=0;i<15;i++)for(let j=0;j<15;j++){
 const home=bTeams[j],away=bTeams[15+(j+i)%15],id='002260'+String(1000+i*15+j),date=new Date(Date.UTC(2026,10,i+1,23)).toISOString();
 bGames.push({gameId:id,gameStatus:3,gameDateTimeUTC:date,homeTeam:{teamTricode:home},awayTeam:{teamTricode:away}});
 for(const team of [home,away])bRows.push({team,gameId:id,date,season:'2026-27',verified:true,source:'fixture box',possessions:100,buckets:pos.map(position=>({position,PTS:team==='ATL'?30:10,REB:5,AST:3,'3PM':1})),unknown:{PTS:2,REB:0,AST:0,'3PM':0}});
}
const bOpts={games:bGames,boundedGames:bRows,season:'2026-27',asOf:'2026-12-01T00:00:00Z'};
const bResult=boundsData.build(bOpts),bAtl=bResult.rows.find(r=>r.team==='ATL'&&r.market==='PTS'&&r.position==='PG');
assert.equal(bResult.rows.length,750);assert.equal(bAtl.lower,30);assert.equal(bAtl.upper,32);
assert.equal(bAtl.rankLower,30);assert.equal(bAtl.rankUpper,30);assert.equal(bAtl.robustLeak,true);
assert.equal(bResult.recommendationReady,false);
assert.equal(boundsData.build({...bOpts,boundedGames:bRows.slice(1)}).rows.length,0);
const ambiguous=boundsData.build({...bOpts,boundedGames:bRows.map(r=>({...r,unknown:{...r.unknown,PTS:40}}))}).rows.find(r=>r.team==='ATL'&&r.market==='PTS'&&r.position==='PG');
assert.equal(ambiguous.rankLower,1);assert.equal(ambiguous.robustLeak,false);
console.log('LeakLine complete-schedule defensive uncertainty fixtures passed');

const weights=backtestData.summarizeBounds([{baselineProjection:10,actual:12,conservativeLeak:.2},{baselineProjection:10,actual:100,conservativeLeak:null}]);
assert.equal(weights.n,1);
assert.ok(weights.maeByLeakWeight.every((x,i)=>Math.abs(x.mae-[2,1.5,1,.5,0][i])<1e-9));
assert.equal(backtestData.summarizeBounds([{baselineProjection:10,actual:12,conservativeLeak:.03}]).n,0);
const btTarget={gameId:'0022699999',gameStatus:3,gameDateTimeUTC:'2026-11-16T23:00:00Z',homeTeam:{teamTricode:'BKN'},awayTeam:{teamTricode:'ATL'}};
const btHistory=bGames.filter(g=>g.homeTeam.teamTricode==='BKN').map(g=>({...baseProfile,playerId:'BTEST',team:'BKN',gameId:g.gameId,date:g.gameDateTimeUTC,position:'PG',minutes:36,PTS:20,proxy:{...baseProfile.proxy}}));
const btBoundOpts={games:[...bGames,btTarget],playerRows:[...btHistory,{...btHistory[0],gameId:btTarget.gameId,date:btTarget.gameDateTimeUTC,PTS:24}],defenseRows:[],boundedGames:bRows,season:'2026-27',asOf:'2026-12-01T00:00:00Z'};
const btBound=backtestData.build(btBoundOpts);
assert.equal(btBound.boundedDiagnostics.PTS.n,1);
assert.ok(btBound.predictions.find(r=>r.gameId===btTarget.gameId&&r.market==='PTS').conservativeLeak>=.04);
assert.equal(backtestData.build({...btBoundOpts,boundedGames:bRows.slice(1)}).boundedDiagnostics.PTS.n,0);
console.log('LeakLine conservative leak walk-forward fixtures passed');
