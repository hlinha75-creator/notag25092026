const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'notag-retired-features-'));
process.env.NODE_ENV = 'test';
process.env.DATABASE_PATH = path.join(tempRoot, 'retired.sqlite');
process.env.DASHBOARD_SESSION_SECRET = 'fixture-retired-features-sem-credenciais';
process.env.DASHBOARD_BASE_URL = 'http://127.0.0.1:8080';

const commands = require('../src/commands/definitions');
const { migrate } = require('../src/database/migrate');
const { createRequestHandler } = require('../src/web/server');

migrate();

const removedModules = [
  'src/modules/albion/dailyPveRanking.service.js',
  'src/modules/albion/weekly.service.js',
  'src/modules/giveaways/giveaways.service.js',
  'src/modules/giveaways/giveaways.repository.js',
  'src/modules/giveaways/constantPlayersRaffle.service.js',
  'src/modules/giveaways/massRaffle.service.js',
  'src/modules/idleGame/idleGame.service.js',
  'src/modules/idleGame/idleGame.repository.js',
  'src/modules/operations/hideoutDefense.service.js',
  'src/modules/members/memberPanel.service.js',
  'src/web/regear.service.js',
  'src/web/public/regear.html',
  'src/web/public/sorteio240926.html'
];

test('comandos e painéis operacionais permanecem e os recursos retirados não voltam ao catálogo', () => {
  const names = commands.map((command) => command.name);
  assert.ok(names.includes('setup'));
  assert.ok(names.includes('saldo'));
  assert.ok(names.includes('registro'));
  assert.equal(names.includes('give'), false);
  assert.equal(names.includes('publicar_rank'), false);
  const root = path.join(__dirname, '..');
  const index = fs.readFileSync(path.join(root, 'src/index.js'), 'utf8');
  assert.equal(index.includes('dailyPveRanking'), false);
  assert.equal(index.includes('giveaways'), false);
  assert.equal(index.includes('constantPlayersRaffle'), false);
  assert.equal(index.includes('hideoutDefense'), false);
  assert.equal(index.includes('idleGame'), false);
  for (const relative of removedModules) {
    assert.equal(fs.existsSync(path.join(root, relative)), false, relative);
  }
});

test('rotas retiradas respondem 410 em GET e POST, inclusive na repetição', async () => {
  const server = http.createServer(createRequestHandler({}));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const paths = ['/regear', '/api/regear', '/api/regear/status', '/sorteio', '/sorteio240926', '/api/public/rankings', '/api/sorteio'];
  try {
    for (const route of paths) {
      const first = await fetch(base + route);
      const second = await fetch(base + route, { method: 'POST' });
      assert.equal(first.status, 410, route);
      assert.equal(second.status, 410, route);
      const body = await first.json();
      assert.match(body.error, /desligado/);
    }
    const home = await fetch(base + '/');
    assert.equal(home.status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
