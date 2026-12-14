const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'notag-total-backup-test-'));
process.env.NODE_ENV = 'test';
process.env.DATABASE_PATH = path.join(tempRoot, 'total-backup.sqlite');
process.env.DASHBOARD_SESSION_SECRET = 'segredo-isolado-backup-total';
process.env.DASHBOARD_BASE_URL = 'http://127.0.0.1:3000';
process.env.DISCORD_TOKEN = 'token-isolado-backup-total';
process.env.CLIENT_ID = '1465328470312747181';
process.env.DISCORD_CLIENT_SECRET = 'segredo-oauth-backup-total';

const ids = require('../src/config/ids');
const { getDatabase, transaction } = require('../src/database/connection');
const { migrate } = require('../src/database/migrate');
const { createTotalBackup, reconcileBalances, toCsv } = require('../src/web/totalBackup.service');
const { createRequestHandler } = require('../src/web/server');
const { SESSION_COOKIE, createSession, readSession } = require('../src/web/auth');
const { readZipEntries } = require('../src/utils/zip');

migrate();

test('backup total exporta mais de 5.000 logs, HTML, SQLite, manifesto e hashes', async (t) => {
  const db = getDatabase();
  db.prepare(`
    INSERT INTO users (discord_id, discord_name, albion_name, registration_status)
    VALUES ('backup-member', 'Discord <script>', 'Albion & Hero', 'member')
  `).run();
  db.prepare("INSERT INTO balances (discord_id, balance) VALUES ('backup-member', 5001)").run();

  transaction(() => {
    const insert = db.prepare(`
      INSERT INTO balance_transactions
        (type, user_id, amount, before_balance, after_balance, reason, created_by, idempotency_key)
      VALUES ('backup_test', 'backup-member', 1, ?, ?, 'Linha completa', 'backup-staff', ?)
    `);
    for (let index = 0; index < 5001; index += 1) insert.run(index, index + 1, `backup-test-${index}`);
  })();

  const result = await createTotalBackup({
    db,
    actorId: 'backup-staff',
    now: new Date('2026-12-14T15:30:00.000Z')
  });
  t.after(result.cleanup);
  const archive = fs.readFileSync(result.filePath);
  const entries = readZipEntries(archive);

  assert.equal(result.buffer, undefined);
  assert.equal(result.size, archive.length);
  assert.equal(archive.subarray(0, 2).toString('ascii'), 'PK');
  assert.ok(entries.has('sqlite/notag-snapshot.sqlite'));
  assert.ok(entries.has('csv/transacoes_financeiras.csv'));
  assert.ok(entries.has('csv/tabelas/balance_transactions.csv'));
  assert.ok(entries.has('html/index.html'));
  assert.ok(entries.has('html/membros/backup-member.html'));
  assert.ok(entries.has('manifesto.json'));
  assert.ok(entries.has('SHA256SUMS.txt'));

  const manifest = JSON.parse(entries.get('manifesto.json').toString('utf8'));
  assert.equal(manifest.generatedBy, 'backup-staff');
  assert.equal(manifest.tables.find((item) => item.table === 'balance_transactions').rows, 5001);
  assert.equal(manifest.reconciliation.inconsistent, 0);
  assert.match(entries.get('csv/transacoes_financeiras.csv').toString('utf8'), /"5001"/);
  assert.match(entries.get('html/index.html').toString('utf8'), /Albion &amp; Hero/);
  assert.doesNotMatch(entries.get('html/index.html').toString('utf8'), /<script>/);
  assert.equal(entries.get('sqlite/notag-snapshot.sqlite').subarray(0, 15).toString('ascii'), 'SQLite format 3');
  assert.match(entries.get('SHA256SUMS.txt').toString('utf8'), /sqlite\/notag-snapshot\.sqlite/);
});

test('backup acima de 200 MB termina com heap de 64 MB sem materializar o ZIP em memória', () => {
  const fixture = path.join(__dirname, 'fixtures', 'totalBackupLarge.fixture.js');
  const result = spawnSync(process.execPath, ['--max-old-space-size=64', fixture], {
    cwd: path.join(__dirname, '..'),
    encoding: 'utf8',
    maxBuffer: 1024 * 1024,
    timeout: 120_000
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const report = JSON.parse(result.stdout.trim());
  assert.ok(report.databaseBytes > 100 * 1024 * 1024, JSON.stringify(report));
  assert.ok(report.archiveBytes > 0, JSON.stringify(report));
  assert.equal(report.signature, 'PK');
});

test('reconciliação sinaliza saldo divergente e cadeia financeira quebrada', () => {
  const db = getDatabase();
  db.prepare("UPDATE balances SET balance = 9999 WHERE discord_id = 'backup-member'").run();
  db.prepare("UPDATE balance_transactions SET before_balance = 999 WHERE user_id = 'backup-member' AND id = 2").run();
  const result = reconcileBalances(db);
  const row = result.rows.find((item) => item.discord_id === 'backup-member');

  assert.equal(row.status, 'inconsistente');
  assert.match(row.problemas, /saldo_diferente_ultimo_after/);
  assert.match(row.problemas, /cadeia_quebrada/);
  assert.equal(result.inconsistencies.some((item) => item.discord_id === 'backup-member'), true);
});

test('CSV neutraliza fórmulas sem converter valores financeiros numéricos', () => {
  const csv = toCsv([{ nome: '=HYPERLINK("https://example.invalid")', saldo: -1250 }], ['nome', 'saldo']);
  assert.match(csv, /"'=HYPERLINK/);
  assert.match(csv, /"-1250"/);
});

test('falha parcial remove o diretório temporário do snapshot', async () => {
  const before = new Set(fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('notag-bktotal-')));
  await assert.rejects(
    () => createTotalBackup({ db: { async backup() { throw new Error('falha sintética'); } }, actorId: 'staff' }),
    /falha sintética/
  );
  const leaked = fs.readdirSync(os.tmpdir())
    .filter((name) => name.startsWith('notag-bktotal-'))
    .filter((name) => !before.has(name));
  assert.deepEqual(leaked, []);
});

test('/bktotal exige o dono e CSRF e entrega ZIP sem cache', async (t) => {
  const staffId = 'backup-owner-web';
  const nonOwnerId = 'backup-staff-web';
  const member = { id: staffId, roles: { cache: new Map() } };
  const nonOwner = { id: nonOwnerId, roles: { cache: new Map([[ids.roles.staff, {}]]) } };
  const guild = {
    ownerId: staffId,
    members: {
      cache: new Map([[staffId, member], [nonOwnerId, nonOwner]]),
      async fetch(id) { return this.cache.get(id) || null; }
    }
  };
  const client = { guilds: { cache: new Map([[ids.guildId, guild]]), async fetch() { return guild; } } };
  const server = http.createServer(createRequestHandler(client));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  const anonymous = await fetch(`${base}/bktotal`, { redirect: 'manual' });
  assert.equal(anonymous.status, 302);
  assert.equal(anonymous.headers.get('location'), '/auth/discord?return=bktotal');

  const nonOwnerToken = createSession({ id: nonOwnerId, username: 'Staff sem acesso' }, process.env.DASHBOARD_SESSION_SECRET);
  const forbidden = await fetch(`${base}/bktotal`, { headers: { Cookie: `${SESSION_COOKIE}=${nonOwnerToken}` }, redirect: 'manual' });
  assert.equal(forbidden.status, 302);
  assert.equal(forbidden.headers.get('location'), '/?auth=forbidden');

  const token = createSession({ id: staffId, username: 'Staff Backup' }, process.env.DASHBOARD_SESSION_SECRET);
  const session = readSession(token, process.env.DASHBOARD_SESSION_SECRET);
  const headers = {
    Cookie: `${SESSION_COOKIE}=${token}`,
    Origin: new URL(process.env.DASHBOARD_BASE_URL).origin,
    'Content-Type': 'application/x-www-form-urlencoded'
  };
  const page = await fetch(`${base}/bktotal`, { headers: { Cookie: headers.Cookie } });
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('cache-control'), 'private, no-store, max-age=0');
  assert.match(await page.text(), /Gerar e baixar backup total/);

  const rejected = await fetch(`${base}/api/bktotal`, {
    method: 'POST', headers, body: new URLSearchParams({ csrf: 'invalido' })
  });
  assert.equal(rejected.status, 403);

  const tempBefore = new Set(fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('notag-bktotal-')));
  const response = await fetch(`${base}/api/bktotal`, {
    method: 'POST', headers, body: new URLSearchParams({ csrf: session.csrf })
  });
  const body = Buffer.from(await response.arrayBuffer());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/zip');
  assert.equal(response.headers.get('cache-control'), 'private, no-store, max-age=0');
  assert.match(response.headers.get('content-disposition'), /notag-backup-total-.*\.zip/);
  assert.equal(body.subarray(0, 2).toString('ascii'), 'PK');

  const generatedAudit = getDatabase().prepare("SELECT * FROM audit_logs WHERE type = 'total_backup_generated' AND actor_id = ?").get(staffId);
  assert.ok(generatedAudit);

  let repeated;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    repeated = await fetch(`${base}/api/bktotal`, {
      method: 'POST', headers, body: new URLSearchParams({ csrf: session.csrf })
    });
    if (repeated.status !== 409) break;
    await repeated.arrayBuffer();
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(repeated.status, 200);
  await repeated.arrayBuffer();
  let leaked = [];
  for (let attempt = 0; attempt < 20; attempt += 1) {
    leaked = fs.readdirSync(os.tmpdir())
      .filter((name) => name.startsWith('notag-bktotal-'))
      .filter((name) => !tempBefore.has(name));
    if (!leaked.length) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.deepEqual(leaked, []);
  assert.equal(getDatabase().prepare("SELECT balance FROM balances WHERE discord_id = 'backup-member'").get().balance, 9999);
  assert.equal(getDatabase().prepare("SELECT COUNT(*) AS count FROM balance_transactions WHERE user_id = 'backup-member'").get().count, 5001);
});
