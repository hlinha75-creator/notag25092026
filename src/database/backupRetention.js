const fs = require('node:fs');
const path = require('node:path');

const SNAPSHOT = /^notag-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-([a-z0-9_-]+)\.sqlite(?:\.gz)?$/i;
const PINNED = /^(?:manual(?:_|$)|(?:before|pre)[_-](?:migration|deploy|restore)(?:[_-]|$))/i;
const DEFAULT_MAX_BYTES = 240_000_000;

function backupBudget() {
  const bytes = Number(process.env.BACKUP_MAX_BYTES ?? DEFAULT_MAX_BYTES);
  if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new Error('BACKUP_MAX_BYTES deve ser um inteiro positivo.');
  return bytes;
}

function filesIn(folder) {
  if (!fs.existsSync(folder)) return [];
  return fs.readdirSync(folder, { withFileTypes: true }).filter(entry => entry.isFile()).flatMap(entry => {
    const filePath = path.join(folder, entry.name);
    const stat = fs.lstatSync(filePath, { throwIfNoEntry: false });
    return stat?.isFile() ? [{ name: entry.name, path: filePath, size: stat.size, modifiedAt: stat.mtime }] : [];
  });
}

function planBackupRetention(backupDir, maxBytes = backupBudget()) {
  const files = filesIn(backupDir);
  const manualFiles = filesIn(path.join(path.dirname(backupDir), 'manual-download'));
  const snapshots = files.filter(file => SNAPSHOT.test(file.name)).sort((a, b) => b.name.localeCompare(a.name));
  const recent = new Set(snapshots.slice(0, 3));
  const managed = new Set(snapshots);
  const protectedFiles = files.filter(file => !managed.has(file) || recent.has(file) || PINNED.test(file.name.match(SNAPSHOT)[1]));
  const protectedSet = new Set(protectedFiles);
  const bytes = [...files, ...manualFiles].reduce((total, file) => total + file.size, 0);
  return {
    bytes,
    maxBytes,
    nearLimit: bytes >= maxBytes * 0.8,
    protected: [...protectedFiles, ...manualFiles],
    archivePending: snapshots.filter(file => !protectedSet.has(file))
  };
}

function requireBackupCapacity(backupDir, addedBytes) {
  const { bytes, maxBytes } = planBackupRetention(backupDir);
  if (bytes + addedBytes > maxBytes) {
    const error = new Error(`Orçamento de backups excedido (${bytes + addedBytes}/${maxBytes} bytes). Arquive e valide os excedentes.`);
    error.code = 'BACKUP_BUDGET_EXCEEDED';
    throw error;
  }
}

module.exports = { SNAPSHOT, filesIn, planBackupRetention, requireBackupCapacity };
