const test = require('node:test');
const assert = require('node:assert/strict');
const ids = require('../src/config/ids');
process.env.DATABASE_PATH = require('node:path').join(require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'notice-')), 'test.sqlite');
require('../src/database/migrate').migrate();
const db = require('../src/database/connection').getDatabase();
const ping = ids.channels.pingContent;

test('historical notices require a closed quick event and survive transient failure', async () => {
  const notices = require('../src/modules/events/quickNotice');
  const removed = [];
  const client = { user: { id: 'bot' } };
  const content = `⚡ [Evento rápido iniciado](https://discord.com/channels/${ids.guildId}/${ping}/123). Tank: <@1>. DPS: <@2>. As outras vagas continuam abertas.`;
  const msg = { id: '456', content, author: client.user, delete: async () => removed.push('456') };
  const channel = { id: ping, guild: { id: ids.guildId }, messages: { fetch: async opts =>
    typeof opts === 'string' ? msg : new Map([['456', msg], ['7', { ...msg, id: '7', author: { id: 'other' } }],
      ['8', { ...msg, id: '8', content: 'Painel' }]]) } };
  client.channels = { fetch: async () => channel };
  db.prepare("INSERT INTO events (event_code,creator_id,title,scheduled_time,message_channel_id,message_id,status,created_at) VALUES ('Q','1','Q',CURRENT_TIMESTAMP,?,'123','running',CURRENT_TIMESTAMP)").run(ping);
  db.exec("UPDATE events SET status='cancelled'");
  await notices.scan(client);
  assert.deepEqual(removed, []);
  db.exec("UPDATE events SET status='running'");
  db.prepare("INSERT INTO event_creation_requests(request_id,event_id,guild_id) VALUES (?,1,?)").run('voice-quick:' + ids.guildId + ':99', ids.guildId);
  await notices.scan(client);
  assert.deepEqual(removed, []);
  db.exec("UPDATE events SET status='cancelled'");
  await notices.scan(client);
  assert.deepEqual(removed, ['456']);
  notices.track(1, '456');
  msg.delete = async () => { throw new Error('timeout'); };
  await assert.rejects(notices.cleanup(client, 1), /timeout/);
  msg.delete = async () => removed.push('retry');
  await notices.retry(client);
  await notices.retry(client);
  assert.deepEqual(removed, ['456', 'retry']);
});
