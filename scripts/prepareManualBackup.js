const fs = require('node:fs');
const path = require('node:path');
const env = require('../src/config/env');
const { backupDatabase, hashBackup, withBackupLock } = require('../src/database/backup');
const { requireBackupCapacity } = require('../src/database/backupRetention');

const sourcePath = backupDatabase('manual_download');
if (!sourcePath) throw new Error('Banco nao encontrado. Confira DATABASE_PATH.');

const backupDir = path.dirname(sourcePath);
const outputDir = path.resolve(backupDir, '..', 'manual-download');
fs.mkdirSync(outputDir, { recursive: true });
const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
const extension = sourcePath.endsWith('.gz') ? '.sqlite.gz' : '.sqlite';
const outputPath = path.join(outputDir, `notag-manual-${timestamp}${extension}`);
const hash = hashBackup(sourcePath);
const checksum = `${hash}  ${path.basename(outputPath)}\n`;

const publish = () => {
  if (env.nodeEnv === 'production') requireBackupCapacity(backupDir, fs.statSync(sourcePath).size + Buffer.byteLength(checksum));
  fs.copyFileSync(sourcePath, outputPath, fs.constants.COPYFILE_EXCL);
  fs.writeFileSync(`${outputPath}.sha256`, checksum, { encoding: 'utf8', flag: 'wx' });
};
if (env.nodeEnv === 'production') withBackupLock(backupDir, publish);
else publish();

console.log(`Backup pronto para download: ${outputPath}`);
console.log(`SHA-256: ${hash}`);
