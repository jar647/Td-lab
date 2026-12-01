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

  if (typeof module === 'object' && module.exports) module.exports = { noVig, stake, summarize, ratePlay };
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
})(typeof window !== 'undefined' ? window : globalThis);
