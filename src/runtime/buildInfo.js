const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const root = path.resolve(__dirname, '../..');
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

function readBuildInfo(directory = root) {
  try {
    const raw = fs.readFileSync(path.join(directory, 'BUILD_INFO.json'));
    const build = JSON.parse(raw);
    if (!/^[0-9a-f]{40}$/.test(build.commit) || typeof build.version !== 'string'
      || !Number.isFinite(Date.parse(build.builtAt)) || !build.files || Array.isArray(build.files)
      || !Object.keys(build.files).length) throw new Error('BUILD_INFO inválido');
    return { ...build, manifestHash: digest(raw) };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

function verifyBuild(directory = root, expectedCommit, expectedManifest) {
  const build = readBuildInfo(directory);
  if (!build || build.commit !== expectedCommit || build.manifestHash !== expectedManifest) {
    throw new Error('Identidade do artefato difere da esperada');
  }
  const changed = [];
  for (const [name, expected] of Object.entries(build.files)) {
    if (!/^[\w./-]+$/.test(name) || name.split('/').some(part => !part || part === '..' || part === '.')) {
      throw new Error('Caminho inválido no manifesto');
    }
    try {
      if (digest(fs.readFileSync(path.join(directory, name))) !== expected) changed.push(name);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      changed.push(name);
    }
  }
  return changed;
}

function publicBuildInfo() {
  const build = readBuildInfo();
  const { version } = require('../../package.json');
  return { version: build?.version ?? version, commit: build?.commit ?? null,
    builtAt: build?.builtAt ?? null, manifestHash: build?.manifestHash ?? null, node: process.version };
}

module.exports = { digest, readBuildInfo, verifyBuild, publicBuildInfo };
