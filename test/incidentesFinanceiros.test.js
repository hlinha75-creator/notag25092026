const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const test = require('node:test');
const { randomUUID } = require('node:crypto');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'notag-incident-'));
process.env.DATABASE_PATH = path.join(directory, 'fixture.sqlite');
process.env.DASHBOARD_SESSION_SECRET = 'segredo-sintetico-financeiro';
const env = require('../src/config/env');
const ids = require('../src/config/ids');
const { getDatabase } = require('../src/database/connection');
const { migrate } = require('../src/database/migrate');
const finance = require('../src/modules/finance/finance.service');
const repo = require('../src/modules/finance/finance.repository');
const events = require('../src/modules/events/events.service');
const eventsRepo = require('../src/modules/events/events.repository');
const balanceBackup = require('../src/modules/csv/balanceBackup.service');
const { handleInteraction } = require('../src/interactions/router');
const { handleModal } = require('../src/interactions/modals');
const { createRequestHandler } = require('../src/web/server');
const { createSession, readSession, SESSION_COOKIE } = require('../src/web/auth');

const db = getDatabase();
migrate();
test.after(() => { db.close(); fs.rmSync(directory, { recursive: true, force: true }); });

const staffId = '123456789012345678';
const member = { id: staffId, roles: { cache: new Map([[ids.roles.staff, {}]]) } };
const discord = { users: { fetch: async () => ({ send: async () => {} }) }, channels: { fetch: async () => null } };

function ledger(userId) {
  return db.prepare('SELECT type, amount, reason, created_by, before_balance, after_balance FROM balance_transactions WHERE user_id = ? ORDER BY id').all(userId);
}

test('débito confirmado no modal cruza zero e o retry preserva um único lançamento com autor e motivo', async () => {
  const userId = '223456789012345678';
  repo.setBalance({ userId, amount: 1_000_000 });
  const values = { userId, amount: '3m', reason: 'Ajuste de teste', confirmation: '' };
  const modal = () => ({
    customId: 'admin:remove_balance_modal', id: '323456789012345678', user: { id: staffId }, member,
    client: discord, deferReply: async () => {}, editReply: async (payload) => payload,
    fields: { getTextInputValue: name => values[name] }
  });
  assert.match((await handleModal(modal())).content, /CONFIRMAR/);
  assert.equal(ledger(userId).length, 0);
  values.confirmation = 'CONFIRMAR';
  await handleModal(modal());
  await assert.rejects(handleModal(modal()), { code: 'FINANCE_ALREADY_APPLIED' });
  assert.deepEqual(ledger(userId), [{
    type: 'manual_remove', amount: -3_000_000, reason: values.reason, created_by: staffId,
    before_balance: 1_000_000, after_balance: -2_000_000
  }]);
  assert.equal(db.prepare("SELECT count(*) n FROM audit_logs WHERE type='balance_manual_remove' AND target_id=?").get(userId).n, 1);
});

test('endpoint da staff confirma negativo, rejeita acesso e origem indevidos e protege retry com o mesmo ID', async (t) => {
  const userId = '423456789012345678';
  const unprivileged = { id: '523456789012345678', roles: { cache: new Map() } };
  repo.setBalance({ userId, amount: 1_000_000 });
  const guild = { ownerId: 'another', members: { cache: new Map([[member.id, member], [unprivileged.id, unprivileged], [userId, { id: userId }]]), fetch: async () => { throw Object.assign(new Error('Fixture sem membro'), { code: 10007 }); } }};
  const client = { guilds: { cache: new Map([[ids.guildId, guild]]) } };
  const server = http.createServer(createRequestHandler(client));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port + '/api/staff/balance-debits';
  const form = { userId, amount: '3000000', reason: 'Ajuste web', confirmation: '', requestId: randomUUID() };
  function send(actor, options = {}) {
    const token = createSession({ id: actor.id, username: 'Fixture' }, env.dashboardSessionSecret);
    const session = readSession(token, env.dashboardSessionSecret);
    const headers = { Cookie: SESSION_COOKIE+'='+token, Origin: new URL(env.dashboardBaseUrl).origin, 'Content-Type': 'application/x-www-form-urlencoded', ...options.headers };
    return fetch(url, { method: 'POST', headers, body: new URLSearchParams({ ...form, csrf: session.csrf, ...options.body }) });
  }
  assert.equal((await send(unprivileged)).status, 403);
  assert.equal((await send(member, { headers: { Origin: 'https://invalid.example' } })).status, 403);
  assert.equal((await send(member, { body: { csrf: 'invalid' } })).status, 403);
  assert.equal((await send(member, { body: { userId: '923456789012345678' } })).status, 404);
  assert.equal((await send(member)).status, 400);
  assert.equal(ledger(userId).length, 0);
  form.confirmation = 'CONFIRMAR';
  const results = await Promise.all([send(member), send(member)]);
  assert.deepEqual(results.map(x => x.status).sort(), [200, 409]);
  assert.equal(repo.getBalance(userId), -2_000_000);
  assert.equal(ledger(userId).length, 1);
  assert.equal(ledger(userId)[0].created_by, staffId);
  assert.equal(ledger(userId)[0].reason, form.reason);
  assert.equal(ledger(userId)[0].before_balance, 1_000_000);
  assert.equal(ledger(userId)[0].after_balance, -2_000_000);
});

test('créditos reduzem, quitam e ultrapassam a dívida, mantendo bloqueio de saque insuficiente', () => {
  const userId = '623456789012345678';
  finance.applyManualDebit({ userId, amount: 2_000_000, reason: 'Fixture', actorId: staffId, referenceType: 'admin_panel', referenceId: 'opening', allowNegative: true });
  function loot(amount, referenceId) {
    return finance.applyBalanceTransaction({ type: 'event_payout', userId, amount, reason: 'Loot', referenceType: 'event', referenceId, createdBy: staffId });
  }
  assert.equal(loot(750_000, '1').afterBalance, -1_250_000);
  assert.throws(() => finance.requestWithdraw({ userId, amount: 1 }), /Saldo insuficiente/);
  assert.equal(loot(1_250_000, '2').afterBalance, 0);
  finance.applyManualDebit({ userId, amount: 2_000_000, reason: 'Fixture', actorId: staffId, referenceType: 'admin_panel', referenceId: 'second', allowNegative: true });
  assert.equal(loot(3_000_000, '3').afterBalance, 1_000_000);
  assert.throws(() => loot(3_000_000, '3'), { code: 'FINANCE_ALREADY_APPLIED' });
  assert.throws(() => finance.requestWithdraw({ userId, amount: 1_000_001 }), /Saldo insuficiente/);
  assert.ok(finance.requestWithdraw({ userId, amount: 1_000_000 }).lastInsertRowid);
});

test('saque confirma a interação antes da cópia, reporta teto, e o retry debita só uma vez', async (t) => {
  const userId = '723456789012345678';
  repo.setBalance({ userId, amount: 1_500_927 });
  const { lastInsertRowid: requestId } = finance.requestWithdraw({ userId, amount: 1_500_000 });
  const previousMode = env.nodeEnv;
  const previousCap = process.env.BACKUP_MAX_BYTES;
  t.after(() => {
    env.nodeEnv = previousMode;
    if (previousCap === undefined) delete process.env.BACKUP_MAX_BYTES;
    else process.env.BACKUP_MAX_BYTES = previousCap;
  });
  env.nodeEnv = 'production';
  process.env.BACKUP_MAX_BYTES = '100';
  const logged = t.mock.method(console, 'error', () => {});
  const steps = [];
  const call = () => {
    const i = {
      customId: 'finance:pay_withdraw:'+requestId, channelId: 'staff-channel', user: { id: staffId }, member,
      client: discord, isChatInputCommand: () => false, isButton: () => true,
      message: { id: 'staff-message', edit: async payload => { steps.push(payload.content); }},
      deferReply: async () => { steps.push('deferred'); i.deferred = true; },
      editReply: async payload => { steps.push(payload.content); }
    };
    return handleInteraction(i);
  };
  await call();
  assert.equal(steps[0], 'deferred');
  assert.match(steps[1], /Orçamento de backups excedido/);
  assert.ok(logged.mock.calls.some(x => x.arguments[1]?.code === 'BACKUP_BUDGET_EXCEEDED'));
  assert.equal(repo.getWithdrawRequest(requestId).status, 'requested');
  assert.equal(ledger(userId).length, 0);
  process.env.BACKUP_MAX_BYTES = '240000000';
  await call();
  const backupCount = fs.readdirSync(path.join(directory,'backups')).length;
  await call();
  assert.equal(fs.readdirSync(path.join(directory,'backups')).length, backupCount);
  assert.ok(steps.some(x => x?.includes('Pago direto:')));
  assert.equal(repo.getWithdrawRequest(requestId).reviewed_by, null);
  assert.equal(repo.getWithdrawRequest(requestId).paid_by, staffId);
  assert.equal(repo.getBalance(userId), 927);
  assert.equal(ledger(userId).length, 1);
});

test('botão de aprovação confirma antes do backup e o retry credita cada participante uma vez', async (t) => {
  const participants = [
    ['823456789012345678', 3_000_000],
    ['923456789012345678', 1_500_000]
  ];
  const previousMode = env.nodeEnv;
  const previousCap = process.env.BACKUP_MAX_BYTES;
  t.after(() => {
    env.nodeEnv = previousMode;
    if (previousCap === undefined) delete process.env.BACKUP_MAX_BYTES;
    else process.env.BACKUP_MAX_BYTES = previousCap;
  });
  env.nodeEnv = 'production';
  process.env.BACKUP_MAX_BYTES = '100';
  const inserted = db.prepare("INSERT INTO events (event_code,title,creator_id,status) VALUES ('EVT-FIXTURE','Fixture',?,'pending_payment')").run(staffId);
  const eventId = Number(inserted.lastInsertRowid);
  eventsRepo.upsertReview({ eventId, lootTotal: 4_500_000, repair: 0, silverBags: 0, taxPercent: 0, netLoot: 4_500_000, status: 'pending_approval' });
  const insertParticipant = db.prepare("INSERT INTO event_participants (event_id,discord_id,role,payout_amount) VALUES (?,?,'dps',?)");
  for (const [userId, amount] of participants) insertParticipant.run(eventId, userId, amount);

  t.mock.method(events, 'syncEventWorkflowMessages', async () => {});
  t.mock.method(events, 'grantRaidAvalonRewards', async () => ({}));
  t.mock.method(events, 'scheduleReviewChannelDeletion', async () => {});
  t.mock.method(balanceBackup, 'postEventBalanceBackup', async () => {});
  const logged = t.mock.method(console, 'warn', () => {});
  const steps = [];
  const files = () => fs.readdirSync(path.join(directory, 'backups')).sort();
  const before = files();
  const call = ({ expired = false } = {}) => {
    const interaction = {
      customId: 'event:approve:' + eventId, user: { id: staffId }, member, client: discord,
      isChatInputCommand: () => false, isButton: () => true,
      message: { id: 'finance-event-message', edit: async () => {} },
      deferReply: async () => {
        steps.push('deferred');
        if (expired) throw Object.assign(new Error('Unknown interaction'), { code: 10062 });
        interaction.deferred = true;
        if (steps.length === 2) assert.equal(eventsRepo.getReview(eventId).finance_message_id, null);
      },
      editReply: async payload => { steps.push(payload.content); }
    };
    return handleInteraction(interaction);
  };

  await call({ expired: true });
  assert.deepEqual(steps, ['deferred']);
  assert.equal(eventsRepo.getReview(eventId).finance_message_id, null);
  await call();
  assert.equal(steps[1], 'deferred');
  assert.match(steps[2], /Orçamento de backups excedido.*evento continua pendente.*saldos não foram creditados/);
  assert.ok(logged.mock.calls.some(x => x.arguments[1]?.code === 'BACKUP_BUDGET_EXCEEDED'));
  assert.deepEqual(files(), before);
  assert.equal(eventsRepo.getEvent(eventId).status, 'pending_payment');
  assert.equal(eventsRepo.getReview(eventId).status, 'pending_approval');
  assert.equal(eventsRepo.getReview(eventId).approved_by, null);
  for (const [userId] of participants) {
    assert.equal(ledger(userId).length, 0);
    assert.equal(repo.getBalance(userId), 0);
  }

  process.env.BACKUP_MAX_BYTES = '240000000';
  await call();
  assert.match(steps.at(-1), /Pagamento aprovado e saldos depositados/);
  assert.equal(eventsRepo.getEvent(eventId).status, 'approved');
  assert.equal(eventsRepo.getReview(eventId).approved_by, staffId);
  const afterPayment = files();
  assert.equal(afterPayment.length, before.length + 1);
  await call();
  assert.match(steps.at(-1), /nao esta pendente de pagamento/);
  assert.deepEqual(files(), afterPayment);
  for (const [userId, amount] of participants) {
    assert.deepEqual(ledger(userId).map(row => [row.type, row.amount]), [['event_payout', amount]]);
    assert.equal(repo.getBalance(userId), amount);
  }
});
