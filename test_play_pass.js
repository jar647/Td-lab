'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const pricing = require('./market_odds.js');

const elements = Object.fromEntries(['price-check', 'projection', 'odds', 'decision'].map(id => [id, {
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
for (const file of ['index.html', 'nba.html']) {
  assert.match(fs.readFileSync(file, 'utf8'), /href="\.\/play-pass\.html"/);
}
console.log('Play or Pass: both entry points, exact cutoff, signed prices, invalid input and stale result clearing passed');
