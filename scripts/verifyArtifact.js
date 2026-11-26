const path = require('node:path');
const { verifyBuild } = require('../src/runtime/buildInfo');
const [directory, commit, manifest] = process.argv.slice(2);
if (!directory || !commit || !manifest) throw new Error('Informe diretório, commit e SHA-256 de BUILD_INFO');
const differences = verifyBuild(path.resolve(directory), commit, manifest);
if (differences.length) {
  console.error(JSON.stringify({ changed: differences }));
  process.exitCode = 1;
} else {
  console.log('Identidade e arquivos do manifesto verificados.');
}
