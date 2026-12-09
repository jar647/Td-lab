'use strict';
// Grade only persisted, pregame captures against existing trusted final-score feeds.
const engine=require('./game_odds_engine');
const nba=require('./nba_possession_engine');
const {grade,summarize}=require('./game_simulator_learning');
function gradeCapture(row,{nbaFeed,nflFinals},now=Date.now()){
 if(!row?.id||!row.forecast||!row.input_snapshot||row.draws!==100000)return null;
 const {home,away}=row.input_snapshot;
 if(!home||!away||!(Date.parse(row.captured_at)<Date.parse(row.tipoff)&&Date.parse(row.tipoff)<now))return null;
 let actual;
 if(row.sport==='NBA'){
  const game=nbaFeed?.games?.find(g=>String(g.id)===String(row.game_id)&&g.status==='STATUS_FINAL'&&g.home===home&&g.away===away);
  if(!game)return null;
  const p=engine.gamePoints(game);
  if(!p)return null;
  const box=nba.records({games:[game]},now)[0];
  actual={home:p.homePoints,away:p.awayPoints,pace:box?.poss??null,team_box:box?{home:box.h,away:box.a}:null,source:'existing NBA final box-score feed'};
 }else if(row.sport==='NFL'){
  const f=nflFinals?.games?.[row.game_id];
  if(!f||(f.home_team&&f.home_team!==home)||(f.away_team&&f.away_team!==away))return null;
  const stats=nflFinals.team_statistics?.[row.game_id];
  actual={home:f.home,away:f.away,pace:stats?.pace??null,team_stats:stats?.teams??null,source:'existing NFL schedule finals feed',stats_source:stats?.source??null};
 }else return null;
 const evaluated=grade({captured_at:row.captured_at,starts_at:row.tipoff,forecast:diagnosticForecast(row),grade:null},actual,now).grade;
 if(!evaluated)return null;
 return {forecast_id:row.id,actual_home:actual.home,actual_away:actual.away,result_source:actual.source,metrics:evaluated};
}
// Reconstruct diagnostics only from the frozen trusted model, never from
// subsequent games or from a client-supplied diagnostic value.
function diagnosticForecast(row){
 const f={...row.forecast},m=row.input_snapshot||{};
 if(row.sport==='NBA'){
  if(Number.isFinite(m.possessionModel?.pace))f.pace=m.possessionModel.pace;
 }else if(row.sport==='NFL'&&m.matchupScenario){
  const stats={};
  for(const [team,side] of [[m.home,'home'],[m.away,'away']]){
   const r=m.matchupScenario[side]?.rushYards,p=m.matchupScenario[side]?.passYards;
   if(Number.isFinite(r?.expectedAttempts)&&Number.isFinite(p?.expectedAttempts))stats[team]={rush_attempts:r.expectedAttempts,pass_plays:p.expectedAttempts,plays:r.expectedAttempts+p.expectedAttempts};
  }
  if(Object.keys(stats).length===2){f.team_stats=stats;f.pace=Object.values(stats).reduce((n,t)=>n+t.plays,0);}
 }
 return f;
}
function modelGroup(row){
 const m=row.input_snapshot||{};
 const mode=row.sport==='NBA'?(m.rotationFallback?'team-score-fallback':m.possessionModel?.strengthAnchor?'strength-anchored':m.possessionModel?'possession-unanchored':'unknown'):m.matchupScenario?(m.lineupScenario?'matchup-lineup':'matchup'):m.lineupScenario?'lineup':'baseline';
 const version=m.modelVersion||m.possessionModel?.strengthAnchor?.version||m.possessionModel?.version||'unspecified';
 return [row.sport,row.source,row.model_version,mode,version,row.draws,'interactive-capture-v2'].join('|');
}
// Keep repeated button presses out of the effective sample count by grouping
// first pregame capture per physical game and model version separately from scheduled captures.
function reportCaptures(rows,grades){
 const byId=new Map(grades.map(g=>[g.forecast_id,g.metrics]));
 return summarize(rows.map(r=>({group:modelGroup(r),game_id:r.game_id,captured_at:r.captured_at,starts_at:r.tipoff,forecast:diagnosticForecast(r),grade:byId.get(r.id)||null})));
}
module.exports={gradeCapture,reportCaptures,diagnosticForecast,modelGroup};
