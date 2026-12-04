(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.LeakLineContext=api;})(globalThis,function(){
'use strict';
const finite=Number.isFinite;
function adjust(base,context){
 if(!base||!context||context.verified!==true||!finite(base.minutes)||!finite(base.per36)||!finite(base.allowed)||!Array.isArray(context.changes))return null;
 let minutes=base.minutes,per36=base.per36,allowed=base.allowed;const notes=[];
 for(const change of context.changes){
 if(change.verified!==true||!change.source||!['OUT','RETURNING'].includes(change.status))return null;
 const defensive=change.side==='opponent'&&['rim-protector','point-of-attack'].includes(change.role);
 const offensive=change.side==='teammate'&&(change.usage>=24||['primary-handler','primary-rebounder'].includes(change.role));
 if(!defensive&&!offensive)continue;
 const e=change.effect;
 if(!e||e.verified!==true||!e.source||!finite(e.sampleGames)||e.sampleGames<5)return null;
 if(defensive){if(!finite(e.allowedMultiplier)||e.allowedMultiplier<=0)return null;allowed*=e.allowedMultiplier;}
 if(offensive){if(!finite(e.minutesDelta)||!finite(e.rateMultiplier)||e.rateMultiplier<=0)return null;minutes+=e.minutesDelta;per36*=e.rateMultiplier;}
 notes.push(change.role+' '+change.status+'; evidence: '+e.source);
 }
 if(context.backToBack||context.threeInFour){const f=context.fatigueEffect;if(!f||f.verified!==true||!f.source||!finite(f.minutesDelta)||!finite(f.rateMultiplier)||f.rateMultiplier<=0)return null;minutes+=f.minutesDelta;per36*=f.rateMultiplier;notes.push(context.roadBackToBack?'Road back-to-back':'Schedule fatigue');}
 if(minutes<=0||minutes>48||per36<0||allowed<0)return null;
 return {...base,minutes,per36,allowed,contextVerified:true,lineupNote:notes.join('; ')||'No verified material lineup changes'};
}
return {adjust};
});