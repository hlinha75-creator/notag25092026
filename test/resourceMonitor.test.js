const test = require('node:test');
const assert = require('node:assert/strict');
const { discordCacheStats, startResourceMonitor } = require('../src/modules/operations/resourceMonitor');

test('estatisticas somam os objetos mantidos nos caches do Discord', () => {
  const client = {
    guilds: { cache: new Map([['1', { members: { cache: new Map([['a', {}], ['b', {}]]) } }]]) },
    channels: { cache: new Map([
      ['10', { messages: { cache: new Map([['m1', {}]]) } }],
      ['11', {}]
    ]) },
    users: { cache: new Map([['a', {}], ['b', {}], ['c', {}]]) }
  };

  assert.deepEqual(discordCacheStats(client), {
    channels: 2,
    guilds: 1,
    members: 2,
    messages: 1,
    users: 3
  });
});

test('monitor de recursos nao derruba o processo quando memoryUsage retorna ENFILE', () => {
  const warnings = [];
  let memoryCalls = 0;
  const fakeProcess = {
    version: 'v-test',
    pid: 123,
    hrtime: { bigint: () => BigInt((memoryCalls + 1) * 1000000) },
    cpuUsage: () => ({ user: 10, system: 5 }),
    memoryUsage: () => {
      memoryCalls += 1;
      if (memoryCalls > 1) throw Object.assign(new Error('file table overflow'), { code: 'ENFILE' });
      return { rss: 100, heapUsed: 50, external: 10, arrayBuffers: 5 };
    },
    _getActiveHandles: () => [],
    _getActiveRequests: () => []
  };
  const delay = { enable() {}, disable() {}, reset() {}, percentile: () => 0 };
  const monitor = startResourceMonitor({
    processRef: fakeProcess,
    delay,
    logger: () => {},
    warnLogger: (message) => warnings.push(message),
    setIntervalFn: () => ({ unref() {} }),
    clearIntervalFn: () => {}
  });

  assert.doesNotThrow(() => monitor.sample());
  assert.match(warnings[0], /ENFILE/);
  monitor.stop();
});

test('monitor agrega métricas de jobs e prévias junto da memória', () => {
  const logs = [];
  const monitor = startResourceMonitor({
    delay: { enable() {}, disable() {}, reset() {}, percentile: () => 0 },
    logger: message => logs.push(message),
    jobMetrics: () => [{ active: false, runs: 3, failures: 1, skipped: 2, lastDurationMs: 55, lastDelayMs: 8 }],
    expiringStoreMetrics: () => ({ stores: 1, entries: 4 }),
    setIntervalFn: () => ({ unref() {} }),
    clearIntervalFn() {}
  });
  try {
    monitor.sample();
    assert.match(logs.at(-1), /RAM RSS.*execuções 3.*falhas 1.*ciclos ignorados 2.*55 ms.*8 ms.*Rascunhos e prévias 4 em 1 coleções/);
  } finally {
    monitor.stop();
  }
});
