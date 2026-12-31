const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'notag-audit-'));
process.env.NODE_ENV = 'test';
process.env.DISCORD_TOKEN = 'fixture';
process.env.DATABASE_PATH = path.join(dir, 'fixture.sqlite');
const db = require('../src/database/connection').getDatabase();
require('../src/database/migrate').migrate();
test.after(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
const events = require('../src/modules/events/events.service');
const repo = require('../src/modules/events/events.repository');
const finance = require('../src/modules/finance/finance.repository');
const portal = require('../src/web/portal-finance.service');
const { manageStaffWithdraw } = require('../src/web/staff-finance.service');
const { getPortalData } = require('../src/web/portal.repository');
const { handleModal } = require('../src/interactions/modals');
const run = (sql, ...args) => db.prepare(sql).run(...args).lastInsertRowid;
function event(code, status = 'created') {
  return run("INSERT INTO events(event_code,creator_id,title,dps_slots,status) VALUES (?,'staff','fixture',2,?)", code, status);
}
function review(code) {
  const eventId = event(code, 'review');
  for (const id of ['a', 'b']) {
    run("INSERT INTO event_participants(event_id,discord_id,role,manual_seconds) VALUES (?,?,'dps',600)", eventId, code + id);
  }
  events.saveLootReview({ eventId, lootTotal: 1000, silverBags: 0, repair: 0, taxPercent: 0 });
  return eventId;
}
test('01 formulário antigo não altera divisão pendente ou paga', async () => {
  const eventId = review('split');
  const input = { eventId, actorId: 'staff', discordId: 'splita', minutes: 30, role: 'dps' };
  events.submitEventToFinance(input);
  assert.throws(() => events.removeParticipantReview(input), /revisao/);
  events.approveEventPayment(input);
  await assert.rejects(handleModal({
    customId: 'event_review:edit_modal:' + eventId + ':msg',
    user: { id: 'staff' }, deferReply: async () => {}, editReply: async () => {},
    fields: { getTextInputValue: key => ({ userId: 'splita', role: 'dps', minutes: '30', reason: 'fixture' })[key] }
  }), /revisao/);
  assert.throws(() => events.addParticipantReview(input), /revisao/);
  assert.throws(() => events.saveLootReview(input), /revisao/);
  assert.equal(repo.getEvent(eventId).status, 'approved');
  assert.deepEqual(repo.listParticipants(eventId).map(p => p.payout_amount), [500, 500]);
  assert.equal(finance.getBalance('splita'), 500);
});
test('01 falha parcial no recálculo preserva os minutos e a divisão', t => {
  const eventId = review('rollback');
  t.mock.method(repo, 'setParticipantPayout', () => { throw Error('fixture'); });
  assert.throws(() => events.editParticipantReview({ eventId, discordId: 'rollbacka', role: 'dps', minutes: 30 }), /fixture/);
  assert.deepEqual(repo.listParticipants(eventId).map(p => [p.manual_seconds, p.payout_amount]), [[600, 500], [600, 500]]);
});
function discord() {
  const message = { id: 'msg', channelId: 'channel', edit: async () => message };
  const channel = { isTextBased: () => true, send: async () => message, messages: { fetch: async () => message } };
  const client = { channels: { fetch: async () => channel }, users: { fetch: async () => ({ send: async () => {} }) } };
  return { client, channel, message };
}
async function withdraw(client, discordId) {
  finance.setBalance({ userId: discordId, amount: 1000 });
  return portal.requestPortalWithdraw(client, { discordId, rawAmount: '100' });
}
test('02 saque editado exige confirmação do valor atual da staff', async () => {
  const { client } = discord();
  const { request } = await withdraw(client, 'stale');
  const input = { requestId: request.id, actorId: 'staff', action: 'pay' };
  await portal.editPortalWithdraw(client, { requestId: request.id, discordId: 'stale', rawAmount: '300' });
  for (const expectedAmount of ['100', null]) {
    await assert.rejects(manageStaffWithdraw(client, { ...input, expectedAmount }), { statusCode: 409 });
    assert.equal(finance.getBalance('stale'), 1000);
  }
  await manageStaffWithdraw(client, { ...input, expectedAmount: '300' });
  assert.equal(finance.getBalance('stale'), 700);
});
test('03 falha de edição da mensagem não transforma baixa concluída em erro', async () => {
  const { client, message } = discord();
  const { request } = await withdraw(client, 'paid');
  message.edit = async () => { throw Error('fixture'); };
  const input = { requestId: request.id, actorId: 'staff', action: 'pay', expectedAmount: '100' };
  const result = await manageStaffWithdraw(client, input);
  assert.equal(result.request.status, 'paid');
  assert.equal(result.staffNotified, false);
  assert.match(result.message, /Discord/);
  await assert.rejects(manageStaffWithdraw(client, input), /pendente/);
  assert.equal(finance.getBalance('paid'), 900);
  assert.equal(finance.listTransactions().filter(row => row.user_id === 'paid' && row.type === 'withdraw_paid').length, 1);
});
test('04 rejeição assíncrona do Discord mantém pedido e comunica falha', async () => {
  const { client, channel } = discord();
  channel.send = async () => { throw Error('fixture'); };
  const result = await withdraw(client, 'notice');
  assert.equal(result.staffNotified, false);
  assert.match(result.message, /Discord/);
  assert.equal(finance.getPendingWithdrawForUser('notice').id, result.request.id);
  await assert.rejects(withdraw(client, 'notice'), { statusCode: 409 });
});
test('05 portal e bot respeitam estoque e arma atual', () => {
  const eventId = event('weapons');
  run("INSERT INTO custom_events(event_id,event_day,time_range) VALUES (?,'today','now')", eventId);
  for (const key of ['x', 'y']) {
    run('INSERT INTO custom_event_dps_weapons(event_id,weapon_key,weapon_label,max_quantity) VALUES (?,?,?,1)', eventId, key, key);
  }
  repo.upsertParticipant({ eventId, discordId: 'weapon-user', role: 'dps', customWeaponKey: 'x' });
  const choices = id => getPortalData(id).events.find(e => e.id === eventId).customSlots;
  assert.deepEqual(choices('other').map(slot => slot.weaponKey), ['y']);
  assert.deepEqual(events.customEventSlotOptions(eventId, 'dps', 'other').map(slot => slot.value), ['dps_weapon|y']);
  assert.equal(choices('weapon-user').find(slot => slot.current).weaponKey, 'x');
});
test('06 pausado não ocupa vaga nem aparece como ativo', () => {
  const eventId = event('paused');
  repo.upsertParticipant({ eventId, discordId: 'paused', role: 'dps', isPaused: 1 });
  const data = getPortalData('paused').events.find(e => e.id === eventId);
  assert.equal(data.roles.dps.used, 0);
  assert.equal(data.participantList.length, 0);
  assert.equal(data.ownParticipation.is_paused, 1);
});
test('07 Discord, portal e registro direto impedem outra conta vinculada', async () => {
  const eventId = event('linked');
  run("INSERT INTO linked_discord_accounts(linked_discord_id,primary_discord_id) VALUES ('secondary','primary')");
  const input = { eventId, discordId: 'primary', role: 'dps' };
  repo.upsertParticipant(input);
  repo.upsertParticipant({ ...input, role: 'tank' });
  const secondary = { ...input, discordId: 'secondary' };
  const web = require('../src/web/portal-events.service');
  await assert.rejects(web.changePortalParticipation({}, { ...secondary, action: 'join' }), { statusCode: 409 });
  await assert.rejects(events.joinEvent({ user: { id: 'secondary' }, guild: {}, client: {} }, eventId, 'dps'), /vinculada/);
  assert.throws(() => repo.upsertParticipant({ ...secondary, isSpectator: 1 }), /vinculada/);
  assert.equal(repo.listParticipants(eventId).length, 1);
  repo.upsertParticipant({ ...secondary, eventId: event('separate') });
});
test('08 métricas completas independem da página de histórico e de valores em revisão', () => {
  const eventId = review('totals');
  const before = getPortalData('totalsa');
  assert.equal(before.overview.lootReceived, 0);
  events.submitEventToFinance({ eventId, actorId: 'staff' });
  events.approveEventPayment({ eventId, actorId: 'staff' });
  for (let i = 0; i < 50; i++) {
    run("INSERT INTO event_participants(event_id,discord_id,role,calculated_seconds) VALUES (?,'totalsa','dps',60)", event('history' + i));
  }
  run("INSERT INTO event_participants(event_id,discord_id,role,calculated_seconds,is_spectator) VALUES (?,'totalsa','spectator',90,1)", event('observer'));
  const data = getPortalData('totalsa');
  assert.equal(data.eventHistory.length, 50);
  assert.equal(data.overview.events, 51);
  assert.equal(data.overview.activeSeconds, 3600);
  assert.equal(data.overview.lootReceived, 500);
});
test('09 exclusão com falha preserva canal para próxima execução', async () => {
  const eventId = review('cleanup');
  const expire = () => repo.updateReviewMetadata(eventId, { review_channel_id: 'chan', review_channel_delete_after: '2020-01-01' });
  expire();
  let count = 0;
  const client = { channels: { fetch: async () => ({ delete: async () => {
    if (++count === 1) throw Error('transient');
  } }) } };
  await events.cleanupExpiredReviewChannels(client);
  assert.equal(repo.getReview(eventId).review_channel_id, 'chan');
  await events.cleanupExpiredReviewChannels(client);
  await events.cleanupExpiredReviewChannels(client);
  assert.equal(count, 2);
  assert.equal(repo.getReview(eventId).review_channel_id, null);
  expire();
  await events.cleanupExpiredReviewChannels({ channels: { fetch: async () => { throw Object.assign(Error('missing'), { code: 10003 }); } } });
  assert.equal(repo.getReview(eventId).review_channel_id, null);
});
test('02 botão antigo exige confirmação mesmo após reinício e preserva valor exato', async () => {
  const { handleButton } = require('../src/interactions/buttons');
  const ids = require('../src/config/ids');
  const { client, message } = discord();
  const { request } = await withdraw(client, 'old');
  finance.setBalance({ userId: 'old', amount: 2000000 });
  await portal.editPortalWithdraw(client, { requestId: request.id, discordId: 'old', rawAmount: '1500001' });
  let updated;
  message.edit = async payload => { updated = payload; };
  for (const suffix of ['', ':100']) {
    const interaction = {
      customId: 'finance:pay_withdraw:' + request.id + suffix,
      member: { roles: { cache: new Map([[ids.roles.staff, {}]]) } },
      user: { id: 'staff' }, client, message, channelId: 'channel',
      deferReply: async () => { interaction.deferred = true; }, editReply: async () => {}
    };
    await handleButton(interaction);
    assert.equal(finance.getBalance('old'), 2000000);
    assert.equal(updated.components[0].toJSON().components[0].custom_id, 'finance:pay_withdraw:' + request.id + ':1500001');
    assert.match(updated.content, /1\.500\.001/);
  }
  const child = require('node:child_process').spawnSync(process.execPath, ['-e', `
    const f = require('./src/modules/finance/finance.service');
    require('node:assert/strict').throws(() => f.payWithdraw({requestId: ${request.id}, actorId: 'staff', expectedAmount: '100'}), {statusCode: 409});
  `], { cwd: path.join(__dirname, '..'), env: process.env });
  assert.equal(child.status, 0);
  assert.equal(finance.getWithdrawRequest(request.id).status, 'requested');
});
test('painel conta revisões reais até a aprovação financeira', () => {
  const dashboard = require('../src/web/dashboard.repository').getDashboardData;
  const initial = dashboard().operations.reviewsPending;
  const eventId = review('count');
  assert.equal(dashboard().operations.reviewsPending, initial + 1);
  events.submitEventToFinance({ eventId, actorId: 'staff' });
  assert.equal(dashboard().operations.reviewsPending, initial + 1);
  events.approveEventPayment({ eventId, actorId: 'staff' });
  assert.equal(dashboard().operations.reviewsPending, initial);
});
test('lista de saldos resolve nomes vinculados com consultas limitadas', t => {
  for (let n = 0; n < 100; n++) finance.setBalance({ userId: 'batch' + n, amount: n + 1 });
  run("INSERT INTO users(discord_id,discord_name,albion_name) VALUES ('alias','nickname','hero')");
  run("INSERT INTO linked_discord_accounts(linked_discord_id,primary_discord_id) VALUES ('alias','batch0')");
  const prepare = t.mock.method(db, 'prepare');
  const rows = finance.listActivePositiveBalances();
  const main = rows.find(r => r.discord_id === 'batch0');
  assert.equal(main.albion_name, 'hero');
  assert.equal(main.discord_name, 'nickname');
  assert.equal(rows.filter(r => r.discord_id.startsWith('batch')).length, 100);
  assert.equal(prepare.mock.callCount(), 2);
  for (const list of [finance.listBalances, finance.listAllBalances]) {
    assert.equal(list().find(row => row.discord_id === 'batch0').albion_name, 'hero');
  }
});
test('avisos e retentativas de inatividade preservam os dois fluxos', async t => {
  const eventsInactive = require('../src/modules/members/inactiveEvents.service');
  const guestsInactive = require('../src/modules/members/inactiveGuests.service');
  const opts = { fromRole: 'A', toRole: 'B' };
  assert.deepEqual(eventsInactive.publicNoticePayload(2, opts), guestsInactive.publicNoticePayload(2, opts));
  assert.deepEqual(eventsInactive.publicNoticePayload(1, opts).allowedMentions, { parse: [] });
  const delays = [];
  t.mock.method(global, 'setTimeout', (fn, ms) => { delays.push(ms); fn(); });
  for (const service of [eventsInactive, guestsInactive]) {
    let calls = 0;
    const guild = { id: 'guild', members: { fetch: async () => {
      if (++calls < 3) throw Object.assign(Error('limited'), { retry_after: 0.5 });
      return [];
    } } };
    const preview = await service.createPreview({ guild, actorId: 'staff' });
    assert.deepEqual(preview.rows, []);
    assert.equal(calls, 3);
  }
  assert.deepEqual(delays, [1500, 1500, 1500, 1500]);
});
