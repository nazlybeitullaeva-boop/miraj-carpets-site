const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
function app() {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  const context = vm.createContext({ document: { addEventListener() {} } });
  vm.runInContext(scripts.at(-1)[1], context);
  vm.runInContext('showToast = () => {}; updateBadges = () => {}; renderCart = () => {};', context);
  return code => vm.runInContext(code, context);
}
test('empty checkout does not invent a cart item', () => {
  const run = app(); run('openCheckoutModal()');
  assert.equal(run('state.cart.length'), 0);
});
test('quantity cannot exceed stock and totals remain correct', () => {
  const run = app();
  run("for(let i=0;i<20;i++) addToCart('iran-tabriz',0,false)");
  assert.equal(run('state.cart[0].qty'), 7);
  assert.equal(run('getCartTotals().goods'), 64900 * 7);
});
test('sold out and invalid variants are rejected', () => {
  const run = app();
  for (const args of ["'oriental-samarkand',1", "'missing',0", "'iran-tabriz',99"])
    assert.equal(run(`addToCart(${args})`), false);
  assert.equal(run('state.cart.length'), 0);
});
test('demo delivery rates and Crimea-only pickup', () => {
  const run = app();
  assert.equal(run("calcDeliveryPrice('Крым','courier',100)"), 700);
  assert.equal(run("calcDeliveryPrice('Крым','courier',80000)"), 700);
  assert.equal(run("calcDeliveryPrice('Россия','courier',100)"), 1500);
  assert.equal(run("calcDeliveryPrice('Москва','courier',80000)"), 1500);
  assert.equal(run("calcDeliveryPrice('Крым','pickup',100)"), 0);
  assert.equal(run("calcDeliveryPrice('Россия','pickup',100)"), null);
});
