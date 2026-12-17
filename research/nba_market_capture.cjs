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
function gradeCapture(c,final){verifyCapture(c);if(final){assert.equal(String(final.id),c.gameId,'Final game ID mismatch');assert.deepEqual([final.home,final.away],[c.home,c.away],'Final fixture teams mismatch');assert.equal(Date.parse(final.date),Date.parse(c.tipoff),'Final tipoff mismatch');}
 const rows=c.rows.map(({actual,...forecast})=>({...forecast,actual:resultFor(final,forecast)}));return {...forecastPayload(c),forecastHash:c.forecastHash,finalAvailable:final?.status==='STATUS_FINAL',rows};}
module.exports={forecastPayload,forecastHash,verifyCapture,resultFor,gradeCapture};
