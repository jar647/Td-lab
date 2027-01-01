'use strict';
// Research-only cross-check: final scoreboard endpoint versus player box-score
// reconstruction. The two endpoints share a source; this is not independent
// provider confirmation or sportsbook settlement verification.
const crypto=require('node:crypto');
const {completion}=require('./game_nba_spread_completion');
const stamp=Date.parse,hash=x=>crypto.createHash('sha256').update(x).digest('hex');
const day=x=>new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(x)).replaceAll('-','');
const score=x=>typeof x==='string'&&/^\d{1,3}$/.test(x)&&Number(x)>0?Number(x):null;
const mean=xs=>xs.length?xs.reduce((a,b)=>a+b,0)/xs.length:null;
function match(g,events){
 const matches=events.filter(e=>String(e?.id)===g.game_id);
 if(matches.length!==1)return 'MISSING_OR_AMBIGUOUS_SCOREBOARD_GAME';
 const e=matches[0],c=e.competitions?.length===1?e.competitions[0]:null;
 if(!c||String(c.id)!==g.game_id||stamp(e.date)!==stamp(g.starts_at)||stamp(c.date)!==stamp(g.starts_at)||Number(e.season?.type)!==2)return 'SCOREBOARD_FIXTURE_MISMATCH';
 if(e.status?.type?.name!=='STATUS_FINAL'||e.status.type.completed!==true||c.status?.type?.name!=='STATUS_FINAL'||c.status.type.completed!==true)return 'SCOREBOARD_NOT_FINAL';
 const teams=c.competitors;
 if(!Array.isArray(teams)||teams.length!==2)return 'SCOREBOARD_FIXTURE_MISMATCH';
 const home=teams.filter(t=>t.homeAway==='home'),away=teams.filter(t=>t.homeAway==='away');
 if(home.length!==1||away.length!==1||home[0].team?.displayName!==g.home_team||away[0].team?.displayName!==g.away_team)return 'SCOREBOARD_FIXTURE_MISMATCH';
 const h=score(home[0].score),a=score(away[0].score);
 if(h===null||a===null||h===a)return 'SCOREBOARD_INVALID_SCORE';
 return h===g.actual.home&&a===g.actual.away?'VERIFIED':'BOX_SCORE_DISAGREEMENT';
}
async function scoreboard(date){
 if(!/^\d{8}$/.test(date))throw Error('Invalid scoreboard date');
 const url='https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates='+date+'&limit=100';
 const res=await fetch(url,{signal:AbortSignal.timeout(15000),redirect:'error',headers:{accept:'application/json'}});
 if(!res.ok)throw Error('Scoreboard unavailable');
 const body=await res.text();
 if(body.length>5000000)throw Error('Scoreboard response exceeds limit');
 return {body,retrieved_at:new Date().toISOString()};
}
async function crosscheck(preliminary,{load=scoreboard,clock=Date.now}={}){
 const {digest,...payload}=preliminary;
 if(hash(JSON.stringify(payload))!==digest||payload.schema!=='nba-cohort-grading-v1'||payload.promotion!==false)throw Error('Invalid preliminary cohort');
 const candidate=payload.games.filter(g=>g.status==='GRADED');
 if(candidate.length!==payload.coverage.graded)throw Error('Grading coverage mismatch');
 const dates=[...new Set(candidate.map(g=>day(stamp(g.starts_at))))];
 if(dates.length>1)throw Error('Grading exceeds single-date scoreboard scope');
 const evidence={source:'ESPN scoreboard',status:dates.length?'UNAVAILABLE':'NOT_NEEDED',requests:0,verified:0,held:0,full_game_sequence_verified:0,full_game_sequence_held:0,response_sha256:null,retrieved_at:null,scoreboard_date:dates[0]??null};
 let events=null;
 if(dates.length){
  const before=clock();evidence.requests=1;
  try{
   const r=await load(dates[0]),after=clock(),t=stamp(r.retrieved_at);
   if(!Number.isFinite(t)||t<before||t>after||typeof r.body!=='string'||r.body.length>5000000)throw Error('Invalid scoreboard provenance');
   const data=JSON.parse(r.body);
   if(!Array.isArray(data.events))throw Error('Incomplete scoreboard response');
   events=data.events;
   evidence.status='FETCHED';evidence.response_sha256=hash(r.body);evidence.retrieved_at=r.retrieved_at;
  }catch{/* fail closed, no retry */}
 }
 const games=payload.games.map(g=>{
  if(g.status!=='GRADED')return {...g,scoreboard_status:'NOT_CHECKED'};
  const status=events?match(g,events):'SCOREBOARD_UNAVAILABLE';
  if(status==='VERIFIED'){
   evidence.verified++;
   const full=completion(g,events.find(e=>String(e?.id)===g.game_id));
   if(full.status==='FULL_GAME_SCORE_SEQUENCE_VERIFIED')evidence.full_game_sequence_verified++;
   else evidence.full_game_sequence_held++;
   return {...g,scoreboard_status:status,full_game_score_evidence:full};
  }
  evidence.held++;return {...g,status:'AWAITING_VERIFIED_FINAL',actual:null,errors:null,home_win_brier:null,scoreboard_status:status};
 });
 const valid=games.filter(g=>g.status==='GRADED'),coverage={...payload.coverage,graded:valid.length,scoreboard_held:evidence.held};
 if(evidence.verified!==valid.length||evidence.verified+evidence.held!==candidate.length||evidence.full_game_sequence_verified+evidence.full_game_sequence_held!==valid.length)throw Error('Scoreboard reconciliation failed');
 const report={...payload,schema:'nba-cohort-grading-v2',coverage,games,scoreboard:evidence,
  summary:{margin_mae:mean(valid.map(g=>Math.abs(g.errors.margin))),total_mae:mean(valid.map(g=>Math.abs(g.errors.total))),home_win_brier:mean(valid.map(g=>g.home_win_brier)),
   winner_accuracy:mean(valid.filter(g=>g.forecast.probabilities.home!==g.forecast.probabilities.away).map(g=>Number((g.forecast.probabilities.home>g.forecast.probabilities.away)===(g.actual.home>g.actual.away))))}};
 return {...report,digest:hash(JSON.stringify(report))};
}
module.exports={crosscheck,match};
