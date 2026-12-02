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

test.after(() => {
  getDatabase().close();
  rmSync(directory, { recursive: true, force: true });
});

test('disparos simultâneos de backup diário enviam apenas um CSV e registram seu envio', async t => {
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


test('backup diario respeita as 24 horas do SQLite em UTC no fuso de São Paulo', async t => {
  migrate();
  const tz = process.env.TZ;
  process.env.TZ = 'America/Sao_Paulo';
  t.after(() => {
    if (tz == null) delete process.env.TZ;
    else process.env.TZ = tz;
  });
  const clock = t.mock.timers;
  clock.enable({ apis: ['Date'], now: new Date('2026-12-02T13:16:14Z') });
  const db = getDatabase();
  db.prepare("DELETE FROM balance_csv_backups WHERE trigger_type = 'daily'").run();
  db.prepare(`INSERT INTO balance_csv_backups
    (backup_key, trigger_type, status, sent_at)
    VALUES ('daily:2026-12-01', 'daily', 'sent', '2026-12-01 13:16:15')`).run();
  let sends = 0;
  const client = { channels: { fetch: async () => ({
    id: 'archive', isTextBased: () => true,
    async send() { sends++; return { id: 'daily-message' }; }
  }) } };
  assert.equal(await postDailyBackupIfNeeded(client), null);
  assert.equal(sends, 0);
  clock.setTime(Date.parse('2026-12-02T13:16:15Z'));
  assert.equal((await postDailyBackupIfNeeded(client))?.id, 'daily-message');
  assert.equal(await postDailyBackupIfNeeded(client), null);
  assert.equal(sends, 1);
});
