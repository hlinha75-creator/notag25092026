const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { SNAPSHOT, filesIn, planBackupRetention } = require('./backupRetention');

const SNAPSHOT_FLOOR = 18_000_000;
const ALERT_SNAPSHOTS = 5;
const TARGET_SNAPSHOTS = 6;
const WORKER_GRACE_MS = 15 * 60_000;
const HEARTBEAT_FILE = 'backup-archive-worker.json';
const sha256 = /^[a-f0-9]{64}$/;

function archiveStatus(dir) {
  const plan = planBackupRetention(dir);
  const recent = filesIn(dir).filter(file => SNAPSHOT.test(file.name) && file.name.endsWith('.gz'))
    .sort((a, b) => b.name.localeCompare(a.name)).slice(0, 10);
  const estimatedBytes = Math.max(SNAPSHOT_FLOOR, ...recent.map(file => Math.ceil(file.size * 1.1)));
  const freeBytes = Math.max(0, plan.maxBytes - plan.bytes);
  const eligible = plan.archivePending.filter(file => file.name.endsWith('.sqlite.gz')
    && !fs.existsSync(file.path + '.sha256')
    && !['-wal', '-shm', '-journal'].some(suffix => fs.existsSync(file.path + suffix)))
    .reverse();
  return {
    usedBytes: plan.bytes, maxBytes: plan.maxBytes, freeBytes, estimatedBytes,
    paymentsFit: Math.floor(freeBytes / estimatedBytes),
    warning: freeBytes <= estimatedBytes * ALERT_SNAPSHOTS,
    targetBytes: Math.min(plan.maxBytes, estimatedBytes * TARGET_SNAPSHOTS),
    candidates: eligible.map(file => file.name)
  };
}

function snapshotIdentity(dir, name) {
  const match = SNAPSHOT.exec(name);
  if (!match || !name.endsWith('.sqlite.gz') || path.basename(name) !== name
    || !archiveStatus(dir).candidates.includes(name)) {
    throw Error('Snapshot protegido, ausente ou fora da retenção automática.');
  }
  const file = path.join(dir, name);
  const stat = fs.lstatSync(file, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n) throw Error('Identidade de snapshot inválida.');
  return {
    name, size: Number(stat.size), signature: [stat.dev, stat.ino, stat.mtimeNs, stat.ctimeNs].join(':')
  };
}

function assertIdentity(dir, identity) {
  const current = snapshotIdentity(dir, identity.name);
  if (current.size !== identity.size || current.signature !== identity.signature) {
    throw Error('Snapshot mudou desde o inventário.');
  }
}

async function digest(file) {
  const hash = crypto.createHash('sha256');
  for await (const bytes of fs.createReadStream(file)) hash.update(bytes);
  return hash.digest('hex');
}

async function inspectSnapshot(dir, name) {
  const identity = snapshotIdentity(dir, name);
  const hash = await digest(path.join(dir, name));
  assertIdentity(dir, identity);
  return { ...identity, sha256: hash };
}

function signReceipt(receipt, privateKey) {
  const data = Buffer.from(JSON.stringify(receipt));
  return { receipt, signature: crypto.sign(null, data, privateKey).toString('base64') };
}

async function pruneSnapshot(dir, proof, { publicKey, appId, now = Date.now() }) {
  const { receipt, signature } = proof;
  if (!receipt || typeof signature !== 'string' || !publicKey
    || !crypto.verify(null, Buffer.from(JSON.stringify(receipt)), publicKey, Buffer.from(signature, 'base64'))) {
    throw Error('Recibo de recuperação sem assinatura válida.');
  }
  const { identity, copies, verifiedAt, application } = receipt;
  if (application !== appId || !Number.isFinite(verifiedAt) || verifiedAt > now + 60_000
    || now - verifiedAt > 10 * 60_000 || !sha256.test(identity?.sha256)
    || !Array.isArray(copies) || copies.length !== 2 || copies.some(copy => !copy.restored || !sha256.test(copy.cipherSha256))
    || copies.map(copy => copy.destination).sort().join(',') !== 'computer,removable') {
    throw Error('Recibo incompleto, expirado ou de outra aplicação.');
  }
  const current = await inspectSnapshot(dir, identity.name);
  if (current.sha256 !== identity.sha256 || current.signature !== identity.signature || current.size !== identity.size) {
    throw Error('Snapshot em produção diverge da cópia recuperada.');
  }
  // The archive never deletes one of the three newest files and does not take the writer's lock.
  // Writers only add new immutable snapshots. The final checks and unlink are synchronous.
  assertIdentity(dir, identity);
  fs.unlinkSync(path.join(dir, identity.name));
  return { removed: identity.name, bytes: identity.size };
}

function writeWorkerStatus(dir, result) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, HEARTBEAT_FILE);
  const temp = path.join(dir, '.backup-archive-' + crypto.randomUUID());
  try {
    fs.writeFileSync(temp, JSON.stringify(result), { flag: 'wx', mode: 0o600 });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function readWorkerStatus(dir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, HEARTBEAT_FILE), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

module.exports = {
  archiveStatus, assertIdentity, digest, inspectSnapshot, pruneSnapshot, readWorkerStatus, signReceipt,
  writeWorkerStatus, WORKER_GRACE_MS
};
