const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, after } = require('node:test');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'notag-event-tax-'));
process.env.DATABASE_PATH = path.join(tempDir, 'test.sqlite');

const { getDatabase } = require('../src/database/connection');
const { migrate } = require('../src/database/migrate');
const ids = require('../src/config/ids');
const { handleMessage, handleDetails } = require('../src/commands/eventTax');
const { MessageFlags } = require('discord.js');

test('!arrecadacao soma taxas aprovadas nos últimos sete dias sem arredondar o total', async () => {
  migrate();
  const db = getDatabase();
  after(() => {
    db.close();
    fs.rmSync(tempDir, { recursive: true });
  });
  const insertEvent = db.prepare('INSERT INTO events (event_code, creator_id, title, status) VALUES (?, ?, ?, ?)');
  const insertReview = db.prepare(`
    INSERT INTO event_reviews
      (event_id, loot_total, silver_bags, repair, tax_percent, net_loot, status, approved_at)
    VALUES (?, 4000004, 1000000, 1000000, 30, 2800003, ?, ?)
  `);
  const now = Date.UTC(2026, 11, 10, 12);
  function addEvent(code, status, approvedAt) {
    const { lastInsertRowid } = insertEvent.run(code, 'host', code, status);
    insertReview.run(lastInsertRowid, status, approvedAt);
    return lastInsertRowid;
  }
  addEvent('start', 'approved', '2026-12-03 12:00:00');
  const detailedEvent = addEvent('recent', 'approved', '2026-12-09 11:00:00');
  addEvent('old', 'approved', '2026-12-03 11:59:59');
  addEvent('future', 'approved', '2026-12-10 12:00:01');
  addEvent('pending', 'pending_approval', null);

  const replies = [];
  const message = {
    author: { bot: false }, guild: { id: ids.guildId }, createdTimestamp: now,
    reply: async (payload) => replies.push(payload)
  };
  for (const content of ['!arrecadação', '!arrecadacao', '!arredação']) {
    assert.equal(await handleMessage({ ...message, content }), true);
  }
  assert.equal(await handleMessage({ ...message, content: '!arrecadacao extra' }), false);
  assert.equal(await handleMessage({ ...message, guild: null, content: '!arrecadacao' }), false);
  assert.equal(await handleMessage({ ...message, author: { bot: true }, content: '!arrecadacao' }), false);
  assert.equal(replies.length, 3);
  for (const reply of replies) {
    assert.match(reply.content, /2\.400\.002/);
  }

  const addUser = db.prepare('INSERT INTO users (discord_id, albion_name) VALUES (?, ?)');
  addUser.run('primary', 'Líder <script>');
  addUser.run('other', 'Jogador B');
  db.prepare('INSERT INTO linked_discord_accounts (linked_discord_id, primary_discord_id) VALUES (?, ?)').run('alt', 'primary');
  const participant = db.prepare("INSERT INTO event_participants (event_id, discord_id, role, payout_amount, is_spectator) VALUES (?, ?, 'dps', ?, ?)");
  participant.run(detailedEvent, 'primary', 1, 0);
  participant.run(detailedEvent, 'alt', 1, 0);
  participant.run(detailedEvent, 'other', 1, 0);
  participant.run(detailedEvent, 'Espectador', 500, 1);

  const button = replies[0].components[0].toJSON().components[0];
  assert.equal(button.label, 'Mais detalhes');
  const deferred = [];
  const details = [];
  const member = { id: 'primary', roles: { cache: new Set([ids.roles.member]) } };
  const interaction = {
    customId: button.custom_id,
    guildId: ids.guildId,
    member,
    message: { author: { id: 'bot' } },
    client: { user: { id: 'bot' } },
    deferReply: async (payload) => { deferred.push(payload); interaction.deferred = true; },
    editReply: async (payload) => details.push(payload),
    reply: async (payload) => details.push(payload)
  };
  await handleDetails(interaction);
  assert.deepEqual(deferred, [{ flags: MessageFlags.Ephemeral }]);
  const html = details[0].files[0].attachment.toString('utf8');
  assert.match(html, /2\.400\.002/);
  assert.match(html, /Líder &lt;script&gt;.*800\.001/);
  assert.match(html, /Jogador B.*400\.000/);
  assert.match(html, /Sem atribuição.*1\.200\.001/);
  assert.match(html, /recent/);
  assert.match(html, /start/);
  assert.doesNotMatch(html, /Espectador|<script>|>future<|>pending<|>old</);

  await handleDetails({ ...interaction, deferred: false, member: { id: 'guest', roles: { cache: new Set() } } });
  assert.equal(details[1].flags, MessageFlags.Ephemeral);
  assert.equal(details[1].files, undefined);

  db.prepare('UPDATE event_reviews SET net_loot = net_loot + 1 WHERE event_id = ?').run(detailedEvent);
  await handleDetails(interaction);
  assert.match(details[2].content, /nova consulta/);
  assert.equal(details[2].files, undefined);
});
