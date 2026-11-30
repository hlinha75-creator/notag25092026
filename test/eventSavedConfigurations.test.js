const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'notag-event-config-'));
process.env.NODE_ENV = 'test';
process.env.DATABASE_PATH = path.join(tempRoot, 'event-config.sqlite');

const { getDatabase } = require('../src/database/connection');
const { migrate } = require('../src/database/migrate');
const repo = require('../src/modules/events/events.repository');
const ids = require('../src/config/ids');
const { handleButton } = require('../src/interactions/buttons');

migrate();

test.after(() => {
  getDatabase().close();
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

test('salva e exclui configuração sem apagar o evento original', () => {
  const event = repo.createEvent({
    creatorId: 'caller-config', title: 'Roaming salvo', description: 'T8', location: 'Bridgewatch', scheduledTime: '21:00',
    tankSlots: 1, healerSlots: 1, supportSlots: 1, dpsSlots: 7, contentType: 'roaming'
  });
  repo.updateEvent(event.id, { message_id: 'published-message', message_channel_id: 'published-channel' });
  const saved = repo.saveEventConfiguration({ creatorId: 'caller-config', eventId: event.id, kind: 'common', contentType: 'roaming', name: 'Roaming principal' });
  assert.equal(repo.listSavedEventConfigurations('caller-config', 'common', 'roaming').length, 1);
  assert.equal(repo.getSavedEventConfiguration('caller-config', saved.id).title, 'Roaming salvo');
  assert.equal(repo.deleteSavedEventConfiguration('caller-config', saved.id), true);
  assert.equal(repo.getEvent(event.id).title, 'Roaming salvo');
});

test('botão salva a configuração publicada em um clique', async () => {
  const event = repo.createEvent({
    creatorId: 'caller-modal', title: 'Dragões', description: 'T8', location: 'Fort Sterling', scheduledTime: '21:00',
    tankSlots: 2, healerSlots: 2, supportSlots: 2, dpsSlots: 14, contentType: 'dragons'
  });
  repo.updateEvent(event.id, { message_id: 'published-message', message_channel_id: 'published-channel' });
  let response;
  await handleButton({
    customId: `event_config:save:${event.id}:common:dragons`,
    user: { id: 'caller-modal' },
    member: { id: 'caller-modal', roles: { cache: new Map([[ids.roles.caller, {}]]) } },
    async update(value) { response = value; }
  });
  assert.match(response.content, /salva com sucesso/);
  assert.equal(repo.listSavedEventConfigurations('caller-modal', 'common', 'dragons')[0].title, 'Dragões');
});
