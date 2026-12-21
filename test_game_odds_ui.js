/* Dedicated game-odds page: markup, executable controller and 100k flow. */
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const engine=require('./game_odds_engine.js');
const review=require('./game_odds_manual_review.js');
const html=fs.readFileSync('game-odds.html','utf8');
assert.match(html,/<script src="\.\/game_odds_engine\.js\?v=score-correction-v1"><\/script>/,'Engine assets must be versioned with the worker');
assert.doesNotMatch(html,/id="nflModelMode"|NFL score model<\/label>/,'NFL must not show manual model choices');
assert.doesNotMatch(html,/Model advantage:|modelEdge>0\?'good'|m\.ev>0\?'good'/,'Unvalidated market differences must not imply a positive betting edge');
assert.match(html,/Uncalibrated model vs\. market/);
assert.match(html,/Automatic NFL analysis:/,'Automatic model coverage must be disclosed');
assert.ok(html.indexOf('id="run"')<html.indexOf('id="trustPreview"'),'Simulate must appear before detailed research on mobile');
assert.match(html,/<details id="nflEvidence"[^>]*hidden>/,'Long NFL research must be collapsed by default');
assert.match(html,/nfl_matchup_scenario\.js\?v=nfl-multifactor-20261124/,'Matchup engine should be loaded');
assert.match(html,/new Worker\('\.\/game_odds_worker\.js\?v=[^']+'\)/,'Game Odds must use a versioned simulation worker');
assert.match(html,/CookNBALiveContext\.latest\(\{force:true\}\)/,'NBA simulation must request current availability');
assert.match(html,/selected\.model=null;lastSimulation=null;lastSimulationModel=null;.*runId\+\+;if\(worker\)/,'Changed availability must invalidate an active forecast before it is displayed');
const nbaEngineAsset=html.match(/<script src="\.\/(nba_possession_engine\.js\?v=[^"]+)">/)?.[1];
assert(nbaEngineAsset,'NBA possession engine must be versioned');
assert(fs.readFileSync('game_odds_worker.js','utf8').includes("./"+nbaEngineAsset+"'"),'Worker imports must match the page model version');
for(const field of ['game','homeML','awayML','homeSpread','homeATS','awayATS','total','over','under','run','results','sportNFL','sportNBA'])
 assert.ok(html.includes('id="'+field+'"'),'Missing '+field);
assert.ok(html.indexOf('id="game"')<html.indexOf('id="homeML"'),'Game selector must appear before odds');
const scripts=[...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map(x=>x[1]).filter(Boolean);
assert.equal(scripts.length,1,'The controller must exist');
new vm.Script(scripts[0],{filename:'game-odds-controller.js'});
const elements=new Map(),store=new Map();
function el(id){if(!elements.has(id))elements.set(id,{
 value:'',innerHTML:'',textContent:'',hidden:false,disabled:false,onclick:null,onchange:null,
 classList:{toggle(){}},addEventListener(){},scrollIntoView(){}
});return elements.get(id);}
const backtest={records:Array.from({length:135},(_,i)=>({
 season:i<110?2024:2025,week:5+i%10,projected_home:22,projected_away:20,
 actual_home:22+Math.round(8*Math.sin(i)),actual_away:20+Math.round(9*Math.cos(i))
}))};
const feed={season:2026,week:8,generated_at:new Date().toISOString(),model_version:'score-baseline-v1',games:[{
 game_id:'2026_08_A_B',home:'B',away:'A',gameday:'2099-11-01',kickoff_at:'2099-11-01T18:00:00Z',
 projected_home_points:25,projected_away_points:22,
 model_inputs:{home:{games:7,offense:25,defense_allowed:23},away:{games:7,offense:22,defense_allowed:26}}
}]};
feed.games[0].model_inputs.research_context={teams:{B:{coach:'Example Coach',scoring:{season:{games:6,points_per_game:16.33,points_allowed_per_game:26.17},home:{games:2},road:{games:4},last_three:{games:3}},coach_career:{regular_season:{games:6,wins:1,losses:5,ties:0},playoffs:{games:0,wins:0,losses:0,ties:0},coverage_start_season:1999},injuries:{coverage:'REPORTED',report_count:1,reports:[{player:'Unavailable Player',designation:'Out'}]}}},research:{retrieved_at:'2026-10-29',season:2026,through_week:7,sources:[{name:'Results source',url:'https://github.com/nflverse/nfldata'}],model_use:{injuries:'Context only'}},rest_days:{home:7,away:7},
 venue:{name:'Lambeau Field',roof:'outdoors',surface:'grass'},
 travel:{available:true,air_distance_miles:600,estimated_flight_hours:2.2,warning:'Estimate only.'},
 weather:{available:true,source:'National Weather Service hourly forecast',forecast_time:'2026-11-01T13:00:00-06:00',
  temperature_f:45,wind_mph:12,wind_direction:'NW',precipitation_probability:20,condition:'Light Rain'},source_note:'Public feeds.'};
feed.games[0].model_inputs.score_candidate={home:30,away:18,status:'SHADOW_ONLY_NOT_VALIDATED'};
const sandbox={document:{getElementById:el},location:{search:'?sport=NFL'},URLSearchParams,Intl,Date,setTimeout,console,
 CookGameOdds:engine,CookGameOddsManualReview:review,
 localStorage:{getItem:key=>store.get(key)||null,setItem:(key,v)=>store.set(key,v)},
 fetch:async url=>({ok:true,json:async()=>String(url).includes('game_picks_backtest')?backtest:
 String(url).includes('game_picks')?feed:String(url).includes('nba_injuries')?null:{games:[]}})
};
vm.createContext(sandbox);vm.runInContext(scripts[0],sandbox,{timeout:5000});
(async()=>{
 await new Promise(resolve=>setTimeout(resolve,60));
 assert.match(el('game').innerHTML,/A @ B/,'NFL should load from current slate');
 el('game').value='2026_08_A_B';el('game').onchange();
 assert.equal(el('marketCard').hidden,false,'The simulator must open after game selection');
 assert.match(el('nflAutoStatus').innerHTML,/Historical team scoring only/,'Missing matchup evidence must be explicitly flagged above the button');
 assert.match(el('trustPreview').innerHTML,/Historical team scoring only/,'Detailed research must disclose fallback evidence');
 assert.equal(el('quoteCard').hidden,true,'Odds must stay hidden until independent simulation completes');assert.equal(el('total').placeholder,'47.5');
 el('homeML').value='-125';el('awayML').value='+110';
 el('homeSpread').value='-3.5';el('homeATS').value='-110';el('awayATS').value='-110';
 el('total').value='45.5';el('over').value='-115';el('under').value='-105';
 el('run').onclick();
 for(let attempt=0;attempt<30&&el('results').hidden;attempt++)await new Promise(resolve=>setTimeout(resolve,100));
 assert.equal(el('results').hidden,false,'The 100k simulation must render');
 assert.match(el('results').innerHTML,/100,000 (?:historical score bootstrap outcomes|paired score bootstrap outcomes)/);
 assert.equal(el('quoteCard').hidden,false,'Manual odds controls appear only after the simulation');
 assert.doesNotMatch(el('results').innerHTML,/Over 45.5/,'Book lines must not affect the first simulation');
 const independent=el('results').innerHTML;
 el('compare').onclick();
 assert.match(el('compareStatus').textContent,/No resimulation was performed/i);
 assert.match(el('results').innerHTML,/Over 45.5/,'Entered total is priced from the completed draws');
 assert.match(el('priceDecision').innerHTML,/PASS|LEAN|PLAY|HOLD/);assert.match(el('priceDecision').innerHTML,/Book break-even/);assert.match(el('priceDecision').innerHTML,/Model difference/);assert.match(el('priceDecision').innerHTML,/ATS calibration not validated/);
 assert.match(independent,/NO ODDS ENTERED/);
 assert.match(el('results').innerHTML,/RESEARCH ONLY/);
 assert.match(el('results').innerHTML,/No bet is verified/);
 assert.match(el('results').innerHTML,/Spread warning/);
 assert.match(el('results').innerHTML,/ATS cover frequencies are diagnostic only/i);
 assert.match(el('results').innerHTML,/MODEL ESTIMATE/);
 assert.match(el('results').innerHTML,/National Weather Service hourly forecast/);
 assert.match(el('results').innerHTML,/Light Rain/);
 assert.match(el('results').innerHTML,/Actual scoring/);
 assert.match(el('results').innerHTML,/16.3 points\/game/);
 assert.match(el('results').innerHTML,/Head coach NFL record/);
 assert.match(el('results').innerHTML,/Unavailable Player/);
 assert.match(el('results').innerHTML,/Results source/);
 assert.match(el('results').innerHTML,/Context only/);
 assert.match(el('results').innerHTML,/Opponent-adjusted candidate · testing only/);
 assert.match(el('results').innerHTML,/do not drive the percentages above/);
 assert.match(el('results').innerHTML,/historically compressed team differences/);
 console.log('Game Odds UI: game -> independent 100k -> manual prices -> model decision PASS');
})().catch(err=>{console.error(err);process.exitCode=1});


