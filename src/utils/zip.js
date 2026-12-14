const fs = require('node:fs');
const { once } = require('node:events');
const { Transform, Readable, Writable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const zlib = require('node:zlib');

const CRC_TABLE = Array.from({ length: 256 }, (_, value) => {
  let crc = value;
  for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  return crc >>> 0;
});

function crc32(buffer) {
  const crc = crc32Update(0xffffffff, buffer);
  return (crc ^ 0xffffffff) >>> 0;
}

function crc32Update(current, buffer) {
  let crc = current;
  for (const byte of buffer) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 0xff];
  return crc >>> 0;
}

function dosDateTime(date) {
  const safe = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const year = Math.max(1980, safe.getFullYear());
  return {
    date: ((year - 1980) << 9) | ((safe.getMonth() + 1) << 5) | safe.getDate(),
    time: (safe.getHours() << 11) | (safe.getMinutes() << 5) | Math.floor(safe.getSeconds() / 2)
  };
}

function createZip(entries, options = {}) {
  const createdAt = options.createdAt || new Date();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const name = String(entry.name || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!name || name.includes('../')) throw new Error(`Nome de arquivo ZIP inválido: ${name}`);
    const nameBuffer = Buffer.from(name, 'utf8');
    const source = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data ?? ''), 'utf8');
    const compressed = zlib.deflateRawSync(source, { level: 9 });
    const checksum = crc32(source);
    const stamp = dosDateTime(entry.date || createdAt);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt16LE(stamp.time, 10);
    localHeader.writeUInt16LE(stamp.date, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(source.length, 22);
    localHeader.writeUInt16LE(nameBuffer.length, 26);
    localHeader.writeUInt16LE(0, 28);
    localParts.push(localHeader, nameBuffer, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(stamp.time, 12);
    centralHeader.writeUInt16LE(stamp.date, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(source.length, 24);
    centralHeader.writeUInt16LE(nameBuffer.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    centralParts.push(centralHeader, nameBuffer);

    offset += localHeader.length + nameBuffer.length + compressed.length;
  }

  const central = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, central, end]);
}

async function createZipFile(entries, outputPath, options = {}) {
  if (entries.length > 0xffff) throw new Error('ZIP excede o limite de 65.535 arquivos.');
  const createdAt = options.createdAt || new Date();
  const output = fs.createWriteStream(outputPath, { flags: 'wx' });
  let outputFailure = null;
  output.on('error', (error) => { outputFailure ||= error; });
  const centralEntries = [];
  let offset = 0;

  try {
    await once(output, 'open');
    for (const entry of entries) {
      const name = safeZipName(entry.name);
      const nameBuffer = Buffer.from(name, 'utf8');
      const stamp = dosDateTime(entry.date || createdAt);
      const localOffset = offset;
      const localHeader = Buffer.alloc(30);
      localHeader.writeUInt32LE(0x04034b50, 0);
      localHeader.writeUInt16LE(20, 4);
      localHeader.writeUInt16LE(0x0808, 6);
      localHeader.writeUInt16LE(8, 8);
      localHeader.writeUInt16LE(stamp.time, 10);
      localHeader.writeUInt16LE(stamp.date, 12);
      localHeader.writeUInt16LE(nameBuffer.length, 26);
      await writeChunk(output, localHeader);
      await writeChunk(output, nameBuffer);
      offset += localHeader.length + nameBuffer.length;

      let checksum = 0xffffffff;
      let uncompressedSize = 0;
      let compressedSize = 0;
      const checksumStream = new Transform({
        transform(chunk, encoding, callback) {
          checksum = crc32Update(checksum, chunk);
          uncompressedSize += chunk.length;
          callback(null, chunk);
        }
      });
      const compressedSizeStream = new Transform({
        transform(chunk, encoding, callback) {
          compressedSize += chunk.length;
          callback(null, chunk);
        }
      });
      const source = entry.path
        ? fs.createReadStream(entry.path)
        : Readable.from([Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data ?? ''), 'utf8')]);
      await pipeline(
        source,
        checksumStream,
        zlib.createDeflateRaw({ level: options.level ?? 6 }),
        compressedSizeStream,
        outputSink(output, () => outputFailure)
      );
      assertZip32Size(uncompressedSize, name);
      assertZip32Size(compressedSize, name);
      checksum = (checksum ^ 0xffffffff) >>> 0;

      const descriptor = Buffer.alloc(16);
      descriptor.writeUInt32LE(0x08074b50, 0);
      descriptor.writeUInt32LE(checksum, 4);
      descriptor.writeUInt32LE(compressedSize, 8);
      descriptor.writeUInt32LE(uncompressedSize, 12);
      await writeChunk(output, descriptor);
      offset += compressedSize + descriptor.length;
      assertZip32Size(offset, name);
      centralEntries.push({
        checksum,
        compressedSize,
        localOffset,
        nameBuffer,
        stamp,
        uncompressedSize
      });
    }

    const centralOffset = offset;
    for (const entry of centralEntries) {
      const header = Buffer.alloc(46);
      header.writeUInt32LE(0x02014b50, 0);
      header.writeUInt16LE(20, 4);
      header.writeUInt16LE(20, 6);
      header.writeUInt16LE(0x0808, 8);
      header.writeUInt16LE(8, 10);
      header.writeUInt16LE(entry.stamp.time, 12);
      header.writeUInt16LE(entry.stamp.date, 14);
      header.writeUInt32LE(entry.checksum, 16);
      header.writeUInt32LE(entry.compressedSize, 20);
      header.writeUInt32LE(entry.uncompressedSize, 24);
      header.writeUInt16LE(entry.nameBuffer.length, 28);
      header.writeUInt32LE(entry.localOffset, 42);
      await writeChunk(output, header);
      await writeChunk(output, entry.nameBuffer);
      offset += header.length + entry.nameBuffer.length;
    }

    const centralSize = offset - centralOffset;
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(centralEntries.length, 8);
    end.writeUInt16LE(centralEntries.length, 10);
    end.writeUInt32LE(centralSize, 12);
    end.writeUInt32LE(centralOffset, 16);
    output.end(end);
    await once(output, 'finish');
    if (outputFailure) throw outputFailure;
    return { entries: centralEntries.length, size: offset + end.length };
  } catch (error) {
    output.destroy();
    if (!output.closed) await once(output, 'close').catch(() => {});
    throw error;
  }
}

function safeZipName(value) {
  const name = String(value || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!name || name.includes('../')) throw new Error(`Nome de arquivo ZIP inválido: ${name}`);
  return name;
}

function assertZip32Size(value, name) {
  if (!Number.isSafeInteger(value) || value > 0xffffffff) {
    throw new Error(`Arquivo excede o limite ZIP32: ${name}`);
  }
}

async function writeChunk(stream, chunk) {
  await new Promise((resolve, reject) => stream.write(chunk, (error) => error ? reject(error) : resolve()));
}

function outputSink(output, getFailure) {
  return new Writable({
    write(chunk, encoding, callback) {
      const failure = getFailure();
      if (failure) return callback(failure);
      output.write(chunk, (error) => callback(error || getFailure()));
    }
  });
}

function readZipEntries(buffer) {
  const entries = new Map();
  const endOffset = findSignatureFromEnd(buffer, 0x06054b50);
  if (endOffset < 0) throw new Error('Diretório central do ZIP não encontrado.');
  const count = buffer.readUInt16LE(endOffset + 10);
  let offset = buffer.readUInt32LE(endOffset + 16);
  for (let index = 0; index < count; index += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error('Entrada inválida no diretório central do ZIP.');
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const nameStart = offset + 46;
    const name = buffer.subarray(nameStart, nameStart + nameLength).toString('utf8');
    if (buffer.readUInt32LE(localOffset) !== 0x04034b50) throw new Error(`Cabeçalho local inválido: ${name}`);
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    const data = method === 8 ? zlib.inflateRawSync(compressed) : Buffer.from(compressed);
    entries.set(name, data);
    offset = nameStart + nameLength + extraLength + commentLength;
  }
  return entries;
}

function findSignatureFromEnd(buffer, signature) {
  for (let offset = buffer.length - 22; offset >= Math.max(0, buffer.length - 65_557); offset -= 1) {
    if (buffer.readUInt32LE(offset) === signature) return offset;
  }
  return -1;
}

module.exports = { createZip, createZipFile, crc32, readZipEntries };
