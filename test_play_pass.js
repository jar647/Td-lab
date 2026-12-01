'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const pricing = require('./market_odds.js');

const elements = Object.fromEntries(['price-check', 'projection', 'consensus', 'consensus-rule', 'other-projection', 'shop-projection', 'odds', 'decision'].map(id => [id, {
  value: '', dataset: {}, listeners: {},
  addEventListener(name, callback) { this.listeners[name] = callback; },
  replaceChildren(...children) { this.children = children; }
}]));
const document = { getElementById: id => elements[id], createElement: () => ({}) };
const page = fs.readFileSync('play-pass.html', 'utf8');
const script = page.match(/<script>([\s\S]*?)<\/script>/)[1];
vm.runInNewContext(script, { document, CookItUpPricing: pricing });

function check(projection, odds) {
  elements.projection.value = projection;
  elements.odds.value = odds;
  elements['price-check'].listeners.submit({ preventDefault() {} });
  return elements.decision;
}
assert.equal(check('68%', '−150').dataset.decision, 'PLAY');
assert.match(elements.decision.children[1].textContent, /60\.00%.*\+8\.00/);
assert.equal(check('66', '-250').dataset.decision, 'PASS');
assert.equal(check('65', '-150').dataset.decision, 'PLAY');
assert.equal(check('64.999', '-150').dataset.decision, 'PASS');
assert.equal(check('55', '+100').dataset.decision, 'PLAY');
for (const [projection, odds] of [['', '-150'], ['101', '-150'], ['68', '-99'], ['68', '1.5']]) {
  assert.equal(check(projection, odds).dataset.decision, 'invalid');
}
elements['price-check'].listeners.input();
assert.equal(elements.decision.dataset.decision, undefined);
elements.consensus.open = true;
elements['consensus-rule'].value = 'strict';
elements['other-projection'].value = '58';
elements['shop-projection'].value = '54';
assert.equal(check('60', '-110').dataset.decision, 'PLAY');
assert.match(elements.decision.children[1].textContent, /3 of 3 above break-even.*2 clear/);
assert.equal(check('56', '-110').dataset.decision, 'PASS');
elements['shop-projection'].value = '';
assert.equal(check('60', '-110').dataset.decision, 'PLAY');
assert.match(elements.decision.children[1].textContent, /2 of 2 above break-even/);
assert.equal(check('', '-110').dataset.decision, 'invalid');
elements['shop-projection'].value = '101';
assert.equal(check('60', '-110').dataset.decision, 'invalid');
elements['consensus-rule'].value = 'balanced';
elements['shop-projection'].value = '';
elements['other-projection'].value = '61';
assert.equal(check('68', '-150').dataset.decision, 'PLAY');
assert.match(elements.decision.children[1].textContent, /Balanced.*2 of 2 above break-even.*1 clear/);
elements['consensus-rule'].value = 'strict';
assert.equal(check('68', '-150').dataset.decision, 'PASS');
elements['consensus-rule'].value = 'balanced';
elements['other-projection'].value = '60';
assert.equal(check('68', '-150').dataset.decision, 'PASS');
elements['other-projection'].value = '62';
assert.equal(check('64', '-150').dataset.decision, 'PASS');
elements['other-projection'].value = '59';
assert.equal(check('64', '-160').dataset.decision, 'PASS');
elements['other-projection'].value = '69';
assert.equal(check('82', '-325').dataset.decision, 'PASS');
elements['other-projection'].value = '45';
assert.equal(check('60', '-130').dataset.decision, 'PASS');
elements['shop-projection'].value = '61';
assert.equal(check('68', '-150').dataset.decision, 'PLAY');
assert.match(elements.decision.children[1].textContent, /2 of 3 above break-even/);
elements.consensus.open = false;
elements.consensus.listeners.toggle();
assert.equal(elements.decision.dataset.decision, undefined);
assert.equal(check('60', '+100').dataset.decision, 'PLAY');
for (const file of ['index.html', 'nba.html']) {
  assert.match(fs.readFileSync(file, 'utf8'), /href="\.\/play-pass\.html(?:\?sport=NBA)?"/);
}
console.log('Play or Pass: both entry points, exact cutoff, signed prices, invalid input and stale result clearing passed');
const nba = require('./nba_play_pass.js');
assert.equal(nba.noVig(pricing.quote(-110), pricing.quote(-110)), 50);
assert.equal(nba.noVig(pricing.quote(-150), null), null);
assert.equal(nba.stake(60, pricing.quote(-150)), 0);
assert.equal(nba.stake(68, pricing.quote(-150)), 1);
assert(Math.abs(nba.stake(51, pricing.quote(100)) - .5) < 1e-10);
assert.deepEqual(nba.summarize([
  { decision: 'PLAY', odds: 120, outcome: 'win' },
  { decision: 'PLAY', odds: -110, outcome: 'loss' },
  { decision: 'PLAY', odds: 100, outcome: 'push' },
  { decision: 'PASS', odds: 100, outcome: 'win' },
  { decision: 'PLAY', odds: 100 }
], 'PLAY', pricing).count, 3);
assert.equal(nba.summarize([{decision:'PASS', odds:100, outcome:'win'}], 'PASS', pricing).roi, 100);
assert.match(fs.readFileSync('nba.html','utf8'), /href="\.\/play-pass\.html\?sport=NBA"/);
assert.match(fs.readFileSync('index.html','utf8'), /href="\.\/play-pass\.html\?sport=NBA"[^>]*>Play or Pass · check your price/);
const checkRating = (decision, breakEven, probabilities) => nba.ratePlay({
  decision, breakEven, models: probabilities.map(probability => ({probability}))
}).label;
assert.equal(checkRating('PLAY', 52.38, [56, 61]), 'Solid');
assert.equal(checkRating('PLAY', 60, [68, 61]), 'Thin');
assert.equal(checkRating('PLAY', 60, [54, 65, 68]), 'Strong');
assert.equal(checkRating('PLAY', 60, [68]), 'Single model');
assert.equal(checkRating('PASS', 60.78, [68, 55]), 'Below threshold');
assert.equal(checkRating('PLAY', 60, [68, 62]), 'Solid');
