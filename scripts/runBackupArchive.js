const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { materializeBackup, verifySnapshot } = require('../src/database/backup');
const { digest, signReceipt } = require('../src/database/backupArchive');
const { CHUNK_SIZE } = require('./backupArchiveRemote');

const exec = promisify(execFile);

function openDestinations(config) {
  try {
    const dirs = [config.computer, config.removable].map(destination => {
      if (!path.isAbsolute(destination.directory) || !destination.marker) throw Error('Destino inválido.');
      const root = fs.realpathSync(destination.directory);
      const marker = fs.readFileSync(path.join(root, '.notag-archive-volume'), 'utf8').trim();
      if (marker !== destination.marker) throw Error('Volume de arquivamento incorreto.');
      return { root, device: fs.statSync(root).dev };
    });
    if (dirs[0].root === dirs[1].root || dirs[0].device === dirs[1].device) {
      throw Error('As cópias exigem dois volumes distintos.');
    }
    return dirs;
  } catch (error) {
    throw new Error('Confirme os destinos, os volumes e seus marcadores.', { cause: error });
  }
}

function createTransport(config) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = publicKey.export({ format: 'pem', type: 'spki' });
  async function call(action, args = {}) {
    const encoded = Buffer.from(JSON.stringify({ ...args, action, app: config.app })).toString('base64');
    const command = config.runtime + ' app/scripts/backupArchiveRemote.js ' + encoded;
    let response;
    try {
      response = await exec(config.discloudCli, ['app', 'console', '--app=' + config.app, '--command=' + command],
        { timeout: 45_000, maxBuffer: 8 * 1024 * 1024, windowsHide: true });
    } catch (error) {
      throw Error('Comando do arquivador na Discloud falhou: ' + (error.killed ? 'tempo de espera excedido' : (error.code || 'CLI')));
    }
    const reply = response.stdout + '\n' + response.stderr;
    const result = reply.match(/NOTAG_ARCHIVE (\{[^\r\n]*\})/);
    if (!result) {
      const message = reply.match(/NOTAG_ARCHIVE_ERROR ([^\r\n]+)/)?.[1];
      throw Error(message || 'Resposta da Discloud sem recibo.');
    }
    return { result: JSON.parse(result[1]), reply };
  }
  async function copyChunk(identity, offset, bytes) {
    const { result, reply } = await call('chunk', { identity, offset, bytes, publicKey: pem });
    const encrypted = Buffer.alloc(bytes);
    let pos = 0;
    for (const [, start, encoded] of reply.matchAll(/NOTAG_CHUNK (\d+) ([A-Za-z0-9+/=]+)/g)) {
      const part = Buffer.from(encoded, 'base64');
      if (Number(start) !== pos || pos + part.length > bytes) throw Error('Transferência fora de ordem.');
      part.copy(encrypted, pos);
      pos += part.length;
    }
    if (pos !== bytes) throw Error('Transferência incompleta.');
    const key = crypto.privateDecrypt({ key: privateKey, oaepHash: 'sha256' }, Buffer.from(result.key, 'base64'));
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(result.iv, 'base64'));
    decipher.setAAD(Buffer.from(identity.name + ':' + offset));
    decipher.setAuthTag(Buffer.from(result.tag, 'base64'));
    return Buffer.concat([decipher.update(encrypted), decipher.final()]);
  }
  async function retryChunk(identity, offset, bytes) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await copyChunk(identity, offset, bytes);
      } catch (error) {
        if (attempt === 2) throw error;
      }
    }
  }
  async function download(identity, file) {
    const handle = await fs.promises.open(file, 'wx', 0o600);
    let cursor = 0;
    let failure;
    try {
      await Promise.all(Array.from({ length: 4 }, async () => {
        while (!failure && cursor < identity.size) {
          const offset = cursor;
          cursor += CHUNK_SIZE;
          const bytes = Math.min(CHUNK_SIZE, identity.size - offset);
          try {
            const part = await retryChunk(identity, offset, bytes);
            const written = await handle.write(part, 0, part.length, offset);
            if (written.bytesWritten !== part.length) throw Error('Escrita local incompleta.');
          } catch (error) {
            failure = error;
          }
        }
      }));
      if (failure) throw failure;
    } finally {
      await handle.close();
    }
  }
  return {
    status: async () => (await call('status')).result,
    inspect: async name => (await call('inspect', { name })).result,
    prune: async proof => (await call('prune', { proof })).result,
    report: async state => (await call('report', { state })).result,
    download
  };
}

function ageCipher(config) {
  async function run(args) {
    try {
      await exec(config.ageExecutable, args, { timeout: 300_000, windowsHide: true });
    } catch (error) {
      throw Error('Falha no Age: ' + (error.killed ? 'tempo de espera excedido' : (error.code || 'processo')));
    }
  }
  return {
    encrypt: (input, output) => run(['-r', config.ageRecipient, '-o', output, input]),
    decrypt: (input, output) => run(['-d', '-i', config.ageIdentity, '-o', output, input])
  };
}

async function verifyCopy(cipher, encrypted, stage, identity, label) {
  const gzip = path.join(stage, label + '.sqlite.gz');
  const sqlite = path.join(stage, label + '.sqlite');
  const cipherSha256 = await digest(encrypted);
  await cipher.decrypt(encrypted, gzip);
  if (await digest(gzip) !== identity.sha256) throw Error('SQLite arquivado diverge do snapshot original.');
  materializeBackup(gzip, sqlite);
  verifySnapshot(sqlite);
  if (await digest(encrypted) !== cipherSha256) throw Error('Cópia mudou durante a validação.');
  return { destination: label, cipherSha256, restored: true };
}

function archiveFile(dir, name) {
  const file = path.join(dir, name);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw Error('Arquivo de destino redirecionado.');
  return { file, exists: Boolean(stat) };
}

async function archiveSnapshot(config, transport, cipher, resolveDestinations, identity) {
  const destinations = resolveDestinations();
  const name = identity.name + '.' + identity.sha256 + '.age';
  const stage = fs.mkdtempSync(path.join(config.scratch, '.notag-archive-'));
  const transient = [];
  try {
    const computer = archiveFile(destinations[0].root, name);
    const removable = archiveFile(destinations[1].root, name);
    let source = computer.exists ? computer.file : removable.exists ? removable.file : null;
    if (!source) {
      const download = path.join(stage, 'source.sqlite.gz');
      await transport.download(identity, download);
      if (await digest(download) !== identity.sha256) throw Error('SHA-256 da transferência diverge.');
      source = path.join(stage, 'source.age');
      await cipher.encrypt(download, source);
    }
    for (const destination of [computer, removable]) {
      if (destination.exists) continue;
      resolveDestinations();
      const temp = destination.file + '.partial-' + crypto.randomUUID();
      transient.push(temp);
      fs.copyFileSync(source, temp, fs.constants.COPYFILE_EXCL);
      const fd = fs.openSync(temp, 'r+');
      try {
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(temp, destination.file);
    }
    const copies = [await verifyCopy(cipher, computer.file, stage, identity, 'computer'),
      await verifyCopy(cipher, removable.file, stage, identity, 'removable')];
    resolveDestinations();
    if (await digest(computer.file) !== copies[0].cipherSha256 || await digest(removable.file) !== copies[1].cipherSha256) {
      throw Error('Cópia externa mudou após a validação.');
    }
    return copies;
  } finally {
    try {
      for (const file of transient) fs.rmSync(file, { force: true });
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  }
}

async function runArchive(config, transport, cipher, resolveDestinations = () => openDestinations(config)) {
  let status = await transport.status();
  const removed = [];
  try {
    resolveDestinations();
  } catch (error) {
    await transport.report('unavailable');
    throw error;
  }
  if (!status.warning) {
    await transport.report('healthy');
    return { status, removed };
  }
  try {
    while (status.freeBytes < status.targetBytes && status.candidates.length) {
      const identity = await transport.inspect(status.candidates[0]);
      const copies = await archiveSnapshot(config, transport, cipher, resolveDestinations, identity);
      const proof = signReceipt({ application: config.app, identity, copies, verifiedAt: Date.now() }, config.signingKey);
      fs.appendFileSync(config.receipts, JSON.stringify(proof) + '\n', { mode: 0o600, flush: true });
      removed.push(await transport.prune(proof));
      status = await transport.status();
    }
    await transport.report(status.warning ? 'unavailable' : 'healthy');
    return { status, removed };
  } catch (error) {
    await transport.report('verification_failed');
    throw error;
  }
}

async function main() {
  const configFile = process.argv[2];
  const config = JSON.parse(fs.readFileSync(configFile, 'utf8').replace(/^\uFEFF/, ''));
  if (!/^[a-z0-9_-]+$/.test(config.app) || !/^\/[a-zA-Z0-9_./-]+\/node$/.test(config.runtime)
    || ![config.discloudCli, config.ageExecutable, config.ageIdentity, config.signingKeyFile,
      config.scratch, config.receipts].every(file => typeof file === 'string' && path.isAbsolute(file))
    || !/^age1[a-z0-9]+$/.test(config.ageRecipient)) throw Error('Configuração local de arquivamento inválida.');
  config.signingKey = crypto.createPrivateKey(fs.readFileSync(config.signingKeyFile));
  if (config.signingKey.asymmetricKeyType !== 'ed25519') throw Error('Chave de recibos deve ser Ed25519.');
  if (process.platform === 'win32') {
    const guard = "if (-not ((Get-Item -LiteralPath $env:NOTAG_SCRATCH).Attributes -band [IO.FileAttributes]::Encrypted)) { exit 1 }";
    try {
      await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', guard],
        { env: { ...process.env, NOTAG_SCRATCH: config.scratch }, windowsHide: true });
    } catch {
      throw Error('A pasta de recuperação no Windows deve estar protegida por EFS.');
    }
  } else if (fs.statSync(config.scratch).mode & 0o077) {
    throw Error('A pasta de recuperação deve ter acesso restrito a seu proprietário.');
  }
  const result = await runArchive(config, createTransport(config), ageCipher(config));
  console.log(JSON.stringify(result));
}

if (require.main === module) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { ageCipher, createTransport, openDestinations, runArchive };
