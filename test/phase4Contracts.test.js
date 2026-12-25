const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'notag-contracts-'));
process.env.DATABASE_PATH = path.join(directory, 'fixture.sqlite');
const { getDatabase } = require('../src/database/connection');
const { migrate } = require('../src/database/migrate');
const repo = require('../src/modules/finance/finance.repository');
const portal = require('../src/web/portal-finance.service');
const events = require('../src/modules/events/events.service');
const eventRepo = require('../src/modules/events/events.repository');
const { createRequestHandler } = require('../src/web/server');
const { previewPveFame } = require('../src/modules/albion/fame.service');
const { previewOperationalData } = require('../src/modules/albion/operationalData.service');
const { parseCsv } = require('../src/utils/csv');

migrate();
test.after(() => {
  getDatabase().close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test('saque do portal preserva autorização, efeitos Discord e auditoria sem debitar saldo', async () => {
  const userId = 'portal-contract';
  repo.setBalance({ userId, amount: 1000000 });
  const notices = [];
  const message = { id: 'notice', channelId: 'finance-test', edit: async (payload) => notices.push(payload) };
  const channel = { isTextBased: () => true, messages: { fetch: async () => message }, send: async (payload) => {
    notices.push(payload);
    return message;
  } };
  const client = { channels: { fetch: async () => channel } };
  const result = await portal.requestPortalWithdraw(client, { discordId: userId, rawAmount: '850k', note: '  motivo   teste ' });
  const requestId = result.request.id;
  assert.equal(result.staffNotified, true);
  assert.equal(result.request.amount, 850000);
  assert.equal(result.request.note, 'motivo teste');
  await assert.rejects(portal.editPortalWithdraw(client, { discordId: 'other', requestId, rawAmount: '500k' }), { statusCode: 404 });
  const edited = await portal.editPortalWithdraw(client, { discordId: userId, requestId, rawAmount: '500k' });
  assert.equal(edited.request.amount, 500000);
  assert.equal((await portal.cancelPortalWithdraw(client, { discordId: userId, requestId })).request.status, 'cancelled');
  assert.equal(repo.getBalance(userId), 1000000);
  assert.deepEqual(notices.map((payload) => payload.components.length), [1, 1, 0]);
  assert.deepEqual(getDatabase().prepare('SELECT type FROM audit_logs WHERE target_id = ? ORDER BY id').pluck().all(userId), [
    'withdraw_requested', 'withdraw_edited_by_requester', 'withdraw_cancelled_by_requester'
  ]);
});

test('republicar evento edita a mensagem recuperada e mantém sua referência', async () => {
  const event = eventRepo.createEvent({
    creatorId: 'event-contract', title: 'Evento de teste', description: null, location: null,
    scheduledTime: null, tankSlots: 1, healerSlots: 1, supportSlots: 0, dpsSlots: 1
  });
  const edited = [];
  const message = {
    id: 'existing-message', components: [{ components: [{ customId: 'event:join:' + event.id }] }],
    edit: async (payload) => edited.push(payload)
  };
  const channel = {
    id: 'channel-contract', messages: { fetch: async () => new Map([[message.id, message]]) },
    send: async () => assert.fail('republicação criou uma mensagem duplicada')
  };
  const result = await events.syncEventPublication({ channels: { fetch: async () => channel } }, event.id, {
    channelId: channel.id, content: 'Publicação de teste'
  });
  assert.equal(result, message);
  assert.equal(edited[0].content, 'Publicação de teste');
  assert.equal(eventRepo.getEvent(event.id).message_id, message.id);
  assert.equal(eventRepo.getEvent(event.id).message_channel_id, channel.id);
});

test('página pública mantém cache, cabeçalhos e navegação', async (t) => {
  const server = http.createServer(createRequestHandler({}));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'public, max-age=300');
  assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(response.headers.get('x-frame-options'), 'DENY');
  assert.equal((await response.text()).match(/data-notag-site-nav/g)?.length, 1);
});

test('importações mantêm aspas, separadores, quebras de linha e normalização de Albion', () => {
  const fame = previewPveFame('\uFEFFJôgador;PvE\r\n" Ás;d""Ouro ";850\r\n');
  assert.deepEqual(fame.rows, [{ albionName: 'Ás;d"Ouro', albionKey: 'asdouro', pveFame: 850 }]);
  const food = previewOperationalData('Jôgador\tValor\tCargo\n"Ás\tOuro"\t800\t"Cargo\nExtra"\n', { kind: 'food' });
  assert.equal(food.rows[0].albionKey, 'asouro');
  assert.equal(food.rows[0].guildRole, 'Cargo\nExtra');
  assert.equal(food.rows[0].amount, 800);
  assert.deepEqual(parseCsv(' A ,B\r\n"x,y","z""w"\r\n\r\n'), [{ A: 'x,y', B: 'z"w' }]);
});

test('migrações agrupadas mantêm ordem, nomes e registros já aplicados', () => {
  const db = getDatabase();
  const readApplied = () => db.prepare('SELECT version, name, applied_at FROM schema_migrations ORDER BY version').all();
  const applied = readApplied();
  const versions = Array.from({ length: 102 }, (_, index) => index + 1).filter((version) => ![87, 89].includes(version));
  assert.deepEqual(applied.map((row) => row.version), versions);
  assert.deepEqual(applied.filter((row) => row.version >= 93).map((row) => row.name), [
    'finance_ledger_idempotency',
    'quick_event_publication',
    'event_template_favorite_time',
    'event_and_template_edit_revisions',
    'recurring_event_series',
    'custom_event_build_image',
    'personalized_event_catalog',
    'personalized_catalog_completion',
    'slot_based_events',
    'weapon_emoji_links'
  ]);
  assert.ok(db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'trigger' AND name = 'require_balance_transaction_idempotency'").get());
  migrate();
  assert.deepEqual(readApplied(), applied);
});
