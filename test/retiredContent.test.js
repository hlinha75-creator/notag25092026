const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'notag-retired-content-test-'));
process.env.NODE_ENV = 'test';
process.env.DATABASE_PATH = path.join(tempRoot, 'notag-test.sqlite');

const { getDatabase } = require('../src/database/connection');
const { migrate } = require('../src/database/migrate');
const campaignsRepo = require('../src/modules/campaigns/campaigns.repository');
const retiredContent = require('../src/modules/setup/retiredContent.service');

migrate();

test('remove campanha 900m e anúncios antigos da season sem permitir republicação', async () => {
  const db = getDatabase();
  db.prepare(`
    UPDATE campaigns
    SET status = 'open', progress_channel_id = 'announcements', progress_message_id = 'campaign-message'
    WHERE code = '900m'
  `).run();
  db.prepare(`
    INSERT INTO persistent_bot_messages (message_key, channel_id, message_id)
    VALUES ('season:33:gold:announcements', 'announcements', 'season-message')
  `).run();

  const deleted = [];
  const messages = new Map([
    ['campaign-message', { id: 'campaign-message', delete: async () => deleted.push('campaign-message') }],
    ['campaign-duplicate', {
      id: 'campaign-duplicate',
      author: { id: 'bot-user' },
      embeds: [{ title: 'Meta @900m' }],
      components: [],
      delete: async () => deleted.push('campaign-duplicate')
    }],
    ['season-message', {
      id: 'season-message', author: { id: 'bot-user' }, embeds: [{ title: '🏆 A NOTAG É OURO! — Temporada 33' }],
      delete: async () => deleted.push('season-message')
    }]
  ]);
  const channels = {
    announcements: {
      messages: {
        fetch: async (query) => typeof query === 'string'
          ? messages.get(query) || null
          : new Map([['campaign-duplicate', messages.get('campaign-duplicate')]])
      }
    },
    [require('../src/config/ids').channels.campaignAnnouncements]: {
      messages: { fetch: async () => new Map() }
    },
    [require('../src/config/ids').channels.notagChat]: {
      messages: { fetch: async () => new Map() }
    }
  };
  const client = { user: { id: 'bot-user' }, channels: { fetch: async (id) => channels[id] } };

  const result = await retiredContent.removeRetiredOneTimeContent(client);
  const campaign = db.prepare("SELECT * FROM campaigns WHERE code = '900m'").get();
  assert.equal(campaign.status, 'closed');
  assert.equal(campaign.progress_channel_id, null);
  assert.equal(campaign.progress_message_id, null);
  db.prepare("UPDATE campaigns SET status = 'open' WHERE code = '900m'").run();
  assert.equal(campaignsRepo.getActiveCampaign(), undefined);
  assert.deepEqual(deleted.sort(), ['campaign-duplicate', 'campaign-message', 'season-message']);
  assert.equal(result.campaign900m.removed, 2);
  assert.equal(result.seasonAnnouncements.length, 1);
  assert.equal(db.prepare("SELECT COUNT(*) count FROM persistent_bot_messages WHERE message_key LIKE 'season:%:gold:%'").get().count, 0);
});

test('remove anúncio da season 33 mesmo sem registro no banco', async () => {
  const ids = require('../src/config/ids');
  const deleted = [];
  const seasonMessage = {
    id: 'orphan-season-message',
    author: { id: 'bot-user' },
    embeds: [{ title: '🏆 A NOTAG É OURO! — Temporada 33' }],
    delete: async () => deleted.push('orphan-season-message')
  };
  const channels = {
    [ids.channels.campaignAnnouncements]: {
      messages: { fetch: async () => new Map([[seasonMessage.id, seasonMessage]]) }
    },
    [ids.channels.notagChat]: {
      messages: { fetch: async () => new Map() }
    }
  };
  const client = { user: { id: 'bot-user' }, channels: { fetch: async (id) => channels[id] } };

  const result = await retiredContent.removeRetiredOneTimeContent(client);

  assert.deepEqual(deleted, ['orphan-season-message']);
  assert.equal(result.seasonAnnouncements.at(-1).removed, 1);
});

test('limpeza é idempotente e preserva outras temporadas e referências ambíguas', async () => {
  const db = getDatabase();
  const channelId = require('../src/config/ids').channels.campaignAnnouncements;
  const add = db.prepare('INSERT INTO persistent_bot_messages (message_key, channel_id, message_id) VALUES (?, ?, ?)');
  add.run('season:33:gold:' + channelId, channelId, 'wrong-title');
  add.run('season:34:gold:' + channelId, channelId, 'new');
  add.run('season:330:gold:' + channelId, channelId, 'prefix');
  add.run('season:33:gold:wrong-channel', channelId, 'mismatched-key');
  const deleted = [];
  const messages = new Map();
  for (const [id, title, owner] of [
    ['old', '🏆 A NOTAG É OURO! — Temporada 33', 'bot-user'],
    ['wrong-title', '🏆 A NOTAG É OURO! — Temporada 34', 'bot-user'],
    ['new', '🏆 A NOTAG É OURO! — Temporada 33', 'bot-user'],
    ['prefix', '🏆 A NOTAG É OURO! — Temporada 330', 'bot-user'],
    ['orphan-prefix', '🏆 A NOTAG É OURO! — Temporada 330', 'bot-user'],
    ['mismatched-key', '🏆 A NOTAG É OURO! — Temporada 33', 'bot-user'],
    ['mixed', '🏆 A NOTAG É OURO! — Temporada 33 e 34', 'bot-user'],
    ['no-author', '🏆 A NOTAG É OURO! — Temporada 33', null],
    ['member', '🏆 A NOTAG É OURO! — Temporada 33', 'member']
  ]) {
    messages.set(id, { id, author: owner && { id: owner }, embeds: [{ title }], delete: async () => {
      assert.ok(messages.delete(id));
      deleted.push(id);
    } });
  }
  const client = { user: { id: 'bot-user' }, channels: { fetch: async (id) => ({
    send: async () => assert.fail('arquivamento publicou uma mensagem'),
    messages: { fetch: async (query) => id !== channelId ? new Map() :
      typeof query === 'string' ? messages.get(query) : new Map(messages) }
  }) } };
  await retiredContent.removeRetiredOneTimeContent(client);
  await retiredContent.removeRetiredOneTimeContent(client);
  assert.deepEqual(deleted, ['old']);
  assert.equal(messages.size, 8);
  assert.equal(db.prepare("SELECT COUNT(*) FROM persistent_bot_messages WHERE message_key GLOB 'season:*'").pluck().get(), 4);
  db.prepare("DELETE FROM persistent_bot_messages WHERE message_key GLOB 'season:*'").run();
});
