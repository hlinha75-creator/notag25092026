const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const Database = require('better-sqlite3');
const env = require('../config/env');
const { filesIn, planBackupRetention, requireBackupCapacity } = require('./backupRetention');

function codec(operation, input, output) {
  const args = [path.join(__dirname, 'backupCodec.js'), operation, input];
  if (output) args.push(output);
  const result = spawnSync(process.execPath, args, { encoding: 'utf8', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Falha no backup (${operation}): ${result.stderr.trim() || result.signal}`);
  return result.stdout.trim();
}

function materializeBackup(backupPath, outputPath) {
  if (backupPath.endsWith('.gz')) codec('unpack', backupPath, outputPath);
  else fs.copyFileSync(backupPath, outputPath, fs.constants.COPYFILE_EXCL);
}

function verifySnapshot(filePath, check = 'integrity_check') {
  const db = new Database(filePath, { readonly: true, fileMustExist: true });
  try {
    const result = db.pragma(check);
    if (result.length !== 1 || Object.values(result[0])[0] !== 'ok') {
      throw new Error(`SQLite falhou no ${check}.`);
    }
    if (check === 'integrity_check' && db.pragma('foreign_key_check').length) {
      throw new Error('SQLite falhou no foreign_key_check.');
    }
  } finally {
    db.close();
  }
}

function withBackupLock(backupDir, callback) {
  fs.mkdirSync(backupDir, { recursive: true });
  const lock = path.join(backupDir, '.retention-lock');
  fs.mkdirSync(lock);
  try {
    return callback();
  } finally {
    fs.rmdirSync(lock);
  }
}

function backupDatabase(reason = 'manual') {
  const databasePath = path.resolve(env.databasePath);
  if (!fs.existsSync(databasePath)) return null;

  const backupDir = path.join(path.dirname(databasePath), 'backups');
  const compact = env.nodeEnv === 'production';
  fs.mkdirSync(backupDir, { recursive: true });
  const create = () => {
    if (compact) requireBackupCapacity(backupDir, 1);
    const tempDir = fs.mkdtempSync(path.join(backupDir, '.pending-'));
    try {
      const raw = path.join(tempDir, 'snapshot.sqlite');
      const source = new Database(databasePath, { readonly: true, fileMustExist: true });
      try {
        source.prepare('VACUUM INTO ?').run(raw);
      } finally {
        source.close();
      }

      let candidate = raw;
      if (compact) {
        verifySnapshot(raw, 'quick_check');
        candidate = raw + '.gz';
        const rawHash = codec('pack', raw, candidate);
        if (rawHash !== codec('verify', candidate)) {
          throw new Error('Cópia compactada diverge do snapshot SQLite.');
        }
        requireBackupCapacity(backupDir, fs.statSync(candidate).size);
      }

      const fd = fs.openSync(candidate, 'r+');
      try {
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }

      const safeReason = reason.replace(/[^a-z0-9_-]/gi, '_').slice(0, 50) || 'manual';
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const prefix = path.join(backupDir, `notag-${stamp}-${safeReason}`);
      const extension = compact ? '.sqlite.gz' : '.sqlite';
      let backupPath = prefix + extension;
      try {
        fs.linkSync(candidate, backupPath);
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        backupPath = `${prefix}_${randomUUID()}${extension}`;
        fs.linkSync(candidate, backupPath);
      }
      return backupPath;
    } finally {
      for (const file of fs.readdirSync(tempDir)) fs.unlinkSync(path.join(tempDir, file));
      fs.rmdirSync(tempDir);
    }
  };

  if (!compact) return create();
  const backupPath = withBackupLock(backupDir, create);
  const plan = planBackupRetention(backupDir);
  if (plan.nearLimit || plan.archivePending.length) {
    console.warn(JSON.stringify({
      event: 'sqlite_backup_retention',
      usedBytes: plan.bytes,
      maxBytes: plan.maxBytes,
      pendingArchive: plan.archivePending.length
    }));
  }
  return backupPath;
}

function latestBackupFile() {
  const backupDir = path.join(path.dirname(path.resolve(env.databasePath)), 'backups');
  return filesIn(backupDir).filter(file => /\.sqlite(?:\.gz)?$/i.test(file.name))
    .sort((a, b) => b.modifiedAt - a.modifiedAt || b.name.localeCompare(a.name))[0] || null;
}

function testLatestBackupRestore() {
  const latest = latestBackupFile();
  if (!latest) {
    return {
      ok: false,
      message: 'Nenhum backup SQLite encontrado.',
      latest: null,
      checks: []
    };
  }

  const tempPath = path.join(os.tmpdir(), `notag-backup-test-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`);
  const checks = [];
  let db = null;

  try {
    materializeBackup(latest.path, tempPath);
    verifySnapshot(tempPath);
    db = new Database(tempPath, { readonly: true, fileMustExist: true });
    checks.push({ name: 'integrity_check', ok: true, value: 'ok' });
    for (const table of ['users', 'balances', 'balance_transactions', 'events', 'event_participants']) {
      checks.push(tableCountCheck(db, table));
    }
  } catch (error) {
    checks.push({ name: 'erro', ok: false, value: error.message });
  } finally {
    if (db) db.close();
    fs.rmSync(tempPath, { force: true });
  }

  return {
    ok: checks.every((check) => check.ok),
    message: checks.every((check) => check.ok)
      ? 'Backup abriu e passou nos testes basicos.'
      : 'Backup abriu com erro ou falhou em algum teste.',
    latest,
    checks
  };
}

function tableCountCheck(db, tableName) {
  try {
    const exists = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(tableName);
    if (!exists) return { name: tableName, ok: false, value: 'tabela ausente' };
    const count = db.prepare(`SELECT COUNT(*) AS total FROM ${tableName}`).get()?.total || 0;
    return { name: tableName, ok: true, value: `${count} linha(s)` };
  } catch (error) {
    return { name: tableName, ok: false, value: error.message };
  }
}

module.exports = {
  backupDatabase,
  latestBackupFile,
  materializeBackup,
  verifySnapshot,
  withBackupLock,
  hashBackup: (filePath) => codec('hash', filePath),
  testLatestBackupRestore
};
