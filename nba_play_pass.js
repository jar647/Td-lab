(function(root) {
  'use strict';
  const KEY = 'prop-shop-nba-price-checks-v1';
  const percent = value => value.toFixed(2) + '%';
  const points = value => (value >= 0 ? '+' : '−') + Math.abs(value).toFixed(2) + ' pts';
  const noVig = (price, opposite) => opposite ? 100 * price.implied / (price.implied + opposite.implied) : null;

  function summarize(records, decision, pricing) {
    const graded = records.filter(row => row.decision === decision && ['win', 'loss', 'push'].includes(row.outcome) && pricing.quote(row.odds));
    const profit = graded.reduce((sum, row) => sum + (row.outcome === 'win' ? pricing.quote(row.odds).decimal - 1 : row.outcome === 'loss' ? -1 : 0), 0);
    return { count: graded.length, roi: graded.length ? 100 * profit / graded.length : null };
  }

  function stake(probability, price) {
    const payout = price.decimal - 1;
    const fraction = (payout * probability / 100 - (1 - probability / 100)) / payout;
    return Math.min(1, Math.max(0, 100 * fraction / 4));
  }

  function ratePlay({decision, breakEven, models}) {
    if (decision === 'PASS') return {label: 'Below threshold', reason: 'The projections did not clear the selected rule at this price.'};
    if (models.length < 2) return {label: 'Single model', reason: 'Only one projection supports the verdict.'};
    const edges = models.map(model => model.probability - breakEven).sort((a, b) => b - a);
    const supportingEdge = edges[1];
    const label = supportingEdge >= 5 - 1e-12 ? 'Strong' : supportingEdge >= 2 - 1e-12 ? 'Solid' : 'Thin';
    return {label, reason: 'The second-highest projection is ' + points(supportingEdge) + ' vs. your book’s break-even rate.'};
  }


  const norm = x => String(x||'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
  const teamMatch = (x,t) => norm(x)===norm(t)||norm(x)===norm(t).split(' ').slice(-1)[0];
  function grade(row,games){
    const time=Date.parse(row.recordTime);
    if(!Number.isFinite(time))return null;
    const parts=norm(String(row.game||'').replace(/\s*@\s*/g,' at ')).split(/ (?:at|vs|versus) /);
    if(parts.length!==2)return null;
    const candidates=games.filter(g=>{
      const tip=Date.parse(g.date);
      return tip>time&&tip-time<=24*3600000&&(
        teamMatch(parts[0],g.home)&&teamMatch(parts[1],g.away)||teamMatch(parts[1],g.home)&&teamMatch(parts[0],g.away));
    });
    if(candidates.length!==1)return null;
    const g=candidates[0];
    if(g.status!=='STATUS_FINAL'||!Array.isArray(g.players))return null;
    const scores=[g.home,g.away].map(t=>{
      const p=g.players.filter(x=>x.team===t&&!x.didNotPlay);
      const minutes=p.map(x=>{
        const value=String(x.stats?.MIN??'').trim();
        if(!/^\d+(?::[0-5]\d)?$/.test(value))return NaN;
        const [m,seconds=0]=value.split(':').map(Number);return m+seconds/60;
      });
      const totalMinutes=minutes.reduce((sum,value)=>sum+value,0);
      const expected=240+25*Math.max(0,Math.round((totalMinutes-240)/25));
      const points=p.map(x=>String(x.stats?.PTS??'').trim());
      return p.length>=5&&Math.abs(totalMinutes-expected)<=6&&points.every(value=>/^\d+$/.test(value))
        ?points.reduce((sum,value)=>sum+Number(value),0):NaN;
    });
    if(scores.some(x=>!Number.isFinite(x)||x<=0)||scores[0]===scores[1])return null;
    let margin;
    if(row.market==='total'&&Number.isFinite(row.line)&&/^(over|under)$/i.test(row.side))margin=(scores[0]+scores[1]-row.line)*(norm(row.side)==='over'?1:-1);
    else if(['spread','moneyline'].includes(row.market)){
      const i=[g.home,g.away].findIndex(t=>teamMatch(row.side,t));
      if(i<0||row.market==='spread'&&!Number.isFinite(row.line))return null;
      margin=scores[i]-scores[1-i]+(row.market==='spread'?row.line:0);
    }else return null;
    return {outcome:margin>0?'win':margin<0?'loss':'push',gameId:g.id,finalScore:scores,source:'NBA final box score'};
  }
  function feedback(rows){
    const groups=new Map(),seen=new Set();
    for(const r of [...rows].sort((a,b)=>Date.parse(a.recordTime)-Date.parse(b.recordTime))){
      if(!['win','loss'].includes(r.outcome)||!r.gameId)continue;
      const probabilities=(r.models||[]).map(m=>m.probability).filter(p=>Number.isFinite(p)&&p>=0&&p<=100);
      const modelSpread=probabilities.length>=2?Math.max(...probabilities)-Math.min(...probabilities):null;
      const agreement=modelSpread===null?'single model':modelSpread>=10?'10+ pt disagreement':'within 10 pts';
      for(const m of r.models||[]){
        if(!Number.isFinite(m.probability)||m.probability<0||m.probability>100)continue;
        const key=JSON.stringify([r.gameId,r.market,norm(r.side),r.line,m.name]);
        if(seen.has(key))continue;seen.add(key);
        for(const label of [m.name+' · all',m.name+' · '+r.market,m.name+' · '+r.decision,m.name+' · '+ratePlay(r).label,m.name+' · '+agreement]){
          const a=groups.get(label)||{n:0,p:0,w:0,b:0,correct:0,directional:0};
          const p=m.probability/100,y=Number(r.outcome==='win');a.n++;a.p+=p;a.w+=y;a.b+=(p-y)**2;if(p!==.5){a.directional++;a.correct+=Number(Number(p>.5)===y);}groups.set(label,a);
        }
      }
    }
    return [...groups].map(([label,a])=>({label,count:a.n,predicted:100*a.p/a.n,actual:100*a.w/a.n,brier:a.b/a.n,accuracy:a.directional?100*a.correct/a.directional:null}));
  }

  if (typeof module === 'object' && module.exports) module.exports = { noVig, stake, summarize, ratePlay, grade, feedback };
  if (!root.document || new URLSearchParams(root.location.search).get('sport') !== 'NBA') return;

  const document = root.document;
  const byId = id => document.getElementById(id);
  const pricing = root.CookItUpPricing;
  const quote = value => pricing.quote(value.trim().replace(/^−/, '-'));
  const make = (tag, text, parent) => {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    if (parent) parent.append(element);
    return element;
  };
  let records = [];
  try {
    const stored = JSON.parse(root.localStorage.getItem(KEY) || '[]');
    if (Array.isArray(stored)) records = stored.filter(row => row && pricing.quote(row.odds));
  } catch (_) {}
  const market = byId('nba-market');
  const updateMarket = () => {
    byId('nba-line-wrap').hidden = market.value === 'moneyline';
    byId('nba-side').placeholder = market.value === 'total' ? 'Over or Under' : 'Pistons';
  };
  for (const id of ['nba-context', 'nba-options', 'nba-history']) byId(id).hidden = false;
  document.querySelector('h1').textContent = 'NBA Play or Pass';
  byId('consensus').open = true;
  market.addEventListener('change', updateMarket);
  byId('nba-context').addEventListener('input', event => {
    if (event.target.id !== 'nba-match') byId('nba-match').checked = false;
  });
  updateMarket();

  function context(price) {
    const game = byId('nba-game').value.trim();
    const side = byId('nba-side').value.trim();
    const lineText = byId('nba-line').value.trim();
    const line = market.value === 'moneyline' ? null : Number(lineText);
    if (!game || !side || (line !== null && (!lineText || !Number.isFinite(line) || market.value === 'total' && line <= 0))) {
      return { error: 'Enter the NBA matchup, team or side, and the exact line for spreads and totals.' };
    }
    if (market.value === 'total' && !/^(over|under)$/i.test(side)) return { error: 'Enter Over or Under as the game total side.' };
    if (!byId('nba-match').checked) return { error: 'Confirm that the projections match this exact selection.' };
    const oppositeText = byId('nba-opposite').value.trim();
    const opposite = oppositeText ? quote(oppositeText) : null;
    if (oppositeText && !opposite) return { error: 'Enter valid American odds for the opposite side or leave it blank.' };
    const timeText = byId('nba-time').value;
    const observed = timeText ? new Date(timeText) : null;
    const now = new Date();
    if (observed && (!Number.isFinite(+observed) || observed > now)) return { error: 'Enter a projection timestamp at or before the current time.' };
    return {
      game, side, line, market: market.value, recordTime: now.toISOString(),
      observed: observed?.toISOString() || null, stale: observed ? now - observed > 2 * 3600000 : false,
      note: byId('nba-note').value.trim(), odds: price.american, opposite: opposite?.american ?? null,
      fair: noVig(price, opposite), sizing: byId('nba-sizing').checked
    };
  }

  function save() {
    try {
      root.localStorage.setItem(KEY, JSON.stringify(records));
      return true;
    } catch (_) { return false; }
  }

  function renderHistory() {
    const parent = byId('nba-records');
    parent.replaceChildren();
    if (!records.length) { make('p', 'No checks recorded yet.', parent); return; }
    make('p', ['PLAY','PASS'].map(decision => {
      const {count, roi} = summarize(records, decision, pricing);
      return decision + ' · ' + count + ' graded · ROI ' + (roi === null ? '—' : percent(roi));
    }).join(' | '), parent);
    const report=make('details',null,parent);
    make('summary','Model feedback · diagnostic only',report);
    make('p','Unique graded selections per service; pushes excluded. No automatic probability changes.',report);
    for(const a of feedback(records))make('p',a.label+' · n='+a.count+' · predicted '+percent(a.predicted)+' · actual '+percent(a.actual)+' · Brier '+a.brier.toFixed(3)+(a.accuracy===null?'':' · side accuracy '+percent(a.accuracy)),report);
    const filter = byId('nba-history-filter').value;
    const visible = records.filter(row => !filter || row.decision === filter);
    if (!visible.length) make('p', 'No checks with this verdict.', parent);
    for (const row of visible) {
      const entry = make('details', null, parent);
      entry.className = 'nba-entry';
      const selection = [row.side, row.line].filter(value => value !== null).join(' ');
      const averageEdge = points(row.blend - row.breakEven);
      const verdict = row.decision === 'PLAY' ? 'PLAY · ' + ratePlay(row).label : row.decision;
      make('summary', verdict + ' · ' + row.game + ' · ' + selection + ' · ' + averageEdge + ' average edge', entry);
      make('p', new Date(row.recordTime).toLocaleString() + ' · ' + row.market + ' · ' + row.rule + ' · Checked at ' + (row.odds > 0 ? '+' : '') + row.odds, entry);
      make('p', row.models.map(model => model.name + ' ' + percent(model.probability)).join(' · '), entry);
      if (row.note) make('p', row.note, entry);
      const label = make('label', 'Closing American odds for ' + selection, entry);
      const closing = make('input', null, label);
      closing.value = row.closing ?? '';
      closing.placeholder = 'Exact original line only';
      const resultLabel = make('label', 'Result for this line', entry);
      const result = make('select', null, resultLabel);
      for (const [value, text] of [['','Pending'],['win','Win'],['loss','Loss'],['push','Push / void']]) {
        make('option', text, result).value = value;
      }
      result.value = row.outcome ?? '';
      const button = make('button', 'Save closing odds and result', entry);
      button.type = 'button';
      const feedback = make('p', null, entry);
      function showClosing(message = '') {
        const closePrice = pricing.quote(row.closing);
        feedback.textContent = message || (closePrice
          ? 'Same-line price CLV ' + points(100 * (closePrice.implied - pricing.quote(row.odds).implied))
          : 'Closing price pending.');
      }
      showClosing();
      button.addEventListener('click', () => {
        const raw = closing.value.trim();
        const price = raw ? quote(raw) : null;
        if (raw && !price) { showClosing('Enter valid closing American odds.'); return; }
        row.closing = price?.american ?? null;
        row.outcome = result.value;
        if (!save()) { showClosing('Device storage unavailable. Changes could not be saved.'); return; }
        renderHistory();
        [...parent.querySelectorAll('details')][visible.indexOf(row)].open = true;
      });
    }
  }

  function show(output, context, check) {
    const { models, decision, breakEven } = check;
    const probabilities = models.map(model => model.probability);
    const blend = probabilities.reduce((sum, probability) => sum + probability, 0) / probabilities.length;
    const spread = Math.max(...probabilities) - Math.min(...probabilities);
    const section = make('div', null, output);
    section.className = 'details nba-compare';
    make('p', (probabilities.length > 1 ? 'Equal-weight model average ' : 'Single model ') + percent(blend)
      + (probabilities.length > 1 ? ' · Model spread ' + spread.toFixed(2) + ' pts' : ''), section);
    if (spread >= 10) make('p', 'Models differ by 10 points or more. Check lineup news and each projection’s timestamp.', section);
    if (context.fair !== null) make('p', 'No-vig market estimate ' + percent(context.fair) + ' · Average vs. no-vig ' + points(blend - context.fair), section);
    const list = make('ul', null, section);
    for (const model of models) make('li', model.name + ' ' + percent(model.probability) + ' · ' + points(model.probability - breakEven) + ' vs. your price', list);
    if (context.note) make('p', 'Lineup context · ' + context.note, section);
    if (!context.observed) make('p', 'Projection timestamps were not supplied.', section);
    if (context.stale) make('p', 'Oldest projection is over two hours old. Recheck current lineup news.', section);
    if (context.sizing && decision === 'PLAY') {
      if (context.stale || !context.observed || probabilities.length < 2) make('p', 'Stake estimate needs two projections and a timestamp within two hours.', section);
      else make('p', 'Illustrative quarter-Kelly stake ' + percent(stake(blend, pricing.quote(context.odds))) + ' of bankroll · capped at 1%. Models may share data and overstate confidence.', section);
    }
    const rating = ratePlay(check);
    const ratingSection = make('section', null, output);
    ratingSection.className = 'nba-entry details';
    ratingSection.setAttribute('aria-label', 'Play rating');
    make('h2', 'Play rating · ' + rating.label, ratingSection);
    make('p', rating.reason, ratingSection);
    if (decision === 'PLAY' && models.length >= 2) {
      make('p', 'Thin: under +2 pts. Solid: +2 to under +5 pts. Strong: +5 pts or more. These levels measure price cushion.', ratingSection);
    }
    if (decision === 'PLAY' && (!context.observed || context.stale)) {
      make('p', 'Check projection freshness before relying on this rating.', ratingSection);
    }
    records.unshift({ ...context, ...check, blend, spread });
    if (!save()) make('p', 'Device storage unavailable. This check could not be saved.', section);
    renderHistory();
  }
  root.NBAPlayPass = { context, show };
  byId('nba-history-filter').addEventListener('change', renderHistory);
  renderHistory();
  async function autoGrade(){
    try{
      const response=await root.fetch('./data/nba_games.json',{cache:'no-store'});
      if(!response.ok)return;
      const feed=await response.json();
      if(!Array.isArray(feed.games))return;
      let changed=false;
      for(const row of records){
        const result=grade(row,feed.games);
        if(!result||row.outcome&&row.outcome!==result.outcome)continue;
        if(!row.gameId||!row.outcome){Object.assign(row,result);changed=true;}
      }
      if(changed){save();renderHistory();}
    }catch(_){/* retain existing records if feed unavailable */}
  }
  autoGrade();
  root.setInterval(autoGrade,300000);
})(typeof window !== 'undefined' ? window : globalThis);
