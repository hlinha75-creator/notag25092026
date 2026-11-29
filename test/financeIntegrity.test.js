const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const Database = require('better-sqlite3');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'notag-finance-'));
process.env.DATABASE_PATH = path.join(directory, 'fixture.sqlite');
const { getDatabase, transaction } = require('../src/database/connection');
const { migrate } = require('../src/database/migrate');
const finance = require('../src/modules/finance/finance.service');
const repo = require('../src/modules/finance/finance.repository');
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
