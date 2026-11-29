const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { digest, verifyBuild } = require('../src/runtime/buildInfo');

const git = (...args) => execFileSync('git', args, { maxBuffer: 32 * 1024 * 1024 });
const output = path.resolve(process.argv[2] || 'dist/candidate');
const variant = process.argv[3] || 'release';
if (!['release', 'homologation'].includes(variant)) throw new Error('Variante de pacote inválida');
if (git('status', '--porcelain', '--untracked-files=all').length) {
  throw new Error('O pacote exige checkout limpo');
}
const commit = git('rev-parse', 'HEAD').toString().trim();
const builtAt = git('show', '-s', '--format=%cI', commit).toString().trim();
const files = {};
const paths = git('ls-tree', '-r', '--name-only', '-z', commit).toString().split('\0');
const allowed = /^(src\/[^/].*|idle-audio\/[^/].*|resources\/[^/].*|data\/season33\/snapshot-final\.json|package(-lock)?\.json|RELEASE\.json|discloud\.config|\.node-version|scripts\/discloudBootstrap\.cjs)$/;
fs.mkdirSync(output);
for (const name of paths.filter(name => allowed.test(name))) {
  if (/(^|\/)\.env|\.(sqlite|zip|bak)(\W|$)/i.test(name)) throw new Error('Arquivo operacional no pacote');
  if (variant === 'homologation' && name.startsWith('resources/previews/')) continue;
  let bytes = git('show', commit + ':' + name);
  if (variant === 'homologation' && name === 'data/season33/snapshot-final.json') {
    bytes = Buffer.from(JSON.stringify({
      season: 33, guild: 'Homologação', snapshotLabel: 'Fixture sintética',
      categories: [{ name: 'Guild Challenge', totalAmount: 1, seasonPoints: 1, rows: [{ player: 'Fixture', amount: 1 }] }]
    }) + '\n');
  }
  if (variant === 'homologation' && name === 'discloud.config') {
    bytes = Buffer.from(bytes.toString('utf8').replace(/^ID=.*$/m, 'ID=notag-hml-new-49a62')
      .replace(/^NAME=.*$/m, 'NAME=NOTAG Ensaio Candidato')
      .replace(/^AUTORESTART=.*$/m, 'AUTORESTART=false'));
  }
  const file = path.join(output, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes, { flag: 'wx' });
  files[name] = digest(bytes);
}
for (const required of ['src/index.js', 'package.json', 'package-lock.json', 'discloud.config',
  'data/season33/snapshot-final.json', '.node-version', 'scripts/discloudBootstrap.cjs']) {
  if (!files[required]) throw new Error('Arquivo obrigatório ausente: ' + required);
}
const version = JSON.parse(fs.readFileSync(path.join(output, 'package.json'))).version;
const manifest = JSON.stringify({ commit, version, builtAt, variant, files }, null, 2) + '\n';
const manifestHash = digest(manifest);
fs.writeFileSync(path.join(output, 'BUILD_INFO.json'), manifest, { flag: 'wx' });
if (verifyBuild(output, commit, manifestHash).length) throw new Error('Falha na verificação do pacote');
console.log(JSON.stringify({ commit, manifestHash, files: Object.keys(files).length }));
