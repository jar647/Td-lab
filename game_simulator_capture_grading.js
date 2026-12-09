'use strict';
// Grade only persisted, pregame captures against existing trusted final-score feeds.
const engine=require('./game_odds_engine');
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
  actual={home:p.homePoints,away:p.awayPoints,source:'existing NBA final box-score feed'};
 }else if(row.sport==='NFL'){
  const f=nflFinals?.games?.[row.game_id];
  if(!f||(f.home_team&&f.home_team!==home)||(f.away_team&&f.away_team!==away))return null;
  const stats=nflFinals.team_statistics?.[row.game_id];
  actual={home:f.home,away:f.away,pace:stats?.pace??null,team_stats:stats?.teams??null,source:'existing NFL schedule finals feed',stats_source:stats?.source??null};
 }else return null;
 const evaluated=grade({captured_at:row.captured_at,starts_at:row.tipoff,forecast:row.forecast,grade:null},actual,now).grade;
 if(!evaluated)return null;
 return {forecast_id:row.id,actual_home:actual.home,actual_away:actual.away,result_source:actual.source,metrics:evaluated};
}
// Keep repeated button presses out of the effective sample count by grouping
// first pregame capture per physical game and model version separately from scheduled captures.
function reportCaptures(rows,grades){
 const byId=new Map(grades.map(g=>[g.forecast_id,g.metrics]));
 return summarize(rows.map(r=>({group:[r.sport,r.source,r.model_version,r.draws,'interactive-capture-v1'].join('|'),game_id:r.game_id,captured_at:r.captured_at,starts_at:r.tipoff,forecast:r.forecast,grade:byId.get(r.id)||null})));
}
module.exports={gradeCapture,reportCaptures};
