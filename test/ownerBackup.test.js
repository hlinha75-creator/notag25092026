const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const { before, after, test } = require('node:test');
const Database = require('better-sqlite3');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'notag-owner-backup-test-'));
process.env.DATABASE_PATH = path.join(scratch, 'test.sqlite');
process.env.NODE_ENV = 'test';
const env = require('../src/config/env');
const ids = require('../src/config/ids');
const { getDatabase } = require('../src/database/connection');
const { migrate } = require('../src/database/migrate');
const events = require('../src/modules/events/events.service');
const finance = require('../src/modules/finance/finance.service');
const { parseCsv } = require('../src/utils/csv');

let db;
let payableEvent;
let duplicateEvent;
const guild = { id: ids.guildId, ownerId: 'owner' };
const backupDirectory = path.join(scratch, 'backups');
let stock;

before(() => {
  migrate();
  db = getDatabase();
  const user = db.prepare('INSERT INTO users (discord_id, discord_name, albion_name) VALUES (?, ?, ?)');
  user.run('member', '=1+2', 'Membro </script>');
  user.run('alt', 'Conta vinculada', null);
  user.run('zero', 'Sem rateio', 'Membro sem saldo');
  db.prepare('INSERT INTO linked_discord_accounts (linked_discord_id, primary_discord_id) VALUES (?, ?)').run('alt', 'member');
  finance.applyBalanceTransaction({
    type: 'fixture', userId: 'member', amount: 1000, reason: 'Importação de teste',
    referenceId: '1', referenceType: 'fixture', createdBy: 'owner'
  });
  const event = db.prepare("INSERT INTO events (event_code, title, creator_id, status) VALUES (?, ?, 'owner', 'pending_payment')");
  const review = db.prepare("INSERT INTO event_reviews (event_id, loot_total, tax_percent, net_loot, status) VALUES (?, 1000, 30, 700, 'pending_approval')");
  const participant = db.prepare("INSERT INTO event_participants (event_id, discord_id, role, payout_amount) VALUES (?, 'alt', 'dps', 700)");
  function addEvent(code, title) {
    const { lastInsertRowid } = event.run(code, title);
    review.run(lastInsertRowid);
    participant.run(lastInsertRowid);
    return lastInsertRowid;
  }
  payableEvent = addEvent('EVT-000001', 'Evento <teste>');
  duplicateEvent = addEvent('EVT-000002', 'Evento idempotente');
  db.exec('CREATE TABLE snapshot_fixture (payload BLOB); INSERT INTO snapshot_fixture VALUES (randomblob(8388608))');
  fs.writeFileSync(path.join(backupDirectory, 'preservar.bin'), Buffer.alloc(1024));
  stock = fs.readdirSync(backupDirectory).sort();
  process.env.BACKUP_MAX_BYTES = '1024';
  env.nodeEnv = 'production';
});

after(() => {
  db?.close();
  fs.rmSync(scratch, { recursive: true });
});

test('backup do dono é privado, traz tabelas completas e restaura o SQLite enviado em partes', async () => {
  const { handleMessage } = require('../src/commands/ownerBackup');
  const dm = [];
  const message = {
    content: '!backup',
    guild,
    client: { guilds: { fetch: async (id) => { assert.equal(id, guild.id); return guild; } } },
    author: { id: 'owner', send: async (payload) => dm.push(payload) },
    channel: { send: async () => assert.fail('Nenhuma mensagem pública') },
    reply: async () => assert.fail('Nenhuma resposta pública')
  };
  await handleMessage({ ...message, author: { ...message.author, id: 'alt' }, member: { roles: { cache: new Set([ids.roles.adm]) } } });
  await handleMessage({ ...message, guild: { ...guild, id: 'other' } });
  assert.equal(dm.length, 0);
  await handleMessage(message);
  const reports = dm.flatMap((payload) => payload.files ?? []);
  const find = (name) => reports.find((file) => file.name === name).attachment.toString('utf8');
  assert.deepEqual(reports.map((file) => file.name).sort(), ['eventos', 'lancamentos', 'participantes', 'saldos'].flatMap((file) => [file + '.csv', file + '.html']).sort());
  const balances = parseCsv(find('saldos.csv'));
  assert.equal(balances.find((row) => row.discord_id === 'member').balance, '1000');
  assert.equal(balances.find((row) => row.discord_id === 'zero').balance, '0');
  assert.equal(balances.find((row) => row.discord_id === 'alt').primary_discord_id, 'member');
  assert.equal(balances.find((row) => row.discord_id === 'member').discord_name, "'=1+2");
  assert.equal(parseCsv(find('lancamentos.csv'))[0].amount, '1000');
  assert.equal(parseCsv(find('eventos.csv'))[0].tax_amount, '300');
  assert.equal(parseCsv(find('participantes.csv'))[0].payout_amount, '700');
  assert.match(find('eventos.html'), /Evento/);
  assert.doesNotMatch(find('saldos.html'), /Membro <\/script>/);

  dm.length = 0;
  await handleMessage({ ...message, guild: null, content: '!backup completo' });
  const parts = dm.flatMap((payload) => payload.files ?? []).filter((file) => /\.sqlite\.gz\.\d+$/.test(file.name));
  assert.ok(parts.length > 1, 'snapshot comprimido deve caber em partes pequenas');
  assert.ok(parts.every((part) => part.attachment.byteLength <= 7 * 1024 * 1024));
  const packed = Buffer.concat(parts.map((part) => part.attachment));
  const hash = createHash('sha256').update(packed).digest('hex');
  assert.ok(dm.some((payload) => payload.content.includes(hash)));
  const restored = path.join(scratch, 'restored.sqlite');
  fs.writeFileSync(restored, gunzipSync(packed));
  const copy = new Database(restored, { readonly: true, fileMustExist: true });
  try {
    assert.equal(copy.pragma('integrity_check', { simple: true }), 'ok');
    assert.equal(copy.prepare("SELECT balance FROM balances WHERE discord_id='member'").pluck().get(), 1000);
    assert.equal(copy.prepare('SELECT COUNT(*) FROM event_participants').pluck().get(), 2);
  } finally {
    copy.close();
  }
  assert.deepEqual(fs.readdirSync(backupDirectory).sort(), stock);

  dm.length = 0;
  const sendWithFailure = async (payload) => {
    if (payload.files?.some((file) => file.name.endsWith('.sqlite.gz.001'))) {
      throw Object.assign(new Error('Envio de teste interrompido'), { code: 'TEST_DM_FAILURE' });
    }
    dm.push(payload);
  };
  await handleMessage({ ...message, content: '!backup completo', author: { ...message.author, send: sendWithFailure } });
  assert.equal(dm.flatMap((payload) => payload.files ?? []).length, 8);
  assert.match(dm.at(-1).content, /não foi concluído/);
  await handleMessage(message);
  assert.equal(dm.flatMap((payload) => payload.files ?? []).length, 16);
});

function simulatePaymentClient() {
  const fetchedChannels = [];
  const member = { id: 'owner', guild };
  const client = {
    guilds: { fetch: async () => ({ ...guild, members: { fetch: async () => member } }) },
    channels: {
      async fetch(id) {
        fetchedChannels.push(id);
        return { id, isTextBased: () => true, send: async () => ({ id: 'fixture' }) };
      }
    },
    users: { fetch: async () => ({ send: async () => {} }) }
  };
  return { client, member, fetchedChannels };
}

test('painel aprova pagamento com estoque cheio e credita a conta principal sem enviar CSV do evento', async () => {
  assert.throws(() => require('../src/database/backupRetention').requireBackupCapacity(backupDirectory, 1), { code: 'BACKUP_BUDGET_EXCEEDED' });
  const { approveStaffEventPayment } = require('../src/web/staff-events.service');
  const { client, fetchedChannels } = simulatePaymentClient();
  const result = await approveStaffEventPayment(client, { eventId: payableEvent, actorId: 'owner' });
  assert.equal(result.transactions, 1);
  assert.ok(!fetchedChannels.includes(ids.channels.archive));
  assert.equal(db.prepare('SELECT status FROM events WHERE id=?').pluck().get(payableEvent), 'approved');
  assert.equal(db.prepare('SELECT status FROM event_reviews WHERE event_id=?').pluck().get(payableEvent), 'approved');
  const paid = db.prepare("SELECT user_id, amount FROM balance_transactions WHERE reference_type='event' AND reference_id=?").all(String(payableEvent));
  assert.deepEqual(paid, [{ user_id: 'member', amount: 700 }]);
  assert.deepEqual(fs.readdirSync(backupDirectory).sort(), stock);
});

test('Discord aprova sem CSV do evento e a nova aprovação é recusada pelo ledger', async () => {
  const { handleButton } = require('../src/interactions/buttons');
  const { client, member, fetchedChannels } = simulatePaymentClient();
  const replies = [];
  await handleButton({
    customId: `event:approve:${duplicateEvent}`, client, guild, member, user: { id: member.id },
    message: { edit: async () => {} }, deferReply: async () => {}, editReply: async (reply) => replies.push(reply)
  });
  assert.equal(replies.length, 1);
  assert.match(replies[0].content, /Pagamento aprovado/);
  assert.ok(!fetchedChannels.includes(ids.channels.archive));
  const approve = () => events.approveEventPayment({ eventId: duplicateEvent, actorId: 'owner' });
  assert.throws(approve, /pendente/);
  db.prepare("UPDATE events SET status='pending_payment' WHERE id=?").run(duplicateEvent);
  assert.throws(approve, { code: 'FINANCE_ALREADY_APPLIED' });
  const paid = db.prepare("SELECT user_id, amount FROM balance_transactions WHERE reference_type='event' AND reference_id=?").all(String(duplicateEvent));
  assert.deepEqual(paid, [{ user_id: 'member', amount: 700 }]);
  assert.equal(db.prepare("SELECT balance FROM balances WHERE discord_id='alt'").get(), undefined);
});
