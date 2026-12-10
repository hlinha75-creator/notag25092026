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
const { handleMessage } = require('../src/commands/eventTax');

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
  }
  addEvent('start', 'approved', '2026-12-03 12:00:00');
  addEvent('recent', 'approved', '2026-12-09 11:00:00');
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
});
