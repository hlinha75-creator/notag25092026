const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const [directory, variant] = process.argv.slice(2);
if (!directory || !['release', 'homologation'].includes(variant)) throw new Error('Informe o destino e a variante');
const root = path.resolve(directory);
fs.mkdirSync(root);
const app = path.join(root, 'app');
execFileSync(process.execPath, [path.join(__dirname, 'buildArtifact.js'), app, variant], { stdio: 'inherit' });
const config = fs.readFileSync(path.join(app, 'discloud.config'), 'utf8');
fs.writeFileSync(path.join(root, 'discloud.config'), config, { flag: 'wx' });
fs.copyFileSync(path.join(app, '.node-version'), path.join(root, '.node-version'));
fs.mkdirSync(path.join(root, 'scripts'));
fs.copyFileSync(path.join(app, 'scripts', 'discloudBootstrap.cjs'), path.join(root, 'scripts', 'discloudBootstrap.cjs'));
fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({
  name: 'notag-discloud', private: true, version: '1.0.0',
  scripts: { start: 'node scripts/discloudBootstrap.cjs' }
}) + '\n', { flag: 'wx' });
