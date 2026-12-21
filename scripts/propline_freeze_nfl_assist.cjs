'use strict';
// Freeze the *deployed* assist function against a trusted frozen model
// and actual contemporaneous two-sided quote. No reconstructed forecasts.
const fs=require('node:fs'),crypto=require('node:crypto'),path=require('node:path');
const root=path.join(__dirname,'..'),file=path.join(root,'propline_game_market_ui.js'),api=require(file);
const digest=s=>crypto.createHash('sha256').update(s).digest('hex');
function freeze({model,entry,now},audit,auditHash,algorithmHash){
 if(!Number.isFinite(now)||!model||entry?.sport!=='NFL'||entry?.market!=='spreads'||!['interactive','scheduled_primary'].includes(entry?.cohort))return null;
 const observed=Date.parse(entry.observed_at),last=Date.parse(entry.last_observed_at),start=Date.parse(entry.tipoff),forecastAt=Date.parse(entry.forecast_at);
 if(![observed,last,start,forecastAt].every(Number.isFinite)||!(forecastAt<=now&&observed<=last&&last<=now&&now<start)||now-observed>=900000)return null;
 const value=api.oddsAssistedNFL(model,{runCount:100000,audit:{passed:true}},
  {raw:{homeSpread:entry.first_line,homeATS:entry.first_price,awayATS:entry.second_price},expiresAt:Math.min(observed+900000,start)},audit,now);
 return value?{...value,as_of:new Date(now).toISOString(),audit_sha256:auditHash,algorithm_sha256:algorithmHash,source:entry.cohort==='interactive'?'VERIFIED_FORECAST_FORWARD_EXACT_QUOTE':'SCHEDULED_FULL_SCALE_FORECAST_FORWARD_EXACT_QUOTE'}:null;
}
if(require.main===module){
 const request=JSON.parse(fs.readFileSync(0,'utf8')),raw=fs.readFileSync(path.join(root,'data/nfl_score_model_audit.json'));
 console.log(JSON.stringify(freeze(request,JSON.parse(raw),digest(raw),digest(fs.readFileSync(file)))));
}
module.exports={freeze};
