'use strict';
const STATUS={'out':'OUT','day-to-day':'DAY_TO_DAY','questionable':'QUESTIONABLE','doubtful':'DOUBTFUL','probable':'PROBABLE','injured reserve':'OUT','suspended':'OUT','available':'AVAILABLE'};
function normalize(payload,{source,asOf}={}){
 const at=Date.parse(asOf);
 if(!source||!Number.isFinite(at)||!Array.isArray(payload?.injuries))throw Error('Invalid injury feed envelope');
 const rows=[],unresolved=[],observations=[],seen=new Set();
 for(const group of payload.injuries){
 const team=group.displayName||group.team?.displayName;const teamId=String(group.id??group.team?.id??'');
 if(!team||!teamId||!Array.isArray(group.injuries))throw Error('Malformed injury team');
 for(const entry of group.injuries){
 const athlete=entry.athlete,id=String(athlete?.id??''),status=STATUS[String(entry.status||'').trim().toLowerCase()],updated=Date.parse(entry.date);
 if(!id||!athlete?.displayName||!status||!Number.isFinite(updated)||updated>at+60000){const reasons=[!id||!athlete?.displayName?'identity missing':null,!status?'unrecognized status':null,!Number.isFinite(updated)?'provider update timestamp missing or invalid':updated>at+60000?'provider update timestamp in future':null].filter(Boolean);unresolved.push({team,athlete:athlete?.displayName||null,status:entry.status||null,reason:reasons.join('; '),entryKeys:Object.keys(entry).sort(),athleteKeys:Object.keys(athlete||{}).sort()});if(id&&athlete?.displayName&&status)observations.push({providerPlayerId:id,providerTeamId:teamId,team,name:athlete.displayName,status,observedAt:asOf,updatedAt:null,source,official:false,usableForAvailability:false});continue;}
 const key=teamId+':'+id;if(seen.has(key))throw Error('Duplicate injury record '+key);seen.add(key);
 rows.push({providerPlayerId:id,providerTeamId:teamId,team,name:athlete.displayName,status,updatedAt:new Date(updated).toISOString(),retrievedAt:asOf,source,official:false,note:entry.shortComment||null});
 }
 }
 return {asOf,source,rows,unresolved,observations,teamGroups:payload.injuries.length,official:false,completeAvailability:false};
}
module.exports={normalize};
