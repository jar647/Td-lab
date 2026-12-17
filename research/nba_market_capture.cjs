'use strict';
// Frozen forecast identity and read-only grading. Outcomes are never hashed
// into the pregame payload and never rewrite a capture.
const assert=require('node:assert/strict'),{createHash}=require('node:crypto');
function forecastPayload(c){return {version:c.version,label:c.label,snapshot:c.snapshot,at:c.at,tipoff:c.tipoff,createdAt:c.createdAt,engineCommit:c.engineCommit,gameId:c.gameId,home:c.home,away:c.away,prospective:c.prospective,status:c.status,rows:c.rows.map(({actual,...forecast})=>forecast)};}
function forecastHash(c){return createHash('sha256').update(JSON.stringify(forecastPayload(c))).digest('hex');}
function verifyCapture(c){
 assert.equal(c.forecastHash,forecastHash(c),'Frozen forecast fingerprint mismatch');
 assert(Number.isFinite(Date.parse(c.at))&&Date.parse(c.at)<Date.parse(c.tipoff),'Snapshot must predate tipoff');
 assert(Number.isFinite(Date.parse(c.createdAt))&&Date.parse(c.createdAt)>=Date.parse(c.at),'Capture time predates source observation');
 if(c.prospective&&c.rows.length)assert(Number.isFinite(Date.parse(c.createdAt))&&Date.parse(c.createdAt)<Date.parse(c.tipoff),'Prospective capture must have been produced before tipoff');
 if(c.prospective)assert(c.rows.every(r=>!Object.hasOwn(r,'actual')),'Prospective data may not contain results');
 const keys=new Set();for(const r of c.rows){assert([c.home,c.away].includes(r.team)&&['points','rebounds','assists'].includes(r.market)&&r.key===String(r.playerId)+'|'+r.market,'Forecast identity mismatch');assert(!keys.has(r.key),'Duplicate forecast identity');keys.add(r.key);assert([r.neutral,r.mechanismShadow,r.minutes].every(Number.isFinite)&&r.minutes>0&&r.neutral>=0&&r.mechanismShadow>=0,'Invalid frozen projection');}
 return true;
}
function resultFor(final,c){if(!final||final.status!=='STATUS_FINAL')return null;const matches=(final.players||[]).filter(p=>String(p.id)===String(c.playerId)&&p.team===c.team);if(matches.length!==1)return null;const p=matches[0];
 if(!p||p.didNotPlay||!p.stats)return null;const raw=String(p.stats.MIN??'').trim();let minutes=null;
 if(/^\d+(?:\.\d+)?$/.test(raw))minutes=Number(raw);else if(/^\d+:\d{2}$/.test(raw)){const [m,s]=raw.split(':').map(Number);if(s<60)minutes=m+s/60;}
 const v=p.stats[{points:'PTS',rebounds:'REB',assists:'AST'}[c.market]],n=Number(v);
 if(!(minutes>0)||v==null||String(v).trim()===''||!Number.isInteger(n)||n<0)return null;return {count:n,minutes,actualStarter:p.starter===true};}
// A minor source-reported delay is not a different fixture. Accept only the
// exact same game and teams, a valid observed date no earlier than scheduled,
// and a delay of at most 60 minutes. Larger changes or earlier starts are held;
// no frozen identity, observation time or forecast is rewritten.
function gradeCapture(c,final){
 verifyCapture(c);if(final){assert.equal(String(final.id),c.gameId,'Final game ID mismatch');assert.deepEqual([final.home,final.away],[c.home,c.away],'Final fixture teams mismatch');}
 const finalAvailable=final?.status==='STATUS_FINAL',finalDate=finalAvailable?(final.date||null):null;
 const finalTime=Date.parse(finalDate||''),scheduled=Date.parse(c.tipoff),delta=finalTime-scheduled;
 const delayMinutes=Number.isFinite(delta)?delta/60000:null;
 const compatible=finalAvailable&&Number.isFinite(delta)&&delta>=0&&delta<=60*60000&&Date.parse(c.at)<finalTime&&(!c.prospective||!c.rows.length||Date.parse(c.createdAt)<finalTime);
 const gradeStatus=!finalAvailable?'PENDING_FINAL':!compatible?'HOLD_CHANGED_FINAL_EVENT_TIME':!c.rows.length?'NO_FORECAST_ROWS':delta>0?'GRADED_MINOR_SOURCE_DELAY':'GRADED';
 const rows=c.rows.map(({actual,...forecast})=>({...forecast,actual:compatible?resultFor(final,forecast):null}));
 return {...forecastPayload(c),forecastHash:c.forecastHash,finalAvailable,finalEventDate:finalDate,finalEventDelayMinutes:delayMinutes,gradeStatus,rows};
}
module.exports={forecastPayload,forecastHash,verifyCapture,resultFor,gradeCapture};
