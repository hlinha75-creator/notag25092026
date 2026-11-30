const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { runInNewContext } = require('node:vm');
const Database = require('better-sqlite3');
const ids = require('../src/config/ids');
const { can } = require('../src/config/permissions');
const { pruneBackups } = require('../src/database/backup');
const { parseAlbionEventTime } = require('../src/modules/events/eventReminders.service');
const wizard = require('../src/modules/events/customEventWizard.service');

test('canal de voz do onboarding e permissão de convidado usam a mesma configuração', () => {
  const override = '123456789012345678';
  const reply = spawnSync(process.execPath, ['-p',
    'JSON.stringify(require("./src/config/ids").guestChannelAccess.voice.concat(require("./src/config/ids").channels.guestVoice))'
  ], { cwd: path.resolve(__dirname, '..'), env: { ...process.env, GUEST_VOICE_CHANNEL_ID: override }, encoding: 'utf8' });
  assert.equal(reply.status, 0);
  assert.deepEqual(JSON.parse(reply.stdout), [override, override]);
});

test('horário de aviso preserva segundos e rejeita valores inválidos', () => {
  const now = new Date('2026-11-26T18:00:00Z');
  assert.equal(parseAlbionEventTime('26/11/2026 21:04:05', now).toISOString(), '2026-11-26T21:04:05.000Z');
  assert.equal(parseAlbionEventTime('26/11/2026 21:04:60', now), null);
});

test('CTA mantém seleção por função e reserva a última vaga de DPS para Looter', t => {
  const draft = wizard.createDraft({
    creatorId: 'caller-proof', title: 'CTA', location: 'Bridgewatch', scheduledTime: '26/11/2026 21:00',
    composition: '1,0,0,2', contentType: 'cta'
  });
  const auth = { id: draft.id, creatorId: draft.creatorId };
  t.after(() => wizard.removeDraft(draft.id, draft.creatorId));
  wizard.setCatalog({ ...auth, builds: [
    { key: 'maca_pesada', name: 'Maça Pesada', role: 'tank' },
    { key: 'arco_longo', name: 'Arco Longo', role: 'dps' }
  ] });
  assert.throws(() => wizard.selectBuild({ ...auth, position: 0, buildKey: 'arco_longo' }), /build valida para Tank/);
  const next = wizard.selectBuild({ ...auth, position: 0, buildKey: 'maca_pesada' });
  assert.equal(next.slot.role, 'dps');
  assert.equal(next.complete, false);
  assert.match(draft.slotDefinitions.at(-1).fieldLabel, /Looter/);
});

test('somente identidades válidas recebem permissões do proprietário', () => {
  for (const member of [undefined, null, {}, { guild: {} }]) {
    assert.equal(can(member, 'approvePayment'), false);
  }
  const member = role => ({ id: 'actor', guild: { ownerId: 'owner' }, roles: { cache: new Set([ids.roles[role]]) } });
  assert.equal(can(member('guest'), 'createEvent'), false);
  assert.equal(can(member('caller'), 'createEvent'), true);
  assert.equal(can(member('recruiter'), 'approvePayment'), false);
  assert.equal(can(member('treasurer'), 'approvePayment'), true);
  assert.equal(can({ id: 'owner', guild: { ownerId: 'owner' } }, 'approvePayment'), true);
});

test('retenção de produção preserva pontos diários além das cópias mais recentes', t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'notag-retention-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const now = Date.UTC(2026, 10, 26, 12);
  for (let days = 0; days < 32; days++) {
    for (let hours = 0; hours < 2; hours++) {
      const name = new Date(now - days * 86400000 - hours * 3600000).toISOString().replace(/[:.]/g, '-');
      fs.writeFileSync(path.join(folder, 'notag-' + name + '-fixture.sqlite'), '');
    }
  }
  const result = pruneBackups(folder, { keepDailyDays: 30, now: new Date(now) });
  assert.equal(result.kept, 45);
  assert.equal(result.removed.length, 19);
});

test('ensaio de rollback restaura em cópia, guarda o estado anterior e recusa checksum divergente', t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'notag-rollback-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const target = path.join(folder, 'target.sqlite');
  const backup = path.join(folder, 'backup.sqlite');
  for (const [file, version] of [[target, 2], [backup, 1]]) {
    const db = new Database(file);
    db.exec('PRAGMA user_version=' + version);
    db.close();
  }
  const checksum = createHash('sha256').update(fs.readFileSync(backup)).digest('hex');
  const restore = () => spawnSync(process.execPath, [
    path.resolve(__dirname, '../scripts/restoreDatabase.js'), backup, 'CONFIRMAR', 'BOT_PARADO'
  ], { env: { ...process.env, NODE_ENV: 'test', DATABASE_PATH: target }, encoding: 'utf8' });
  const versionOf = file => {
    const db = new Database(file, { readonly: true, fileMustExist: true });
    try { return db.pragma('user_version', { simple: true }); } finally { db.close(); }
  };
  fs.writeFileSync(backup + '.sha256', '0'.repeat(64));
  assert.notEqual(restore().status, 0);
  assert.equal(versionOf(target), 2);
  fs.writeFileSync(backup + '.sha256', checksum);
  const result = restore();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(versionOf(target), 1);
  const emergency = fs.readdirSync(path.join(folder, 'backups'));
  assert.equal(emergency.length, 1);
  assert.equal(versionOf(path.join(folder, 'backups', emergency[0])), 2);
});

test('startup recupera anúncios ativos e preserva as rotinas periódicas documentadas', async () => {
  const invocations = [];
  let initialJobs;
  let groups;
  const makeService = name => new Proxy({}, {
    get: (_, method) => () => {
      invocations.push(name + ':' + method);
      return Promise.resolve({ checked: 0, deleted: 0, failed: 0, length: 0 });
    }
  });
  class TestClient extends EventEmitter {
    user = { tag: 'fixture' };
    guilds = { cache: new Map() };
    application = { commands: { set: async () => {} } };
    async login(token) {
      assert.equal(token, 'fixture');
      this.emit('clientReady');
    }
  }
  const stubs = {
    'discord.js': { Client: TestClient },
    './config/env': { requireEnv: () => 'fixture', nodeEnv: 'test' },
    './config/ids': { guildId: 'fixture' },
    './commands/definitions': [],
    './modules/voice/voice.service': {
      ...{ markRunningEventsForReview: () => 0, closeOpenVoiceSessionsOnStartup: () => 0, resumeCurrentVoiceSessions: () => 0 },
      handleVoiceStateUpdate: () => {},
      postWeeklyCoreAwardsIfNeeded: makeService('voice').postWeeklyCoreAwardsIfNeeded
    },
    './runtime/taskScheduler': {
      runTasks: tasks => { initialJobs = tasks; },
      scheduleTaskGroups: value => { groups = value; }
    },
    './web/server': { startWebServer: () => ({ close: () => {} }) }
  };
  const source = fs.readFileSync(path.resolve(__dirname, '../src/index.js'), 'utf8');
  runInNewContext(source, {
    require: name => stubs[name] ?? makeService(name.split('/').at(-1)),
    console: { log() {}, error() {}, warn() {} },
    process: new EventEmitter()
  });
  assert.ok(initialJobs && groups);
  const scheduledJobs = groups.flatMap(group => group.tasks);
  for (const job of initialJobs) {
    const scheduled = scheduledJobs.find(item => item.errorMessage === job.errorMessage);
    if (scheduled) assert.equal(job, scheduled, job.errorMessage);
  }
  // Call only the recovered jobs. Discord, SQLite and timers use test doubles.
  const marketplace = initialJobs.find(job => job.errorMessage.includes('marketplace'));
  assert.ok(marketplace);
  await marketplace.run();
  const hourly = groups.filter(group => group.intervalMs === 3600000).flatMap(group => group.tasks);
  for (const name of ['lembrete semanal Albion', 'previa mensal de inatividade', 'jogadores constantes']) {
    const job = hourly.find(task => task.errorMessage.includes(name));
    assert.ok(job, name);
    await job.run();
  }
  assert.ok(invocations.includes('wtb.service:reconcileOrderMessages'));
  assert.ok(invocations.includes('voice:postWeeklyCoreAwardsIfNeeded'));
  assert.equal(groups.find(group => group.tasks.some(job => job.errorMessage.includes('killfeed'))).intervalMs, 30000);
  assert.equal(initialJobs.some(job => job.errorMessage.includes('publicar anuncio Ouro')), false);
});
