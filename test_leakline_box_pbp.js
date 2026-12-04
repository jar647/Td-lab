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
