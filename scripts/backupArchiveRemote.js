const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { env } = process;
const { archiveStatus, assertIdentity, inspectSnapshot, pruneSnapshot, writeWorkerStatus } = require('../src/database/backupArchive');

const CHUNK_SIZE = 512 * 1024;
const STATUS = ['healthy', 'unavailable', 'verification_failed'];

function readChunk(dir, { identity, offset, bytes, publicKey }) {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(bytes) || offset < 0 || bytes < 1
    || bytes > CHUNK_SIZE || offset + bytes > identity.size) throw Error('Intervalo de cópia inválido.');
  assertIdentity(dir, identity);
  const fd = fs.openSync(path.join(dir, identity.name), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  const buffer = Buffer.alloc(bytes);
  try {
    let pos = 0;
    while (pos < bytes) {
      const read = fs.readSync(fd, buffer, pos, bytes - pos, offset + pos);
      if (!read) throw Error('Snapshot truncado durante a transferência.');
      pos += read;
    }
  } finally {
    fs.closeSync(fd);
  }
  assertIdentity(dir, identity);
  const key = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(identity.name + ':' + offset));
  const encrypted = Buffer.concat([cipher.update(buffer), cipher.final()]);
  const meta = {
    key: crypto.publicEncrypt({ key: publicKey, oaepHash: 'sha256' }, key).toString('base64'),
    iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64')
  };
  return { meta, encrypted };
}

async function handle(dir, request, options) {
  if (request.app !== options.appId) throw Error('Aplicação fora da configuração do arquivador.');
  switch (request.action) {
    case 'status': return archiveStatus(dir);
    case 'inspect': return inspectSnapshot(dir, request.name);
    case 'chunk': return readChunk(dir, request);
    case 'prune': return pruneSnapshot(dir, request.proof, options);
    case 'report':
      if (!STATUS.includes(request.state)) throw Error('Estado inválido.');
      writeWorkerStatus(path.dirname(dir), { at: Date.now(), state: request.state });
      return { recorded: true };
    default: throw Error('Operação de arquivamento desconhecida.');
  }
}

async function main() {
  require('dotenv').config({ quiet: true });
  if (env.BACKUP_ARCHIVE_AUTOMATION !== '1' || !env.DATABASE_PATH || !env.BACKUP_ARCHIVE_PUBLIC_KEY) {
    throw Error('Arquivamento automático desativado ou incompleto.');
  }
  const appId = /^ID=([a-z0-9_-]+)\r?$/m.exec(fs.readFileSync('discloud.config', 'utf8'))?.[1];
  const publicKey = crypto.createPublicKey(Buffer.from(env.BACKUP_ARCHIVE_PUBLIC_KEY, 'base64'));
  if (!appId || publicKey.asymmetricKeyType !== 'ed25519') throw Error('Aplicação ou chave pública inválida.');
  const db = fs.realpathSync(path.resolve(env.DATABASE_PATH));
  const dir = path.join(path.dirname(db), 'backups');
  if (fs.realpathSync(dir) !== dir) throw Error('Diretório de backup redirecionado.');
  const request = JSON.parse(Buffer.from(process.argv[2], 'base64').toString('utf8'));
  const result = await handle(dir, request, { appId, publicKey });
  if (request.action !== 'chunk') {
    console.log('NOTAG_ARCHIVE ' + JSON.stringify(result));
    return;
  }
  console.log('NOTAG_ARCHIVE ' + JSON.stringify(result.meta));
  for (let pos = 0; pos < result.encrypted.length; pos += 4200) {
    console.log('NOTAG_CHUNK ' + pos + ' ' + result.encrypted.subarray(pos, pos + 4200).toString('base64'));
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error('NOTAG_ARCHIVE_ERROR ' + error.message);
    process.exitCode = 1;
  });
}

module.exports = { CHUNK_SIZE, handle };
