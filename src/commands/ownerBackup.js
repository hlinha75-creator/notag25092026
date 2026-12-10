const { createHash } = require('node:crypto');
const { createReadStream, createWriteStream } = require('node:fs');
const { mkdtemp, open, rm } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { promisify } = require('node:util');
const { createGzip, gzip } = require('node:zlib');
const Database = require('better-sqlite3');
const ids = require('../config/ids');
const { getDatabase } = require('../database/connection');
const { verifySnapshot } = require('../database/backup');
const { readBackupReports, renderBackupReports } = require('../modules/csv/ownerBackupReports');

const uploadLimit = 7 * 1024 * 1024;
const gzipBuffer = promisify(gzip);
let running = false;

async function sendFile(send, name, bytes, read) {
  const count = Math.ceil(bytes / uploadLimit);
  const hash = createHash('sha256');
  for (let i = 0; i < count; i++) {
    const offset = i * uploadLimit;
    const attachment = await read(offset, Math.min(uploadLimit, bytes - offset));
    hash.update(attachment);
    const suffix = count > 1 ? `.${String(i + 1).padStart(3, '0')}` : '';
    await send({ content: count > 1 ? `${name} · parte ${i + 1}/${count}` : '', files: [{ attachment, name: name + suffix }] });
  }
  const instruction = count > 1
    ? 'Salve todas as partes na mesma pasta. No 7-Zip, selecione a parte .001 e use Combinar arquivos. Depois descompacte o .gz.'
    : 'Descompacte o .gz para abrir o arquivo.';
  await send({ content: `${instruction}\nSHA-256 de \`${name}\`: \`${hash.digest('hex')}\`` });
}

async function sendReports(send, reports) {
  let files = [];
  let bytes = 0;
  async function flush() {
    if (files.length) await send({ content: 'Backup privado da NOTAG.', files });
    files = [];
    bytes = 0;
  }
  for (const file of renderBackupReports(reports)) {
    if (bytes + file.attachment.length > uploadLimit) await flush();
    if (file.attachment.length > uploadLimit) {
      const compressed = await gzipBuffer(file.attachment);
      await sendFile(send, `${file.name}.gz`, compressed.length, (offset, length) => compressed.subarray(offset, offset + length));
      continue;
    }
    files.push(file);
    bytes += file.attachment.length;
  }
  await flush();
}

async function sendCompleteBackup(send, source) {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'notag-owner-backup-'));
  const sqlite = path.join(temp, 'notag.sqlite');
  const compressed = sqlite + '.gz';
  try {
    await source.backup(sqlite);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    verifySnapshot(sqlite);
    const snapshot = new Database(sqlite, { readonly: true, fileMustExist: true });
    let reports;
    try {
      reports = readBackupReports(snapshot);
    } finally {
      snapshot.close();
    }
    await pipeline(createReadStream(sqlite), createGzip(), createWriteStream(compressed, { flags: 'wx' }));
    await sendReports(send, reports);
    const file = await open(compressed, 'r');
    try {
      const { size } = await file.stat();
      await sendFile(send, `notag-${stamp}.sqlite.gz`, size, async (offset, length) => {
        const buffer = Buffer.alloc(length);
        let received = 0;
        while (received < length) {
          const { bytesRead } = await file.read(buffer, received, length - received, offset + received);
          if (!bytesRead) throw new Error('O arquivo comprimido terminou antes do esperado.');
          received += bytesRead;
        }
        return buffer;
      });
    } finally {
      await file.close();
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

async function handleMessage(message) {
  if (!message.author?.id || message.author.bot) return false;
  const command = /^!backup(?:\s+(completo))?$/i.exec(message.content?.trim() || '');
  if (!command || (message.guild && message.guild.id !== ids.guildId)) return false;
  const guild = message.guild || await message.client.guilds.fetch(ids.guildId);
  if (guild?.id !== ids.guildId || guild.ownerId !== message.author.id) return false;

  const send = (payload) => message.author.send({ ...payload, allowedMentions: { parse: [] } });
  if (running) {
    await send({ content: 'Já há um backup em andamento.' });
    return true;
  }

  running = true;
  try {
    const db = getDatabase();
    if (command[1]) await sendCompleteBackup(send, db);
    else await sendReports(send, readBackupReports(db));
    return true;
  } catch (error) {
    console.error('Falha no backup privado:', error.code || error.name);
    await send({ content: 'O backup não foi concluído. Desconsidere os arquivos de uma entrega incompleta e tente novamente.' }).catch(() => {});
    return true;
  } finally {
    running = false;
  }
}

module.exports = { handleMessage };
