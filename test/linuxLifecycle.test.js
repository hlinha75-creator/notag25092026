const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { fork } = require('node:child_process');
const Database = require('better-sqlite3');

const nativeSignal = process.platform !== 'win32';
test(`Reinicia com ${nativeSignal ? 'SIGTERM real' : 'handler SIGTERM simulado'}, preserva dados e cria snapshot só antes de migrar`, {
  timeout: 20000
}, async t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'notag-linux-'));
  const Opus = require('opusscript');
  const opus = new Opus(48000, 2, Opus.Application.AUDIO);
  try { assert.ok(opus.encode(Buffer.alloc(960 * 2 * 2), 960).length); } finally { opus.delete(); }
  assert.match(require('@discordjs/voice').generateDependencyReport(), /@snazzah\/davey: [\d.]+/);
  const target = path.join(folder, 'fixture.sqlite');
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  let child;
  t.after(() => child?.kill());
  async function cycle() {
    child = fork(path.join(__dirname, 'linux/runtime-fixture.cjs'), [], {
      cwd: folder,
      env: { NODE_ENV: 'test', DATABASE_PATH: target, DISCORD_TOKEN: 'notag-linux-fixture',
        DASHBOARD_HOST: '127.0.0.1', DASHBOARD_PORT: '0', PATH: process.env.PATH },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc']
    });
    const exit = once(child, 'exit');
    const { port } = await Promise.race([
      once(child, 'message').then(([value]) => value),
      exit.then(() => { throw new Error('Bot de teste terminou antes de ouvir'); })
    ]);
    const response = await fetch('http://127.0.0.1:' + port + '/health');
    assert.equal(response.status, 503);
    const health = await response.json();
    assert.equal(health.discord, 'not_ready');
    assert.equal(health.database, 'ready');
    if (nativeSignal) child.kill('SIGTERM');
    else child.send('shutdown');
    assert.deepEqual(await exit, [0, null]);
    child = null;
  }
  await cycle();
  const backups = path.join(folder, 'backups');
  const snapshots = fs.readdirSync(backups);
  assert.equal(snapshots.length, 1);
  assert.match(snapshots[0], /-before_migration\.sqlite$/);
  const snapshotPath = path.join(backups, snapshots[0]);
  const snapshotBytes = fs.readFileSync(snapshotPath);
  const db = new Database(target);
  db.exec('CREATE TABLE restart_fixture (value TEXT); INSERT INTO restart_fixture VALUES (\'persistiu\')');
  db.close();
  await cycle();
  const reopened = new Database(target, { readonly: true });
  try {
    assert.equal(reopened.prepare('SELECT value FROM restart_fixture').pluck().get(), 'persistiu');
    assert.equal(reopened.pragma('integrity_check', { simple: true }), 'ok');
  } finally {
    reopened.close();
  }
  assert.deepEqual(fs.readdirSync(backups), snapshots);
  assert.deepEqual(fs.readFileSync(snapshotPath), snapshotBytes);
  const recovery = path.join(folder, 'recovered.sqlite');
  fs.copyFileSync(snapshotPath, recovery);
  const restored = new Database(recovery, { readonly: true, fileMustExist: true });
  try {
    assert.equal(restored.prepare('SELECT COUNT(*) FROM schema_migrations').pluck().get(), 0);
    assert.equal(restored.pragma('integrity_check', { simple: true }), 'ok');
    assert.deepEqual(restored.pragma('foreign_key_check'), []);
  } finally {
    restored.close();
  }
});
