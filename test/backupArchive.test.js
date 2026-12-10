const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { gzipSync } = require('node:zlib');
const { execFile: execFileCallback, execFileSync } = require('node:child_process');
const { promisify } = require('node:util');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'notag-archive-tests-'));
process.env.NODE_ENV = 'production';
process.env.BACKUP_MAX_BYTES = '240000000';
process.env.DATABASE_PATH = path.join(root, 'notag.sqlite');

const { getDatabase } = require('../src/database/connection');
const { migrate } = require('../src/database/migrate');
const { backupDatabase } = require('../src/database/backup');
const { archiveStatus, inspectSnapshot, signReceipt, writeWorkerStatus } = require('../src/database/backupArchive');
const { createBackupAlert } = require('../src/modules/operations/backupAlerts');
const { handle } = require('../scripts/backupArchiveRemote');
const { ageCipher, openDestinations, runArchive } = require('../scripts/runBackupArchive');
const events = require('../src/modules/events/events.service');
const reviews = require('../src/modules/events/events.repository');

const execFile = promisify(execFileCallback);
const db = getDatabase();
migrate();
test.after(() => {
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const staff = '000000000000000001';
const players = ['000000000000000002', '000000000000000003'];
const app = 'notag-hml-fixture';
const dir = path.join(root, 'backups');
const dirs = ['computer', 'removable'].map(name => ({ root: fs.mkdtempSync(path.join(root, name)) }));
const pair = crypto.generateKeyPairSync('ed25519');
const config = { app, scratch: root, receipts: path.join(root, 'receipts.jsonl'), signingKey: pair.privateKey };
const call = (action, args = {}) => handle(dir, { ...args, action, app }, { appId: app, publicKey: pair.publicKey });

function fixtureTransport() {
  return {
    status: () => call('status'), inspect: name => call('inspect', { name }),
    prune: proof => call('prune', { proof }), report: state => call('report', { state }),
    download: async (identity, target) => fs.copyFileSync(path.join(dir, identity.name), target)
  };
}

function fixtureCipher() {
  const age = process.env.NOTAG_TEST_AGE_EXE;
  if (age) {
    const identity = path.join(root, crypto.randomUUID() + '.agekey');
    const keygen = path.join(path.dirname(age), process.platform === 'win32' ? 'age-keygen.exe' : 'age-keygen');
    execFileSync(keygen, ['-o', identity], { stdio: 'pipe' });
    const recipient = execFileSync(keygen, ['-y', identity], { encoding: 'utf8' }).trim();
    return ageCipher({ ageExecutable: age, ageRecipient: recipient, ageIdentity: identity });
  }
  const key = crypto.randomBytes(32);
  return {
    async encrypt(input, output) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([cipher.update(fs.readFileSync(input)), cipher.final()]);
      fs.writeFileSync(output, Buffer.concat([iv, cipher.getAuthTag(), body]));
    },
    async decrypt(input, output) {
      const data = fs.readFileSync(input);
      const cipher = crypto.createDecipheriv('aes-256-gcm', key, data.subarray(0,12));
      cipher.setAuthTag(data.subarray(12,28));
      fs.writeFileSync(output, Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]));
    }
  };
}

function createEvent() {
  const code = 'FIX-' + crypto.randomUUID();
  const id = Number(db.prepare("INSERT INTO events (event_code,title,creator_id,status) VALUES (?,?,?,'pending_payment')")
    .run(code, 'Evento sintético', staff).lastInsertRowid);
  reviews.upsertReview({ eventId: id, lootTotal: 1_800_000, repair: 0, silverBags: 0, taxPercent: 0,
    netLoot: 1_800_000, status: 'pending_approval' });
  for (const player of players) {
    db.prepare("INSERT INTO event_participants (event_id,discord_id,role,payout_amount) VALUES (?,?,'dps',900000)").run(id, player);
  }
  return id;
}

function assertCredits(id, expected) {
  return assert.deepEqual(db.prepare("SELECT user_id, amount FROM balance_transactions WHERE reference_type='event' AND reference_id=? ORDER BY user_id")
    .all(String(id)), expected ? players.map(user_id => ({ user_id, amount: 900_000 })) : []);
}

test('240 MB: recupera espaço em dois ciclos, preserva pontos protegidos e evita duplo crédito com concorrência', async () => {
  db.exec('CREATE TABLE fixture_payload (data BLOB)');
  db.prepare('INSERT INTO fixture_payload VALUES (?)').run(crypto.randomBytes(18_500_000));
  const seed = backupDatabase('fixture');
  const pinned = 'notag-2026-01-01T00-00-00-000Z-before_migration.sqlite.gz';
  fs.copyFileSync(seed, path.join(dir, pinned));
  fs.mkdirSync(path.join(root, 'manual-download'));
  const pinnedManual = path.join(root, 'manual-download', 'manual.sqlite');
  fs.writeFileSync(pinnedManual, 'ponto manual');
  const unknown = path.join(dir, 'original-nao-gerenciado.sqlite');
  fs.writeFileSync(unknown, 'ponto fora da política');
  const pinnedDeploy = 'notag-2026-01-01T00-00-00-002Z-before_deploy.sqlite.gz';
  fs.copyFileSync(seed, path.join(dir, pinnedDeploy));
  for (let day = 2; day <= 10; day++) {
    fs.copyFileSync(seed, path.join(dir, 'notag-2026-01-' + String(day).padStart(2,'0') + 'T00-00-00-000Z-startup.sqlite.gz'));
  }
  const protectedSet = () => fs.readdirSync(dir).filter(name => name.endsWith('.sqlite.gz')).sort().slice(-3);
  const cipher = fixtureCipher();
  const transport = fixtureTransport();
  const resolve = () => dirs;
  const approved = [];
  let blocked;
  function fill() {
    for (let attempts = 0; attempts < 14; attempts++) {
      const id = blocked || createEvent();
      try {
        events.approveEventPayment({ eventId: id, actorId: staff });
        approved.push(id);
        blocked = null;
      } catch (error) {
        assert.equal(error.code, 'BACKUP_BUDGET_EXCEEDED');
        blocked = id;
        assert.equal(reviews.getEvent(id).status, 'pending_payment');
        assert.equal(reviews.getReview(id).status, 'pending_approval');
        assertCredits(id, false);
        return;
      }
    }
    assert.fail('Fixture deveria atingir o limite.');
  }

  fill();
  assert.equal(archiveStatus(dir).paymentsFit, 0);
  const firstThree = protectedSet();
  const candidate = archiveStatus(dir).nextCandidate;

  await assert.rejects(runArchive(config, transport, cipher, () => { throw Error('USB desconectado'); }), /USB desconectado/);
  assert.ok(fs.existsSync(path.join(dir, candidate)));
  const alertMessages = [];
  const alert = createBackupAlert({ dir, enabled: true, send: async payload => alertMessages.push(payload.content) });
  await alert();
  await alert();
  assert.equal(alertMessages.length, 1);
  assert.match(alertMessages[0], /Aprovações estimadas: \*\*0\*\*.*Reconectar/);

  await assert.rejects(runArchive(config, { ...transport, download: async () => { throw Error('Transferência interrompida'); } },
    cipher, resolve), /Transferência interrompida/);
  assert.ok(fs.existsSync(path.join(dir, candidate)));
  await assert.rejects(runArchive(config, transport, { ...cipher, decrypt: async (_file, output) => {
    fs.writeFileSync(output, 'corrompido durante a recuperação');
  } }, resolve), /diverge/);
  assert.ok(fs.existsSync(path.join(dir, candidate)));
  assertCredits(blocked, false);

  // A new worker invocation restores the copies left by the failed invocation before pruning.
  const first = await runArchive(config, fixtureTransport(), cipher, resolve);
  assert.ok(first.removed.length > 1 && first.status.freeBytes >= first.status.targetBytes);
  for (const name of firstThree) assert.ok(fs.existsSync(path.join(dir, name)));

  const retryId = blocked;
  const child = "const s=require('./src/modules/events/events.service');try{s.approveEventPayment({eventId:Number(process.argv[1]),actorId:process.argv[2]});console.log('approved')}catch(e){if(e.code==='SQLITE_BUSY')console.log('busy');else if(/pendente de pagamento/.test(e.message))console.log('already approved');else throw e}";
  const launch = async id => (await execFile(process.execPath, ['-e', child, String(id), staff],
    { cwd: path.resolve(__dirname, '..'), env: process.env, timeout: 120_000 })).stdout.trim();
  let busyRetries = 0;
  async function parallelApprovals(ids) {
    const outcomes = await Promise.all(ids.map(launch));
    for (const [index, outcome] of outcomes.entries()) {
      if (outcome !== 'busy') continue;
      const id = ids[index];
      const status = reviews.getEvent(id).status;
      assert.ok(['approved', 'pending_payment'].includes(status));
      assertCredits(id, status === 'approved');
      outcomes[index] = await launch(id);
      busyRetries++;
    }
    return outcomes;
  }
  const concurrent = await parallelApprovals([retryId, retryId]);
  assert.deepEqual(concurrent.sort(), ['already approved', 'approved']);
  approved.push(retryId);
  blocked = null;
  assertCredits(retryId, true);

  const separate = [createEvent(), createEvent()];
  const simultaneous = await parallelApprovals(separate);
  assert.deepEqual(simultaneous, ['approved', 'approved']);
  approved.push(...separate);

  fill();
  assert.equal(archiveStatus(dir).paymentsFit, 0);
  const secondThree = protectedSet();
  const second = await runArchive(config, fixtureTransport(), cipher, resolve);
  assert.ok(second.removed.length > 1 && second.status.freeBytes >= second.status.targetBytes);
  for (const name of [...secondThree, pinned, pinnedDeploy, path.basename(unknown)]) assert.ok(fs.existsSync(path.join(dir, name)));
  assert.ok(fs.existsSync(pinnedManual));
  events.approveEventPayment({ eventId: blocked, actorId: staff });
  approved.push(blocked);

  for (const id of approved) {
    assertCredits(id, true);
    assert.equal(reviews.getReview(id).status, 'approved');
  }
  const receipts = fs.readFileSync(config.receipts, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(receipts.length, first.removed.length + second.removed.length);
  for (const { receipt } of receipts) {
    assert.equal(receipt.copies.length, 2);
    const file = receipt.identity.name + '.' + receipt.identity.sha256 + '.age';
    for (const d of dirs) assert.ok(fs.existsSync(path.join(d.root, file)));
  }
  console.log(JSON.stringify({ cycles: 2, approvals: approved.length, credits: approved.length * players.length, busyRetries,
    archived: [first.removed.length, second.removed.length], freeAfterArchive: [first.status.freeBytes, second.status.freeBytes] }));
});

test('a política rejeita falso recibo, alterações, três recentes e destinos sem independência', async () => {
  const folder = fs.mkdtempSync(path.join(root, 'guard-'));
  const names = Array.from({length:5}, (_,i) => 'notag-2026-01-0'+(i+1)+'T00-00-00-000Z-startup.sqlite.gz');
  for (const name of names) fs.writeFileSync(path.join(folder,name), 'snapshot');
  const options = { appId: app, publicKey: pair.publicKey };
  fs.writeFileSync(path.join(folder,names[1])+'.sha256','legacy');
  const status = await handle(folder, { action: 'status', app }, options);
  assert.deepEqual(status.candidates, [names[0]]);
  const identity = await inspectSnapshot(folder, names[0]);
  const receipt = { application: app, identity, copies: ['computer','removable'].map(destination =>
    ({ destination, restored: true, cipherSha256:'a'.repeat(64) })), verifiedAt: Date.now() };
  await assert.rejects(handle(folder, {action:'prune',app,proof:{receipt,signature:'bad'}},options), /assinatura/);
  const expired = signReceipt({ ...receipt, verifiedAt: Date.now()-900_000 }, pair.privateKey);
  await assert.rejects(handle(folder, { action: 'prune', app, proof: expired }, options), /expirado/);
  fs.writeFileSync(path.join(folder,names[0]), 'modified');
  await assert.rejects(handle(folder, { action:'prune', app, proof:signReceipt(receipt,pair.privateKey) }, options), /diverge/);
  assert.ok(fs.existsSync(path.join(folder,names[0])));
  for (const name of dirs) fs.writeFileSync(path.join(name.root,'.notag-archive-volume'),'marker');
  const onOneDrive = dirs.map(d=>({directory:d.root,marker:'marker'}));
  assert.throws(() => openDestinations({computer:onOneDrive[0],removable:onOneDrive[1]}), /volumes/);
});

test('a staff recebe alerta se o computador está desligado ou a recuperação falhou', async () => {
  let now = Date.now();
  const folder = fs.mkdtempSync(path.join(root, 'alerts-'));
  const backups = path.join(folder, 'backups');
  fs.mkdirSync(backups);
  for (let i = 1; i <= 4; i++) {
    fs.writeFileSync(path.join(backups,'notag-2026-01-0'+i+'T00-00-00-000Z-startup.sqlite.gz'),'fixture');
  }
  fs.writeFileSync(path.join(backups,'padding'),'');
  fs.truncateSync(path.join(backups,'padding'),151_000_000);
  const messages = [];
  const alert = createBackupAlert({dir:backups,enabled:true,now:()=>now,send:async payload=>messages.push(payload.content)});
  writeWorkerStatus(folder,{at:now,state:'verification_failed'});
  await alert();
  await alert();
  assert.match(messages[0],/89.0 MB.*4.*Revisar o log/);
  now += 16*60_000;
  await alert();
  assert.match(messages[1],/Ligar o computador/);
});

test('exportação criptografa os bytes e uma origem que não abre como SQLite permanece intacta', async () => {
  const folder = fs.mkdtempSync(path.join(root, 'invalid-'));
  const names = Array.from({ length: 4 }, (_, i) => 'notag-2026-01-0' + (i + 1) + 'T00-00-00-000Z-startup.sqlite.gz');
  const blob = gzipSync('Este arquivo não tem um banco SQLite.');
  for (const name of names) fs.writeFileSync(path.join(folder, name), blob);
  const options = { appId: app, publicKey: pair.publicKey };
  const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const identity = await inspectSnapshot(folder, names[0]);
  const { meta, encrypted } = await handle(folder, {
    action: 'chunk', app, identity, offset: 0, bytes: blob.length, publicKey: rsa.publicKey
  }, options);
  assert.notDeepEqual(encrypted, blob);
  const key = crypto.privateDecrypt({ key: rsa.privateKey, oaepHash: 'sha256' }, Buffer.from(meta.key, 'base64'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(meta.iv, 'base64'));
  decipher.setAAD(Buffer.from(names[0] + ':0'));
  decipher.setAuthTag(Buffer.from(meta.tag, 'base64'));
  assert.deepEqual(Buffer.concat([decipher.update(encrypted), decipher.final()]), blob);
  const reports = [];
  await assert.rejects(runArchive(config, {
    status: async () => ({ ...archiveStatus(folder), warning: true, freeBytes: 0, nextCandidate: names[0] }),
    inspect: name => inspectSnapshot(folder, name),
    download: async (item, target) => fs.copyFileSync(path.join(folder, item.name), target),
    prune: () => assert.fail('Banco inválido não pode ser retirado.'),
    report: async state => reports.push(state)
  }, fixtureCipher(), () => dirs), /not a database/i);
  assert.deepEqual(reports, ['verification_failed']);
  assert.deepEqual(fs.readFileSync(path.join(folder, names[0])), blob);
});

test('seleção minimiza o número de retiradas e prefere o menor arquivo suficiente', () => {
  const folder = path.join(fs.mkdtempSync(path.join(root, 'minimum-')), 'backups');
  fs.mkdirSync(folder);
  const names = Array.from({ length: 6 }, (_, i) => 'notag-2026-01-0' + (i + 1) + 'T00-00-00-000Z-startup.sqlite.gz');
  function size(name, bytes) {
    const file = path.join(folder, name);
    fs.closeSync(fs.openSync(file, 'a'));
    fs.truncateSync(file, bytes);
  }
  [12, 9, 10, 12, 12, 12].forEach((mb, i) => size(names[i], mb * 1_000_000));
  size('padding', 75_000_000);
  let status = archiveStatus(folder);
  assert.equal(status.targetBytes - status.freeBytes, 10_000_000);
  assert.equal(status.nextCandidate, names[2]);
  assert.equal(status.warning, false);
  writeWorkerStatus(path.dirname(folder), { at: Date.now(), state: 'verification_failed' });
  assert.equal(archiveStatus(folder).warning, true);
  size('padding', 85_000_000);
  status = archiveStatus(folder);
  assert.equal(status.targetBytes - status.freeBytes, 20_000_000);
  assert.equal(status.nextCandidate, names[0]);
  fs.unlinkSync(path.join(folder, names[0]));
  assert.equal(archiveStatus(folder).nextCandidate, names[1]);
});
