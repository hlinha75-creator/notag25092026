const test = require('node:test');
const assert = require('node:assert/strict');
const deposit = require('../src/modules/deposit/deposit.service');
const { createExpiringStore, getExpiringStoreMetrics, sweepExpiredStores } = require('../src/runtime/expiringStore');

test('um depósito abandonado não pode ser confirmado depois de uma hora', t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const draft = deposit.createDraft({ actorId: 'fixture', lootTotal: 100, repair: 0, silverBags: 0, taxPercent: 0 });
  assert.equal(deposit.getDraft(draft.id), draft);
  now += 60 * 60 * 1000 + 1;
  assert.equal(deposit.getDraft(draft.id), undefined);
});

test('a varredura libera entradas abandonadas e respeita a validade de cada fluxo', () => {
  const baseline = getExpiringStoreMetrics();
  let now = 1000;
  const store = createExpiringStore({ ttlMs: 100, now: () => now });
  store.set('default', 'normal');
  store.set('custom', 'prazo próprio', 1250);
  assert.equal(getExpiringStoreMetrics().entries, baseline.entries + 2);
  now = 1101;
  sweepExpiredStores();
  assert.equal(store.get('default'), undefined);
  assert.equal(store.get('custom'), 'prazo próprio');
  now = 1250;
  sweepExpiredStores();
  assert.deepEqual(getExpiringStoreMetrics(), baseline);
});
