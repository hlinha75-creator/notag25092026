const fs = require('node:fs');
const path = require('node:path');
const { backupDatabase, hashBackup, materializeBackup, verifySnapshot } = require('../src/database/backup');
const env = require('../src/config/env');

const [target, confirmation, stoppedConfirmation] = process.argv.slice(2);
if (!target || confirmation !== 'CONFIRMAR' || stoppedConfirmation !== 'BOT_PARADO') {
  console.log('Uso: node scripts/restoreDatabase.js <backup.sqlite[.gz]> CONFIRMAR BOT_PARADO');
  console.log('Este script sobrescreve o banco atual. Pare todos os escritores antes de usar.');
  process.exit(1);
}

const databasePath = path.resolve(env.databasePath);
const backupPath = path.resolve(target);
const databasePresent = fs.existsSync(databasePath);
if (!fs.existsSync(backupPath)) throw new Error(`Backup nao encontrado: ${backupPath}`);
if (backupPath === databasePath || (databasePresent && fs.realpathSync(backupPath) === fs.realpathSync(databasePath))) {
  throw new Error('O backup e o banco de destino nao podem ser o mesmo arquivo.');
}

function requireClosedFile(filePath) {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (fs.existsSync(filePath + suffix)) throw new Error(`Arquivo auxiliar encontrado: ${filePath + suffix}. Restore cancelado.`);
  }
}

requireClosedFile(backupPath);
requireClosedFile(databasePath);
const checksumPath = `${backupPath}.sha256`;
const checksumVerified = fs.existsSync(checksumPath);
const expected = checksumVerified ? fs.readFileSync(checksumPath, 'utf8').trim().split(/\s+/)[0].toLowerCase() : null;
if (checksumVerified && expected !== hashBackup(backupPath)) {
  throw new Error('SHA-256 do backup nao confere. Restore cancelado.');
}

const folder = path.dirname(databasePath);
fs.mkdirSync(folder, { recursive: true });
const staging = fs.mkdtempSync(path.join(folder, '.notag-restore-'));
const staged = path.join(staging, 'snapshot.sqlite');
try {
  materializeBackup(backupPath, staged);
  verifySnapshot(staged);
  if (checksumVerified && expected !== hashBackup(backupPath)) {
    throw new Error('SHA-256 do backup nao confere. Restore cancelado.');
  }
  const emergency = databasePresent ? backupDatabase('before_restore') : null;
  if (emergency) console.log(`Copia de emergencia criada: ${emergency}`);

  requireClosedFile(databasePath);
  fs.renameSync(staged, databasePath);
  console.log(`Banco restaurado de ${backupPath}`);
  console.log(checksumVerified ? 'SHA-256 verificado.' : 'Backup sem arquivo .sha256; integridade SQLite verificada.');
} finally {
  fs.rmSync(staged, { force: true });
  fs.rmdirSync(staging);
}
