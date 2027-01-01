'use strict';
// Full-game completion evidence only. This is deliberately NOT an approval of
// a sportsbook's rules: postponed, abandoned, corrected, or explicitly
// regulation-only contracts must remain outside ordinary full-game scope.
const integer=n=>Number.isSafeInteger(n)&&n>=0;
const complete=s=>s?.type?.name==='STATUS_FINAL'&&s.type.completed===true&&s.clock===0;
const held=status=>({status,period_count:null,overtime_periods:null,regulation_margin:null});
function completion(game,event){
 const c=event?.competitions?.length===1?event.competitions[0]:null;
 if(!c||!complete(event.status)||!complete(c.status))return held('FULL_GAME_CLOCK_UNVERIFIED');
 const n=event.status.period;
 if(!Number.isSafeInteger(n)||n<4||n>24||c.status.period!==n)return held('FULL_GAME_PERIOD_COUNT_UNVERIFIED');
 const sides=c.competitors;
 if(!Array.isArray(sides)||sides.length!==2)return held('FULL_GAME_PERIOD_SCORES_UNVERIFIED');
 const h=sides.filter(t=>t.homeAway==='home'),a=sides.filter(t=>t.homeAway==='away');
 if(h.length!==1||a.length!==1)return held('FULL_GAME_PERIOD_SCORES_UNVERIFIED');
 const read=t=>{
  const scores=t.linescores;
  if(!Array.isArray(scores)||scores.length!==n||scores.some((s,i)=>!integer(s?.value)||(Object.hasOwn(s,'period')&&s.period!==i+1)))return null;
  return scores.map(s=>s.value);
 };
 const home=read(h[0]),away=read(a[0]);
 if(!home||!away)return held('FULL_GAME_PERIOD_SCORES_UNVERIFIED');
 const sum=xs=>xs.reduce((x,y)=>x+y,0);
 if(sum(home)!==game.actual?.home||sum(away)!==game.actual?.away)return held('FULL_GAME_PERIOD_TOTAL_MISMATCH');
 let margin=0,regulation=null;
 for(let i=0;i<n;i++){
  margin+=home[i]-away[i];
  if(i===3)regulation=margin;
  if(i>=3&&i<n-1&&margin!==0)return held('FULL_GAME_OVERTIME_SEQUENCE_INVALID');
 }
 if(margin===0)return held('FULL_GAME_OVERTIME_SEQUENCE_INVALID');
 return {status:'FULL_GAME_SCORE_SEQUENCE_VERIFIED',period_count:n,overtime_periods:n-4,regulation_margin:regulation};
}
// Pure arithmetic for an ordinary completed full-game spread. This is NOT
// settlement authorization: callers must separately prove book/jurisdiction,
// contract scope, house rules, action/void status and final score provenance.
function spreadArithmetic(actual,homeLine){
 if(!integer(actual?.home)||!integer(actual?.away)||actual.home===actual.away||
    !Number.isFinite(homeLine)||Math.abs(homeLine)>60||!Number.isInteger(2*homeLine))throw Error('Invalid completed-game spread input');
 const m=actual.home-actual.away+homeLine;
 return m>0?{home:'WIN',away:'LOSS'}:m<0?{home:'LOSS',away:'WIN'}:{home:'PUSH',away:'PUSH'};
}
module.exports={completion,spreadArithmetic};
