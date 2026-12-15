const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'notag-ping-content-index-'));
process.env.DATABASE_PATH = path.join(fixture, 'fixture.sqlite');

const ids = require('../src/config/ids');
const { getDatabase } = require('../src/database/connection');
const { migrate } = require('../src/database/migrate');
const repo = require('../src/modules/events/events.repository');
const { handleEventPublicationDeleted, syncPingContentIndex } = require('../src/modules/events/events.service');

migrate();

test.after(() => {
  getDatabase().close();
  fs.rmSync(fixture, { recursive: true, force: true });
});

test('indice de contents ativos publica, retenta falha parcial e reutiliza a mensagem persistida', async () => {
  const messages = new Map();
  let sequence = 1000;
  let sends = 0;
  let edits = 0;
  let failNextEdit = false;
  const channel = {
    id: ids.channels.pingContent,
    messages: {
      async fetch(messageId) {
        if (!messages.has(messageId)) throw Object.assign(new Error('Mensagem ausente'), { code: 10008 });
        return messages.get(messageId);
      }
    },
    async send(payload) {
      sends++;
      const message = {
        id: String(++sequence),
        pinned: false,
        async edit(next) {
          edits++;
          if (failNextEdit) {
            failNextEdit = false;
            throw new Error('Falha parcial simulada ao editar o indice');
          }
          message.embeds = (next.embeds || []).map((embed) => embed.toJSON?.() || embed);
          return message;
        },
        async pin() { message.pinned = true; }
      };
      await message.edit(payload);
      messages.set(message.id, message);
      return message;
    }
  };
  const client = { channels: { fetch: async () => channel } };
  const event = repo.createEvent({
    creatorId: 'caller',
    title: 'DG 8.2',
    description: 'Porta LYM',
    location: 'Portal LYM',
    scheduledTime: '15/12/2026 14:00 UTC',
    tankSlots: 1,
    healerSlots: 1,
    supportSlots: 1,
    dpsSlots: 2
  });
  repo.updateEvent(event.id, {
    status: 'created',
    message_id: 'event-message',
    message_channel_id: ids.channels.pingContent
  });

  const [first, concurrent] = await Promise.all([
    syncPingContentIndex(client, channel),
    syncPingContentIndex(client, channel)
  ]);
  assert.equal(sends, 1);
  assert.equal(concurrent.id, first.id);
  assert.equal(first.pinned, true);
  assert.match(first.embeds[0].description, /DG 8\.2/);
  assert.match(first.embeds[0].description, /0\/5/);

  const repeated = await syncPingContentIndex(client, channel);
  assert.equal(repeated.id, first.id);
  assert.equal(sends, 1);

  const second = repo.createEvent({
    creatorId: 'caller',
    title: 'Avalon',
    description: '',
    location: 'Portal',
    scheduledTime: '15/12/2026 15:00 UTC',
    tankSlots: 0,
    healerSlots: 0,
    supportSlots: 0,
    dpsSlots: 1
  });
  repo.updateEvent(second.id, {
    status: 'running',
    message_id: 'second-event-message',
    message_channel_id: ids.channels.pingContent
  });

  failNextEdit = true;
  await assert.rejects(syncPingContentIndex(client), /Falha parcial simulada/);
  const recovered = await syncPingContentIndex(client);
  assert.equal(recovered.id, first.id);
  assert.equal(sends, 1);
  assert.match(recovered.embeds[0].description, /AVALON/);
  assert.ok(edits >= 4);

  await handleEventPublicationDeleted({
    id: 'second-event-message',
    channelId: channel.id,
    channel,
    client
  });
  assert.doesNotMatch(recovered.embeds[0].description, /AVALON/);
  assert.equal(repo.getEvent(second.id).status, 'cancelled');
});
