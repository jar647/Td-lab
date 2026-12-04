(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.LeakLineResearchCards=api;})(globalThis,function(){
'use strict';
const esc=v=>String(v??'Unavailable').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=(v,d=1)=>Number.isFinite(v)?v.toFixed(d):'Unavailable';
const pct=v=>Number.isFinite(v)?(v>=0?'+':'')+(100*v).toFixed(1)+'%':'Unavailable';
function compare(r,{line,odds}){
 if(!r||r.recommendationReady!==false||!Number.isFinite(line)||line<=0||!Number.isInteger(line*2)||!Number.isInteger(odds)||Math.abs(odds)<100)throw Error('Enter a valid research record, line and American odds');
 const adjusted=Number.isFinite(r.matchupProjection),projection=adjusted?r.matchupProjection:r.baselineProjection;
 if(!Number.isFinite(projection)||projection<0)throw Error('Projection unavailable');
 return {projection,projectionType:adjusted?'Unadjusted matchup research':'Minutes-only baseline',line,odds,difference:projection-line,edge:(projection-line)/line,breakEven:odds<0?-odds/(-odds+100):100/(odds+100),recommendationReady:false};
}
function render(r,quote){
 if(!r||r.recommendationReady!==false)return '';
 const c=quote?compare(r,quote):null;
 return '<article class="leakline-card"><header><h3>'+esc(r.name)+' · '+esc(r.team)+' · '+esc(r.position)+'</h3><p>'+esc(r.market)+' · RESEARCH ONLY / NOT A PLAY</p></header>'+
 '<section><h4>Opponent evidence</h4><p>'+esc(r.opponent||'Not established')+(r.defense?' · rank '+esc(r.defense.rank)+'/30 · '+pct(r.defense.leak)+' leak':' · positional weakness unavailable')+'</p><p>'+esc(r.roleReason)+'</p></section>'+
 '<section><h4>Independent projection</h4><p>'+fmt(r.baselineMinutes)+' baseline MIN · '+fmt(r.last5Minutes)+' L5 MIN · '+fmt(r.per36)+' '+esc(r.market)+'/36</p><p>Minutes-only baseline '+fmt(r.baselineProjection)+' · matchup research '+fmt(r.matchupProjection)+'</p>'+(c?'<p>Book '+fmt(c.line)+' · odds '+esc(c.odds)+' · '+esc(c.projectionType)+' '+fmt(c.projection)+' · difference '+fmt(c.difference)+' ('+pct(c.edge)+') · break-even '+fmt(c.breakEven*100)+'%</p>':'')+'</section>'+
 '<section><h4>Recent log (descriptive only)</h4><p>'+esc(r.recent?.values?.join(' · ')||'Unavailable')+'</p><p>Mean '+fmt(r.recent?.mean)+' · Median '+fmt(r.recent?.median)+'</p></section>'+
 '<section><h4>Why this is not a recommendation</h4><ul>'+[...(r.blockers||[]),...(r.risks||[])].map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul></section><footer>Uncalibrated projection. No rating, probability estimate or Quick Slip eligibility.</footer></article>';
}
return {compare,render};
});
