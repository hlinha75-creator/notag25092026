const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const Database = require('better-sqlite3');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'notag-finance-'));
process.env.DATABASE_PATH = path.join(directory, 'fixture.sqlite');
const { getDatabase, transaction } = require('../src/database/connection');
const { migrate } = require('../src/database/migrate');
const { backupDatabase } = require('../src/database/backup');
const finance = require('../src/modules/finance/finance.service');
const repo = require('../src/modules/finance/finance.repository');
const csv = require('../src/modules/csv/csv.service');
const events = require('../src/modules/events/events.service');
const eventRepo = require('../src/modules/events/events.repository');
const campaigns = require('../src/modules/campaigns/campaigns.service');
const hideout = require('../src/modules/operations/hideoutDefense.service');
const db = getDatabase();
migrate();
test.after(() => {
  db.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test('falha ao gravar o lançamento reverte o saldo de um ajuste isolado', () => {
  const userId = 'rollback-ledger';
  repo.setBalance({ userId, amount: 100 });
  assert.throws(() => finance.applyBalanceTransaction({
    type: 'manual_remove', userId, amount: -20, reason: 'Fixture',
    referenceType: 'admin_panel', referenceId: 'rollback-ledger', createdBy: null
  }));
  assert.equal(repo.getBalance(userId), 100);
  assert.equal(db.prepare('SELECT COUNT(*) FROM balance_transactions WHERE user_id = ?').pluck().get(userId), 0);
});

test('falha ao auditar uma aprovação preserva o status do pedido', t => {
  const userId = 'rollback-approval';
  repo.setBalance({ userId, amount: 100 });
  const { lastInsertRowid: requestId } = finance.requestWithdraw({ userId, amount: 20 });
  db.exec(`CREATE TEMP TRIGGER fixture_fail_approval BEFORE INSERT ON audit_logs
    WHEN NEW.target_id = 'rollback-approval' AND NEW.type = 'withdraw_approved'
    BEGIN SELECT RAISE(ABORT, 'fixture: audit unavailable'); END`);
  t.after(() => db.exec('DROP TRIGGER fixture_fail_approval'));
  assert.throws(() => finance.approveWithdraw({ requestId, actorId: 'staff' }), /audit unavailable/);
  assert.equal(repo.getWithdrawRequest(requestId).status, 'requested');
  assert.equal(repo.getBalance(userId), 100);
});

test('transação continua protegida depois de SQLITE_BUSY ao abrir a escrita', () => {
  const peer = new Database(process.env.DATABASE_PATH);
  const userId = 'rollback-busy';
  repo.setBalance({ userId, amount: 100 });
  const previousTimeout = db.pragma('busy_timeout', { simple: true });
  db.pragma('busy_timeout = 0');
  try {
    peer.exec('BEGIN IMMEDIATE');
    assert.throws(transaction(() => {}), { code: 'SQLITE_BUSY' });
    peer.exec('ROLLBACK');
    const operation = transaction(() => {
      repo.setBalance({ userId, amount: 40 });
      throw new Error('fixture rollback after lock');
    });
    assert.throws(operation, /rollback after lock/);
    assert.equal(repo.getBalance(userId), 100);
  } finally {
    peer.close();
    db.pragma('busy_timeout = ' + previousTimeout);
  }
});

test('repetir a mesma confirmação mantém um lançamento por participante', () => {
  const input = {
    type: 'quick_deposit', userId: 'repeat-deposit', amount: 20, reason: 'Fixture',
    referenceType: 'quick_deposit', referenceId: 'same-draft', createdBy: 'staff'
  };
  finance.applyBalanceTransaction(input);
  assert.throws(() => finance.applyBalanceTransaction(input), { code: 'FINANCE_ALREADY_APPLIED' });
  finance.applyBalanceTransaction({ ...input, userId: 'another-participant' });
  assert.equal(repo.getBalance(input.userId), 20);
  assert.equal(repo.getBalance('another-participant'), 20);
});

test('débito comum bloqueia negativo e ajuste administrativo confirmado preserva a exceção', () => {
  const userId = 'negative-policy';
  repo.setBalance({ userId, amount: 10 });
  const item = {
    type: 'manual_remove', userId, amount: -20, reason: 'Fixture',
    referenceType: 'admin_panel', referenceId: 'negative-policy', createdBy: 'staff'
  };
  assert.throws(() => finance.applyBalanceTransaction(item), { code: 'FINANCE_NEGATIVE_CONFIRMATION_REQUIRED' });
  assert.equal(repo.getBalance(userId), 10);
  const result = finance.applyBalanceTransaction({ ...item, allowNegative: true });
  assert.equal(result.afterBalance, -10);
  assert.equal(repo.getBalance(userId), -10);
});

test('importação CSV de prévia desatualizada reverte todas as linhas', () => {
  repo.setBalance({ userId: 'csv-first', amount: 10 });
  repo.setBalance({ userId: 'csv-stale', amount: 80 });
  const preview = { changes: [
    { userId: 'csv-first', before: 10, after: 30 },
    { userId: 'csv-stale', before: 70, after: 25 }
  ] };
  assert.throws(() => csv.applyBalanceImport({ preview, previewId: 'stale-fixture', actorId: 'staff' }), /saldo mudou/i);
  assert.equal(repo.getBalance('csv-first'), 10);
  assert.equal(repo.getBalance('csv-stale'), 80);
});

test('a chave é exigida pelo SQLite e duas conexões lançam uma única vez', async () => {
  const userId = 'concurrent-credit';
  assert.throws(() => db.prepare(`
    INSERT INTO balance_transactions
      (type, user_id, amount, before_balance, after_balance, reason, created_by)
    VALUES ('fixture', ?, 1, 0, 1, 'Fixture', 'staff')
  `).run(userId), /sem chave de idempotencia/);

  const worker = `
    const finance = require('./src/modules/finance/finance.service');
    try {
      finance.applyBalanceTransaction({
        type: 'quick_deposit', userId: 'concurrent-credit', amount: 20, reason: 'Fixture',
        referenceType: 'quick_deposit', referenceId: 'concurrent-credit', createdBy: 'staff'
      });
      console.log('applied');
    } catch (error) {
      if (error.code !== 'FINANCE_ALREADY_APPLIED') throw error;
      console.log('already-applied');
    }
  `;
  const execute = promisify(execFile);
  const results = await Promise.all([1, 2].map(() => execute(process.execPath, ['-e', worker], {
    cwd: path.resolve(__dirname, '..'), timeout: 15000
  })));
  assert.deepEqual(results.map(result => result.stdout.trim()).sort(), ['already-applied', 'applied']);
  assert.equal(repo.getBalance(userId), 20);
  assert.equal(db.prepare('SELECT COUNT(*) FROM balance_transactions WHERE user_id = ?').pluck().get(userId), 1);
  assert.equal(db.prepare("SELECT COUNT(*) FROM audit_logs WHERE target_id = ? AND type='balance_quick_deposit'").pluck().get(userId), 1);
});

test('status final impede sobrescrita por uma operação com status anterior', () => {
  const userId = 'compare-status';
  repo.setBalance({ userId, amount: 100 });
  const { lastInsertRowid: requestId } = finance.requestWithdraw({ userId, amount: 20 });
  finance.payWithdraw({ requestId, actorId: 'staff' });
  assert.equal(repo.updateWithdrawStatus({
    id: requestId, status: 'approved', expectedStatus: 'requested', actorId: 'another-staff'
  }).changes, 0);
  assert.equal(repo.getWithdrawRequest(requestId).status, 'paid');
  assert.throws(() => finance.payWithdraw({ requestId, actorId: 'another-staff' }), /nao esta pendente/);
  assert.equal(repo.getBalance(userId), 80);
});

test('CSV confirmado pode registrar negativo e uma repetição não altera o saldo', () => {
  const userId = 'csv-negative';
  repo.setBalance({ userId, amount: 10 });
  const input = { preview: { changes: [{ userId, before: 10, after: -5 }] }, previewId: 'negative-csv', actorId: 'staff' };
  assert.equal(csv.applyBalanceImport(input)[0].afterBalance, -5);
  assert.throws(() => csv.applyBalanceImport(input), /saldo mudou/i);
  assert.equal(repo.getBalance(userId), -5);
});

test('falha de auditoria ao devolver evento mantém o pedido de pagamento', async t => {
  const event = eventRepo.createEvent({
    creatorId: 'creator', title: 'Fixture', description: '', location: 'Fixture',
    scheduledTime: '2026-11-26T20:00:00Z', tankSlots: 0, healerSlots: 0, supportSlots: 0, dpsSlots: 1
  });
  eventRepo.updateEvent(event.id, { status: 'pending_payment' });
  eventRepo.upsertReview({
    eventId: event.id, lootTotal: 10, repair: 0, silverBags: 0, taxPercent: 0, netLoot: 10,
    status: 'pending_approval'
  });
  db.exec(`CREATE TEMP TRIGGER fixture_fail_return BEFORE INSERT ON audit_logs
    WHEN NEW.type = 'event_payment_returned_to_review'
    BEGIN SELECT RAISE(ABORT, 'fixture: event audit unavailable'); END`);
  t.after(() => db.exec('DROP TRIGGER fixture_fail_return'));
  const client = { channels: { fetch: async () => null } };
  await assert.rejects(events.returnEventToReview({ client, eventId: event.id, actorId: 'staff' }), /event audit unavailable/);
  assert.equal(eventRepo.getEvent(event.id).status, 'pending_payment');
  assert.equal(eventRepo.getReview(event.id).status, 'pending_approval');
});

test('uma confirmação de doação só debita uma vez e nova confirmação pode doar de novo', async () => {
  const userId = 'campaign-fixture';
  repo.setBalance({ userId, amount: 100 });
  db.prepare("INSERT INTO campaigns (code,title,goal_amount) VALUES ('finance-fixture','Fixture',1000)").run();
  const client = {
    guilds: { fetch: async () => ({ members: { fetch: async () => null } }) },
    channels: { fetch: async () => null }
  };
  const input = { client, userId, amount: 20, actorId: userId, confirmationId: 'confirmation-one' };
  const results = await Promise.allSettled([campaigns.donateFromBalance(input), campaigns.donateFromBalance(input)]);
  assert.equal(results.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(results.find(item => item.status === 'rejected').reason.code, 'FINANCE_ALREADY_APPLIED');
  assert.equal(repo.getBalance(userId), 80);
  await campaigns.donateFromBalance({ ...input, confirmationId: 'confirmation-two' });
  assert.equal(repo.getBalance(userId), 60);
  assert.equal(db.prepare('SELECT COUNT(*) FROM campaign_contributions WHERE user_id = ?').pluck().get(userId), 2);
});

test('reprocessar prêmio após vincular outra conta não credita novamente', async () => {
  const { announcement_key: key } = hideout.ensureState();
  const previousId = 'reward-linked-account';
  const primaryId = 'reward-primary-account';
  db.prepare('INSERT INTO linked_discord_accounts (linked_discord_id, primary_discord_id) VALUES (?, ?)').run(previousId, primaryId);
  db.prepare('INSERT INTO announcement_acknowledgements (announcement_key, user_id) VALUES (?, ?)').run(key, previousId);
  db.prepare(`INSERT INTO hideout_defense_rewards
    (announcement_key, user_id, amount, before_balance, after_balance, notification_sent_at)
    VALUES (?, ?, ?, 0, ?, CURRENT_TIMESTAMP)`).run(key, previousId, hideout.REWARD_AMOUNT, hideout.REWARD_AMOUNT);
  db.prepare('UPDATE hideout_defense_state SET congratulations_sent_at = CURRENT_TIMESTAMP WHERE announcement_key = ?').run(key);
  repo.setBalance({ userId: primaryId, amount: hideout.REWARD_AMOUNT });
  const client = { users: { fetch: async () => ({ send: async () => {} }) } };
  const result = await hideout.processPostEventRewards(client, new Date(hideout.REWARDS_AT.getTime() + 1));
  assert.equal(result.newRewards, 0);
  assert.equal(result.totalRewards, 1);
  assert.equal(repo.getBalance(primaryId), hideout.REWARD_AMOUNT);
});

test('cópia de reversão posterior à migração preserva saldo, ledger, status e auditoria novos', t => {
  const userId = 'post-migration-rollback';
  const before = backupDatabase('fixture_cutover');
  finance.applyBalanceTransaction({
    type: 'quick_deposit', userId, amount: 70, reason: 'Fixture',
    referenceType: 'quick_deposit', referenceId: 'post-migration-deposit', createdBy: 'staff'
  });
  const { lastInsertRowid: requestId } = finance.requestWithdraw({ userId, amount: 20 });
  finance.payWithdraw({ requestId, actorId: 'staff' });
  const after = backupDatabase('fixture_pre_rollback');
  const restored = path.join(directory, 'restored-at-rollback.sqlite');
  fs.copyFileSync(after, restored, fs.constants.COPYFILE_EXCL);

  const obsolete = new Database(before, { readonly: true, fileMustExist: true });
  const recovery = new Database(restored, { readonly: true, fileMustExist: true });
  t.after(() => { obsolete.close(); recovery.close(); });
  assert.equal(obsolete.prepare('SELECT COUNT(*) FROM balance_transactions WHERE user_id = ?').pluck().get(userId), 0);
  assert.equal(recovery.pragma('integrity_check', { simple: true }), 'ok');
  assert.deepEqual(recovery.pragma('foreign_key_check'), []);
  assert.equal(recovery.prepare('SELECT name FROM schema_migrations WHERE version = 93').pluck().get(), 'finance_ledger_idempotency');
  assert.equal(recovery.prepare('SELECT balance FROM balances WHERE discord_id = ?').pluck().get(userId), 50);
  assert.equal(recovery.prepare('SELECT status FROM withdraw_requests WHERE id = ?').pluck().get(requestId), 'paid');
  const postings = recovery.prepare('SELECT amount, idempotency_key FROM balance_transactions WHERE user_id = ? ORDER BY id').all(userId);
  assert.deepEqual(postings.map(row => row.amount), [70, -20]);
  assert.ok(postings.every(row => row.idempotency_key));
  assert.equal(recovery.prepare('SELECT COUNT(*) FROM audit_logs WHERE target_id = ?').pluck().get(userId), 2);
});
