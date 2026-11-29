const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const app = path.join(root, 'app');
const version = fs.readFileSync(path.join(root, '.node-version'), 'utf8').trim();
const checksum = 'cdeb8670a0c81f51b4dc4ac61919f9b1ad917b304bf8221eb939570663d240f8';
const cache = path.join(root, '.runtime');
const installed = path.join(cache, 'node-v' + version);
const node = path.join(installed, 'bin', 'node');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

async function prepare() {
  if (!/^22\.\d+\.\d+$/.test(version) || process.platform !== 'linux' || process.arch !== 'x64') {
    throw new Error('Runtime Discloud exige Node 22 e Linux x64');
  }
  fs.mkdirSync(cache, { recursive: true });
  if (!fs.existsSync(node)) {
    const name = 'node-v' + version + '-linux-x64.tar.xz';
    const response = await fetch('https://nodejs.org/dist/v' + version + '/' + name, {
      signal: AbortSignal.timeout(120000),
      redirect: 'error'
    });
    if (!response.ok) throw new Error('Download do Node falhou: HTTP ' + response.status);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (hash(bytes) !== checksum) throw new Error('SHA-256 do Node não confere');
    const scratch = fs.mkdtempSync(path.join(cache, 'download-'));
    try {
      const archive = path.join(scratch, name);
      const extracted = path.join(scratch, 'node');
      fs.mkdirSync(extracted);
      fs.writeFileSync(archive, bytes);
      execFileSync('tar', ['-xJf', archive, '--strip-components=1', '-C', extracted]);
      fs.renameSync(extracted, installed);
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  }
  const actual = execFileSync(node, ['--version'], { encoding: 'utf8' }).trim();
  if (actual !== 'v' + version) throw new Error('Versão instalada diverge da versão fixada');
  const lock = fs.readFileSync(path.join(app, 'package-lock.json'));
  const identity = version + ':' + hash(lock);
  const stamp = path.join(app, 'node_modules', '.notag-runtime');
  if (!fs.existsSync(stamp) || fs.readFileSync(stamp, 'utf8') !== identity) {
    const npm = path.join(installed, 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js');
    const env = {
      PATH: path.dirname(node) + path.delimiter + '/usr/bin:/bin',
      HOME: cache
    };
    execFileSync(node, [npm, 'ci', '--engine-strict', '--omit=dev', '--no-audit', '--no-fund'], {
      cwd: app, env, stdio: 'inherit', timeout: 180000
    });
    fs.writeFileSync(stamp, identity);
  }
  console.log(JSON.stringify({ event: 'runtime.prepared', node: actual, arch: process.arch, checksum }));
}

async function main() {
  await prepare();
  if (process.argv[2] === '--prepare') return;
  const child = spawn(node, [path.join(app, 'src', 'index.js')], {
    cwd: root,
    env: { ...process.env, NOTAG_DEPLOY_ROOT: root },
    stdio: 'inherit'
  });
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => child.kill(signal));
  child.once('error', error => { console.error(error); process.exitCode = 1; });
  child.once('exit', (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
