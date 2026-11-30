const assert = require('node:assert/strict');
const { mkdtempSync, readFileSync, writeFileSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { digest, verifyBuild } = require('../src/runtime/buildInfo');
const { configurationProblems } = require('../src/config/validate');

test('detecta patch manual mesmo quando o commit declarado permanece igual', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'notag-release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const commit = 'a'.repeat(40);
  const file = path.join(dir, 'application.js');
  writeFileSync(file, 'original');
  const manifest = JSON.stringify({ commit, version: '1.0.0', builtAt: '2026-11-26T00:00:00Z',
    files: { 'application.js': digest('original') } });
  writeFileSync(path.join(dir, 'BUILD_INFO.json'), manifest);
  assert.deepEqual(verifyBuild(dir, commit, digest(manifest)), []);
  writeFileSync(file, 'hotfix');
  assert.deepEqual(verifyBuild(dir, commit, digest(manifest)), ['application.js']);
  assert.throws(() => verifyBuild(dir, 'b'.repeat(40), digest(manifest)), /Identidade/);
});

test('validação denuncia Node 20 e configuração inválida sem devolver valores', () => {
  const values = {
    NODE_ENV: 'production', DISCORD_TOKEN: 'sentinela', DISCORD_CLIENT_SECRET: 'fixture',
    DASHBOARD_SESSION_SECRET: 'fixture', DATABASE_PATH: './data/test.sqlite',
    CLIENT_ID: '123456789012345678', GUILD_ID: '123456789012345679',
    DASHBOARD_BASE_URL: 'https://example.test'
  };
  assert.deepEqual(configurationProblems(values, '22.12.0'), []);
  assert.deepEqual(configurationProblems({ ...values, PORT: '70000', DASHBOARD_BASE_URL: 'http://example.test' }, '20.20.2'),
    ['PORT/DASHBOARD_PORT inválido', 'DASHBOARD_BASE_URL inválida', 'Node.js requer >=22.12.0']);
});

test('configuração Discloud usa o seletor documentado e mantém a exigência de Node 22 no pacote', () => {
  const config = readFileSync(path.join(__dirname, '..', 'discloud.config'), 'utf8');
  assert.deepEqual(config.match(/^VERSION=.*$/gm), ['VERSION=latest']);
  assert.equal(require('../package.json').engines.node, '>=22.12.0');
});
