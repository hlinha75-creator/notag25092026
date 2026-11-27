const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const directory = mkdtempSync(path.join(os.tmpdir(), 'notag-balance-backup-'));
process.env.DATABASE_PATH = path.join(directory, 'fixture.sqlite');
const { getDatabase } = require('../src/database/connection');
const { migrate } = require('../src/database/migrate');
const { postDailyBackupIfNeeded, postEventBalanceBackup } = require('../src/modules/csv/balanceBackup.service');

test('disparos simultâneos de backup diário enviam apenas um CSV e registram seu envio', async t => {
  t.after(() => {
    getDatabase().close();
    rmSync(directory, { recursive: true, force: true });
  });
  migrate();
  let sends = 0;
  const channel = {
    id: 'archive',
    isTextBased: () => true,
    async send({ files }) {
      assert.equal(files.length, 1);
      sends++;
      return { id: 'message' };
    }
  };
  const client = { channels: { fetch: async () => channel } };
  await Promise.all([postDailyBackupIfNeeded(client), postDailyBackupIfNeeded(client)]);
  assert.equal(sends, 1);
  assert.deepEqual(getDatabase().prepare('SELECT status, message_id FROM balance_csv_backups').all(), [
    { status: 'sent', message_id: 'message' }
  ]);
  assert.equal(await postDailyBackupIfNeeded(client), null);
  assert.equal(sends, 1);

  const restarted = spawnSync(process.execPath, ['-e', `
    const { postDailyBackupIfNeeded } = require('./src/modules/csv/balanceBackup.service');
    let fetches = 0;
    postDailyBackupIfNeeded({ channels: { fetch: async () => { fetches++; } } })
      .then(result => { if (result !== null || fetches !== 0) process.exitCode = 1; });
  `], { cwd: path.resolve(__dirname, '..'), encoding: 'utf8', timeout: 10000 });
  assert.equal(restarted.status, 0, restarted.error?.message || restarted.stderr);

  // A falha de envio libera a chave e a próxima tentativa preserva o mesmo registro.
  const transportError = new Error('fixture indisponível');
  const logger = t.mock.method(console, 'error', () => {});
  const failingClient = { channels: { fetch: async () => { throw transportError; } } };
  assert.equal(await postEventBalanceBackup(failingClient, 10), null);
  assert.equal(logger.mock.calls[0].arguments[1], transportError);
  const eventBackup = getDatabase().prepare('SELECT status FROM balance_csv_backups WHERE backup_key = ?');
  assert.equal(eventBackup.pluck().get('event:10'), 'failed');
  assert.equal((await postEventBalanceBackup(client, 10)).id, 'message');
  assert.equal(eventBackup.get('event:10'), 'sent');
});
