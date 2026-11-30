const test = require('node:test');
const assert = require('node:assert/strict');
const { requestAlbionJson } = require('../src/modules/albion/albionApi.service');

test('clientes Albion que usam o mesmo transporte respeitam a fila comum', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const requests = [];
  const fetchImpl = async url => {
    requests.push(url);
    if (url === 'ranking') await gate;
    return { ok: true, json: async () => url };
  };
  const options = { minIntervalMs: 0 };
  const ranking = requestAlbionJson(fetchImpl, 'ranking', options);
  const killfeed = requestAlbionJson(fetchImpl, 'killfeed', options);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests, ['ranking']);
  release();
  assert.deepEqual(await Promise.all([ranking, killfeed]), ['ranking', 'killfeed']);
});

test('respeita Retry-After no 429 sem aplicar uma segunda espera de backoff', async () => {
  let attempts = 0;
  const waits = [];
  const fetchImpl = async () => {
    attempts += 1;
    if (attempts === 1) {
      return {
        ok: false,
        status: 429,
        headers: { get: (name) => name === 'retry-after' ? '2' : null }
      };
    }
    return { ok: true, json: async () => ({ ok: true }) };
  };

  const result = await requestAlbionJson(fetchImpl, 'https://albion.test/events', {
    retries: 2,
    minIntervalMs: 0,
    waitImpl: async (delay) => { waits.push(delay); }
  });

  assert.deepEqual(result, { ok: true });
  assert.equal(attempts, 2);
  assert.equal(waits.length, 1);
  assert.ok(waits[0] > 0 && waits[0] <= 2000);
});

test('repete erro temporario usando a espera injetada', async () => {
  let attempts = 0;
  const waits = [];
  const result = await requestAlbionJson(async () => {
    attempts += 1;
    if (attempts === 1) return { ok: false, status: 503, headers: { get: () => null } };
    return { ok: true, json: async () => ['evento'] };
  }, 'https://albion.test/events', {
    retries: 2,
    minIntervalMs: 0,
    waitImpl: async (delay) => { waits.push(delay); }
  });

  assert.deepEqual(result, ['evento']);
  assert.equal(attempts, 2);
  assert.ok(waits.some((delay) => delay >= 1000 && delay < 1250));
});
