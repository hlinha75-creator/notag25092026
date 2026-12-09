const test = require('node:test');
const assert = require('node:assert/strict');

const { syncPingContentIndex } = require('../src/modules/events/events.service');

test('índice só publica no canal de ping configurado', async () => {
  const channel = {
    id: '123',
    send: () => {
      throw new Error('canal fora do destino');
    },
    messages: { fetch: () => null },
    pin: () => null,
    pinned: false
  };

  const result = await syncPingContentIndex({ channels: { fetch: async () => channel } }, channel);
  assert.equal(result, null);
});
