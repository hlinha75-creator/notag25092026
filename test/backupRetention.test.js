const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const Database = require('better-sqlite3');

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'notag-backup-retention-'));
process.env.NODE_ENV = 'production';
process.env.DATABASE_PATH = path.join(tempRoot, 'notag.sqlite');

const { planBackupRetention } = require('../src/database/backupRetention');
const { backupDatabase, hashBackup, materializeBackup, verifySnapshot, withBackupLock, testLatestBackupRestore } = require('../src/database/backup');

test.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));

test('planejamento protege três recentes, marcos e manual, sem remover arquivos nem misturar datas de cópia', () => {
  const folder = path.join(tempRoot, 'plan');
  const backupDir = path.join(folder, 'backups');
  const manualDir = path.join(folder, 'manual-download');
  fs.mkdirSync(backupDir, { recursive: true });
  fs.mkdirSync(manualDir);
  const dates = ['01', '02', '03', '04', '05', '06', '07'];
  const snapshots = dates.map((day, index) => {
    const reason = ['before_migration', 'before_deploy', 'before_restore', 'startup'][Math.min(index, 3)];
    return `notag-2026-11-${day}T01-02-03-001Z-${reason}.sqlite${index % 2 ? '.gz' : ''}`;
  });
  for (const name of snapshots) fs.writeFileSync(path.join(backupDir, name), 'abcd');
  fs.utimesSync(path.join(backupDir, snapshots[3]), new Date('2027-01-01'), new Date('2027-01-01'));
  fs.writeFileSync(path.join(backupDir, 'desconhecido.sqlite'), 'desconhecido');
  fs.writeFileSync(path.join(manualDir, 'manual.sqlite'), 'manual');

  const before = fs.readdirSync(backupDir);
  const plan = planBackupRetention(backupDir, 52);
  assert.equal(plan.bytes, 46);
  assert.equal(plan.nearLimit, true);
  assert.deepEqual(plan.archivePending.map(file => file.name), [snapshots[3]]);
  for (const pinned of [...snapshots.slice(0, 3), ...snapshots.slice(4), 'desconhecido.sqlite', 'manual.sqlite']) {
    assert.ok(plan.protected.some(file => file.name === pinned));
  }
  assert.deepEqual(fs.readdirSync(backupDir), before);
});

test('backup em produção inclui o WAL confirmado, é recuperável e respeita orçamento mesmo sob concorrência', () => {
  const writer = new Database(process.env.DATABASE_PATH);
  const backupDir = path.join(tempRoot, 'backups');
  try {
    writer.pragma('journal_mode = WAL');
    writer.pragma('wal_autocheckpoint = 0');
    writer.exec(`
      PRAGMA user_version = 93;
      CREATE TABLE users (id INTEGER PRIMARY KEY);
      CREATE TABLE balances (id INTEGER PRIMARY KEY, balance INTEGER);
      CREATE TABLE balance_transactions (id INTEGER PRIMARY KEY, amount INTEGER);
      CREATE TABLE events (id INTEGER PRIMARY KEY);
      CREATE TABLE event_participants (id INTEGER PRIMARY KEY);
      INSERT INTO balances VALUES (1, -15);
      INSERT INTO balance_transactions VALUES (1, -15), (2, 11);
    `);
    assert.ok(fs.statSync(process.env.DATABASE_PATH + '-wal').size > 0);
    const snapshot = backupDatabase('before_event_payment');
    assert.ok(snapshot.endsWith('.sqlite.gz'));
    writer.exec('INSERT INTO balance_transactions VALUES (3, 24)');
    const restored = path.join(tempRoot, 'materialized.sqlite');
    materializeBackup(snapshot, restored);
    verifySnapshot(restored);
    const db = new Database(restored, { readonly: true });
    try {
      assert.equal(db.pragma('user_version', { simple: true }), 93);
      assert.deepEqual(db.prepare('SELECT amount FROM balance_transactions ORDER BY id').pluck().all(), [-15, 11]);
      assert.equal(db.prepare('SELECT balance FROM balances').pluck().get(), -15);
    } finally {
      db.close();
    }
    assert.equal(testLatestBackupRestore().ok, true);

    withBackupLock(backupDir, () => assert.throws(() => backupDatabase('busy'), { code: 'EEXIST' }));
    process.env.BACKUP_MAX_BYTES = String(fs.statSync(snapshot).size);
    try {
      assert.throws(() => backupDatabase('before_withdraw_payment'), { code: 'BACKUP_BUDGET_EXCEEDED' });
    } finally {
      delete process.env.BACKUP_MAX_BYTES;
    }
    assert.deepEqual(fs.readdirSync(backupDir), [path.basename(snapshot)]);

    const destination = path.join(tempRoot, 'restored-by-cli.sqlite');
    const checksum = hashBackup(snapshot);
    fs.writeFileSync(snapshot + '.sha256', checksum + '\n');
    const runRestore = (file, destinationPath) => spawnSync(process.execPath, [
      path.join(__dirname, '../scripts/restoreDatabase.js'), file, 'CONFIRMAR', 'BOT_PARADO'
    ], { encoding: 'utf8', env: { ...process.env, DATABASE_PATH: destinationPath } });
    const good = runRestore(snapshot, destination);
    assert.equal(good.status, 0, good.stderr);
    assert.equal(hashBackup(destination), hashBackup(restored));

    const broken = path.join(tempRoot, 'broken.sqlite.gz');
    fs.writeFileSync(broken, fs.readFileSync(snapshot).subarray(0, 40));
    const failed = runRestore(broken, destination);
    assert.notEqual(failed.status, 0);
    assert.equal(hashBackup(destination), hashBackup(restored));
  } finally {
    writer.close();
  }
});

test('cota cheia protege migrações e arquivos existentes, sem bloquear lançamentos nem pagamentos', () => {
  const directory = fs.mkdtempSync(path.join(tempRoot, 'finance-'));
  const projectRoot = path.resolve(__dirname, '..');
  const probe = String.raw`
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const path = require('node:path');
    const cp = require('node:child_process');
    const originalSpawn = cp.spawnSync;
    let compressorUnavailable = false;
    cp.spawnSync = (command, args, options) => {
      if (compressorUnavailable && args[1] === 'pack') return { status: 1, stderr: 'fixture de compactação' };
      return originalSpawn(command, args, options);
    };

    const { getDatabase } = require('./src/database/connection');
    const { migrate } = require('./src/database/migrate');
    const finance = require('./src/modules/finance/finance.service');
    const { getBalance } = require('./src/modules/finance/finance.repository');
    const { planBackupRetention } = require('./src/database/backupRetention');
    const db = getDatabase();
    const backupDir = path.join(path.dirname(process.env.DATABASE_PATH), 'backups');
    const item = operation => ({
      type: 'quick_deposit', userId: 'retention-user', amount: 20, reason: 'Fixture',
      referenceType: 'quick_deposit', referenceId: operation, createdBy: 'staff'
    });
    const counts = () => ({
      balance: getBalance('retention-user'),
      ledger: db.prepare('SELECT COUNT(*) FROM balance_transactions WHERE user_id = ?').pluck().get('retention-user'),
      audit: db.prepare("SELECT COUNT(*) FROM audit_logs WHERE target_id = ? AND type = 'balance_quick_deposit'").pluck().get('retention-user')
    });
    const ids = () => fs.readdirSync(backupDir).sort();
    const content = () => ids().map(name => [name, fs.readFileSync(path.join(backupDir, name)).toString('base64')]);

    try {
      fs.mkdirSync(backupDir);
      const pending = 'notag-2025-01-01T00-00-00-000Z-before_event_payment.sqlite';
      fs.writeFileSync(path.join(backupDir, pending), 'backup preexistente');
      const before = content();
      const versions = () => db.prepare('SELECT COUNT(*) FROM schema_migrations').pluck().get();

      process.env.BACKUP_MAX_BYTES = String(planBackupRetention(backupDir).bytes);
      assert.throws(migrate, { code: 'BACKUP_BUDGET_EXCEEDED' });
      delete process.env.BACKUP_MAX_BYTES;
      assert.equal(versions(), 0);
      assert.deepEqual(content(), before);

      compressorUnavailable = true;
      assert.throws(migrate, /fixture de compactação/);
      compressorUnavailable = false;
      assert.equal(versions(), 0);
      assert.deepEqual(content(), before);

      const originalLink = fs.linkSync;
      fs.linkSync = () => { throw Object.assign(new Error('fixture de disco sem espaço'), { code: 'ENOSPC' }); };
      try {
        assert.throws(migrate, { code: 'ENOSPC' });
        assert.equal(versions(), 0);
        assert.deepEqual(content(), before);
      } finally {
        fs.linkSync = originalLink;
      }

      migrate();
      assert.ok(versions() > 0);
      const saved = content();
      assert.deepEqual(ids().filter(name => name.endsWith('-before_migration.sqlite.gz')).length, 1);
      assert.equal(saved.length, 2);
      process.env.BACKUP_MAX_BYTES = String(planBackupRetention(backupDir).bytes);
      migrate();
      finance.applyManyTransactions([item('first'), item('second')]);
      const withdraw = finance.requestWithdraw({ userId: 'retention-user', amount: 10 });
      const payment = finance.requestPayment({
        userId: 'retention-user', amount: 5, service: 'Fixture', description: 'Pagamento de teste'
      });
      const withdrawPayment = { requestId: withdraw.lastInsertRowid, actorId: 'staff' };
      const paymentApproval = { requestId: payment.lastInsertRowid, actorId: 'staff' };
      finance.payWithdraw(withdrawPayment);
      finance.approvePaymentRequest(paymentApproval);
      assert.deepEqual(counts(), { balance: 35, ledger: 4, audit: 2 });
      assert.throws(() => finance.applyManyTransactions([item('third'), item('first')]), { code: 'FINANCE_ALREADY_APPLIED' });
      assert.throws(() => finance.payWithdraw(withdrawPayment), /nao esta pendente/);
      assert.throws(() => finance.approvePaymentRequest(paymentApproval), /nao esta pendente/);
      assert.deepEqual(counts(), { balance: 35, ledger: 4, audit: 2 });
      assert.deepEqual(content(), saved);
    } finally {
      db.close();
    }
  `;
  const result = spawnSync(process.execPath, ['-e', probe], {
    cwd: projectRoot,
    env: { ...process.env, DATABASE_PATH: path.join(directory, 'finance.sqlite') },
    encoding: 'utf8'
  });
  assert.equal(result.status, 0, result.stderr);
});
