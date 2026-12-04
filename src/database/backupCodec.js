const fs = require('node:fs');
const { pipeline } = require('node:stream/promises');
const { createGzip, createGunzip } = require('node:zlib');
const { createHash } = require('node:crypto');
const { Writable } = require('node:stream');

async function main() {
  const [operation, input, output] = process.argv.slice(2);
  if (operation === 'hash') {
    const hash = createHash('sha256');
    for await (const chunk of fs.createReadStream(input)) hash.update(chunk);
    console.log(hash.digest('hex'));
    return;
  }
  if (operation === 'pack') {
    const hash = createHash('sha256');
    const source = fs.createReadStream(input);
    source.on('data', chunk => hash.update(chunk));
    await pipeline(source, createGzip({ level: 1 }), fs.createWriteStream(output, { flags: 'wx', mode: 0o600 }));
    console.log(hash.digest('hex'));
    return;
  }
  if (operation === 'unpack') {
    await pipeline(fs.createReadStream(input), createGunzip(), fs.createWriteStream(output, { flags: 'wx', mode: 0o600 }));
    return;
  }
  if (operation === 'verify') {
    const hash = createHash('sha256');
    await pipeline(fs.createReadStream(input), createGunzip(), new Writable({
      write(chunk, encoding, done) {
        hash.update(chunk);
        done();
      }
    }));
    console.log(hash.digest('hex'));
    return;
  }
  throw new Error('Operação de backup desconhecida.');
}

if (require.main === module) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
