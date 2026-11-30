const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'notag-balance-report-test-'));
process.env.NODE_ENV = 'test';
process.env.DATABASE_PATH = path.join(tempRoot, 'notag-test.sqlite');

const ids = require('../src/config/ids');
const { getDatabase } = require('../src/database/connection');
const { migrate } = require('../src/database/migrate');
const balanceIssueReport = require('../src/modules/finance/balanceIssueReport.service');

migrate();

function createClient() {
  const messages = new Map();
  const sent = [];
  let sequence = 0;
  const channels = new Map();

  function channel(id) {
    if (channels.has(id)) return channels.get(id);
    const value = {
      id,
      isTextBased: () => true,
      messages: { fetch: async (messageId) => messages.get(messageId) || null },
      send: async (payload) => {
        const message = {
          id: `message-${++sequence}`,
          payload,
          edit: async (nextPayload) => {
            message.payload = nextPayload;
            return message;
          }
        };
        messages.set(message.id, message);
        sent.push({ channelId: id, payload });
        return message;
      }
    };
    channels.set(id, value);
    return value;
  }

  return {
    client: { channels: { fetch: async (id) => channel(id) } },
    messages,
    sent
  };
}

test('painel pergunta se o membro perdeu ou ganhou saldo e não duplica', async () => {
  const harness = createClient();
  const payload = balanceIssueReport.questionPayload();
  assert.deepEqual(
    payload.components[0].components.map((button) => button.data.custom_id),
    ['balance_issue:lost', 'balance_issue:gained']
  );

  const first = await balanceIssueReport.upsertQuestionPanel(harness.client);
  const second = await balanceIssueReport.upsertQuestionPanel(harness.client);
  assert.equal(first.channelId, ids.channels.announcements);
  assert.equal(second.messageId, first.messageId);
  assert.equal(harness.sent.length, 1);
});

test('relato registra o saldo observado e avisa o financeiro', async () => {
  const db = getDatabase();
  db.prepare('INSERT OR REPLACE INTO balances (discord_id, balance) VALUES (?, ?)').run('member-report', 1250000);
  const harness = createClient();

  const report = await balanceIssueReport.createReport({
    client: harness.client,
    userId: 'member-report',
    issueType: 'lost',
    details: 'Meu saldo diminuiu depois de um saque recusado.',
    expectedBalance: 2000000
  });

  assert.equal(report.reported_balance, 1250000);
  assert.equal(report.expected_balance, 2000000);
  assert.equal(report.status, 'open');
  assert.equal(harness.sent.length, 1);
  assert.equal(harness.sent[0].channelId, ids.channels.finance);
  assert.match(harness.sent[0].payload.embeds[0].data.title, /Relato de saldo #\d+/);
});
