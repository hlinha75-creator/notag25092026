const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { handleCommand } = require('../src/commands/handlers');
const commands = require('../src/commands/definitions');
const seasonPoints = require('../src/modules/albion/seasonPoints.service');

function snapshotForTest(t, source) {
  const read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (file, ...options) => {
    if (typeof file !== 'string' || path.basename(file) !== 'snapshot-final.json') return read(file, ...options);
    if (source instanceof Error) throw source;
    return JSON.stringify(source);
  });
  seasonPoints.resetSnapshotCache();
  t.after(() => seasonPoints.resetSnapshotCache());
}

async function runSeasonAction(action) {
  let reply;
  await handleCommand({
    commandName: 'temporada',
    options: { getSubcommand: () => action, getInteger: () => 3 },
    reply: async (payload) => { reply = payload; }
  });
  return reply;
}

test('artefato entrega ranking válido com data do arquivo histórico', async () => {
  const ranking = seasonPoints.calculateSeasonRanking();
  assert.equal(ranking.available, true);
  assert.equal(ranking.capturedAt, '2026-08-29');
  assert.ok(ranking.rows.length > 0);
  const reply = await runSeasonAction('ranking');
  const embed = reply.embeds[0].toJSON();
  assert.match(embed.title, /Temporada 33/);
  assert.match(embed.description, /Arquivo histórico.*29\/08\/2026/u);
});

test('arquivo ausente é distinto de captura inválida e o comando responde sem ranking', async (t) => {
  snapshotForTest(t, Object.assign(new Error('ausente'), { code: 'ENOENT' }));
  const ranking = seasonPoints.calculateSeasonRanking();
  assert.equal(ranking.unavailableReason, 'missing');
  assert.equal(ranking.capturedAt, null);
  assert.deepEqual(ranking.rows, []);
  assert.match((await runSeasonAction('ranking')).content, /indisponível/u);
});

const oldSnapshot = {
  season: 33, snapshotLabel: 'Captura de teste', capturedAt: '2020-01-02',
  officialGuildPoints: 1, categories: [{ name: 'Guild Challenge', totalAmount: 1, seasonPoints: 1, rows: [{ player: 'Fixture', amount: 1 }] }]
};

for (const [name, source] of [
  ['sem data', { ...oldSnapshot, capturedAt: undefined }],
  ['com data impossível', { ...oldSnapshot, capturedAt: '2020-02-30' }],
  ['com metadados de outra temporada', { ...oldSnapshot, season: 34 }],
  ['com pontuação incompleta', { ...oldSnapshot, categories: [{ ...oldSnapshot.categories[0], seasonPoints: undefined }] }]
]) {
  test('arquivo ' + name + ' não fornece dados parciais como ranking', async (t) => {
    snapshotForTest(t, source);
    const ranking = seasonPoints.calculateSeasonRanking();
    assert.equal(ranking.unavailableReason, 'invalid');
    assert.deepEqual(ranking.rows, []);
    assert.match((await runSeasonAction('ranking')).content, /indisponível/u);
  });
}

test('captura antiga fica identificada com sua própria data e o comando de publicação não existe', async (t) => {
  snapshotForTest(t, oldSnapshot);
  const reply = await runSeasonAction('ranking');
  assert.match(reply.embeds[0].toJSON().description, /Arquivo histórico.*02\/01\/2020/u);
  const definition = commands.find(({ name }) => name === 'temporada');
  assert.deepEqual(definition.options.map(({ name }) => name), ['pontos', 'ranking']);
  assert.match((await runSeasonAction('publicar')).content, /indisponível/u);
});
