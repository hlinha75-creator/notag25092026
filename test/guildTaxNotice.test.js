const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, after } = require('node:test');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'notag-tax-notice-'));
process.env.DATABASE_PATH = path.join(tempDir, 'test.sqlite');
const { getDatabase } = require('../src/database/connection');
const { migrate } = require('../src/database/migrate');
const ids = require('../src/config/ids');
const { TAX_NOTICE_KEY, registerAcknowledgement } = require('../src/modules/operations/announcementAcknowledgement.service');
const { handleButton } = require('../src/interactions/buttons');

after(() => {
  getDatabase().close();
  fs.rmSync(tempDir, { recursive: true });
});

test('publica uma vez e substitui lembretes diários mencionando apenas membros pendentes', async () => {
  const servicePath = require.resolve('../src/modules/operations/guildTaxNotice.service');
  let service = require(servicePath);
  migrate();
  const db = getDatabase();
  const ageState = db.prepare("UPDATE persistent_bot_messages SET updated_at = datetime('now', '-25 hours')");
  const reminders = [];
  const deleted = [];
  const posts = [];
  const thread = {
    send: async (payload) => {
      reminders.push(payload);
      return { id: String(reminders.length), channelId: 'thread' };
    },
    messages: { delete: async (id) => deleted.push(id) }
  };
  function member(id, roleId, bot = false) {
    return { id, user: { bot }, roles: { cache: new Set([roleId]) } };
  }
  const channel = {
    id: ids.channels.announcements,
    isTextBased: () => true,
    messages: { fetch: async () => ({ thread }) },
    send: async (payload) => {
      posts.push(payload);
      return { id: 'notice', channelId: channel.id };
    }
  };
  const guild = {
    id: ids.guildId,
    channels: { fetch: async () => channel },
    members: { fetch: async () => [member('101', ids.roles.member), member('102', ids.roles.member), member('103', ids.roles.guest), member('104', ids.roles.member, true)] }
  };
  channel.guild = guild;
  const client = { channels: guild.channels };
  const message = { guild, member: member('staff', ids.roles.staff), content: '!avisotaxas', reply: async () => {} };
  assert.equal(await service.handleMessage({ ...message, member: member('101', ids.roles.member) }), false);
  assert.equal(await service.handleMessage(message), true);
  await service.handleMessage(message);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].components[0].toJSON().components[0].label, 'Li e estou ciente (0)');
  await service.processReminders(client);
  assert.equal(reminders.length, 0);

  registerAcknowledgement(TAX_NOTICE_KEY, '101');
  ageState.run();
  await service.processReminders(client);
  assert.deepEqual(reminders[0].allowedMentions, { parse: [], users: ['102'] });
  delete require.cache[servicePath];
  service = require(servicePath);
  await service.processReminders(client);
  assert.equal(reminders.length, 1);

  ageState.run();
  await service.processReminders(client);
  assert.deepEqual(deleted, ['1']);
  assert.equal(reminders.length, 2);
  registerAcknowledgement(TAX_NOTICE_KEY, '102');
  ageState.run();
  await service.processReminders(client);
  assert.deepEqual(deleted, ['1', '2']);
  assert.equal(reminders.length, 2);

  await service.handleMessage({ ...message, content: '!pausaravisotaxas' });
  ageState.run();
  await service.processReminders({ channels: { fetch: async () => assert.fail('Aviso pausado') } });
});

test('confirma em privado mesmo quando o Discord recusa a atualização do contador', async (t) => {
  const calls = [];
  t.mock.method(console, 'warn', () => {});
  const interaction = {
    customId: `announcement:ack:${TAX_NOTICE_KEY}`,
    member: { roles: { cache: new Set([ids.roles.member]) } },
    user: { id: 'player' },
    async deferReply(options) {
      assert.equal(options.flags, 64);
      calls.push('defer');
      this.deferred = true;
    },
    async editReply({ content }) { calls.push(content); },
    async update() { assert.fail('A confirmação depende da edição pública'); },
    message: { async edit() {
      calls.push('counter');
      throw Object.assign(new Error('Falha simulada'), { code: 50013 });
    } }
  };
  await handleButton(interaction);
  interaction.deferred = false;
  await handleButton(interaction);
  assert.deepEqual(calls, [
    'defer', 'OK registrado. Obrigado por confirmar!', 'counter',
    'defer', 'Seu OK ja estava registrado.', 'counter'
  ]);
  assert.equal(getDatabase().prepare('SELECT COUNT(*) FROM announcement_acknowledgements WHERE announcement_key = ? AND user_id = ?')
    .pluck().get(TAX_NOTICE_KEY, 'player'), 1);
});
