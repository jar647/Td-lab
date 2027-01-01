'use strict';
// Local-only bridge. Receipt integrity is checked here; the caller must have
// authenticated the GitHub artifact and the publication verification metadata.
const fs=require('node:fs');
const {verify}=require('./game_nba_slate_receipt');
const {jointGameCounts,JOINT_VERSION}=require('./game_nba_distribution_shadow');
const stamp=x=>typeof x==='string'&&/(?:Z|[+-]\d\d:\d\d)$/.test(x)?Date.parse(x):NaN;
const finite=Number.isFinite,AGE=5*60000,MAX_TICKETS=384;
const sha=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
function evaluateBatch(x){
 const {receipt,publication,tickets}=x||{},now=stamp(x?.asOf),capture=stamp(x?.capturedAt),pub=stamp(publication?.published_at);
 if(!Array.isArray(tickets)||tickets.length>MAX_TICKETS)throw Error('Invalid ticket batch');
 const hold=status=>tickets.map(()=>({status,joint:null}));
 if(!finite(now)||!finite(capture)||capture>now||now-capture>AGE||!verify(receipt)||receipt.records.length>50||
    !finite(stamp(receipt.completed_at))||stamp(receipt.completed_at)>now)return hold('FROZEN_RECEIPT_UNVERIFIED');
 if(publication?.status!=='PREGAME_PUBLICATION_VERIFIED'||publication.promotion!==false||
    publication.receipt_digest!==receipt.digest||publication.decisions!==receipt.records.length||
    !Number.isSafeInteger(publication.artifact_id)||publication.artifact_id<1||
    typeof publication.artifact_digest!=='string'||!/^sha256:[a-f0-9]{64}$/.test(publication.artifact_digest)||
    !sha(publication.sidecar_digest)||!finite(pub)||pub<stamp(receipt.completed_at)||pub+999>capture||
    receipt.records.some(r=>pub+999>=stamp(r.starts_at)))return hold('PUBLICATION_UNVERIFIED');
 return tickets.map(t=>{
  try{
   const start=stamp(t?.starts_at);
   if(t?.fixture_ambiguous===true)return {status:'FIXTURE_UNVERIFIED',joint:null};
   if(typeof t?.provider_event_id!=='string'||!t.provider_event_id||!finite(start)||now>=start||
      typeof t.home!=='string'||typeof t.away!=='string'||t.home===t.away||
      !Array.isArray(t.legs)||t.legs.length<1||t.legs.length>3)return {status:'INVALID_TICKET_FIXTURE',joint:null};
   const matched=receipt.records.filter(r=>r.home_team===t.home&&r.away_team===t.away&&stamp(r.starts_at)===start);
   if(matched.length!==1)return {status:'FIXTURE_UNVERIFIED',joint:null};
   const r=matched[0];
   if(t.legs.length>1&&r.nba_score_distribution.version!==JOINT_VERSION)return {status:'JOINT_DISTRIBUTION_UNAVAILABLE',joint:null};
   const f=stamp(r.captured_at);
   const legs=[];
   for(const q of t.legs){
    const first=stamp(q?.observed),last=stamp(q?.last_observed);
    if(q?.event!==t.provider_event_id||!finite(first)||!finite(last)||first>last||last-first>120000||
       first<f||first<pub+999||last>capture||now-first>AGE)return {status:'QUOTE_CHRONOLOGY_UNVERIFIED',joint:null};
    let side=q.side;
    if(q.market==='h2h'||q.market==='spreads'){
     if(q.participant!==side||![t.home,t.away].includes(side))return {status:'INVALID_TICKET_MARKET',joint:null};
     side=side===t.home?'home':'away';
    }else if(q.market==='totals'){
     if(q.participant!=='game'||!['Over','Under'].includes(side))return {status:'INVALID_TICKET_MARKET',joint:null};
     side=side.toLowerCase();
    }else return {status:'INVALID_TICKET_MARKET',joint:null};
    legs.push({game_id:r.game_id,market:q.market,side,line:q.line});
   }
   return {status:'JOINT_RESEARCH_VERIFIED',joint:jointGameCounts(r,legs)};
  }catch{return {status:'JOINT_EVIDENCE_INVALID',joint:null};}
 });
}
if(require.main===module){try{
 const raw=fs.readFileSync(0,'utf8');
 if(Buffer.byteLength(raw)>16000000)throw Error('Input too large');
 process.stdout.write(JSON.stringify(evaluateBatch(JSON.parse(raw))));
}catch{process.exitCode=1;}}
module.exports={evaluateBatch};
