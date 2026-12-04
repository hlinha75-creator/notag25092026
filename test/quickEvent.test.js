const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'notag-quick-event-'));
process.env.DATABASE_PATH = path.join(directory, 'fixture.sqlite');
const { ChannelType, MessageFlags } = require('discord.js');
const { getDatabase } = require('../src/database/connection');
const { migrate } = require('../src/database/migrate');
const rules = require('../src/modules/events/compositionRules');
const repo = require('../src/modules/events/events.repository');
const events = require('../src/modules/events/events.service');
const quick = require('../src/interactions/quickEvent');
const { handleInteraction } = require('../src/interactions/router');
const db = getDatabase();
migrate();

const guildId = '100000000000000001';
const userId = '100000000000000002';
const botId = '100000000000000003';
const forum = { id: '100000000000000004', guildId, name: 'build-dg-grupo', type: ChannelType.GuildForum };
const publishedId = '100000000000000005';
const now = Date.parse('2026-12-04T23:45:00Z');
const fields = {
  creatorId: userId, title: 'Fama T8 com a guilda', description: 'Leve comida T7, poção e capa.',
  location: 'Portal de Bridgewatch', scheduledTime: '03/12/2026 22:00 UTC',
  tankSlots: 1, healerSlots: 1, supportSlots: 0, dpsSlots: 2, contentType: 'group_dungeon'
};

function fixture(overrides = {}, visual = true) {
  const event = repo.createEvent({ ...fields, ...overrides });
  repo.updateEvent(event.id, { message_id: String(event.id), status: 'finished' });
  if (visual) repo.createVisualEventBuildMeta({
    eventId: event.id, buildsChannelId: forum.id, buildsChannelName: forum.name,
    compositionMode: 'role_free', slots: []
  });
  return event;
}

function fakeDiscord({ sender } = {}) {
  const messages = new Map();
  const records = { sends: 0, roles: 0 };
  const channel = {
    id: publishedId,
    messages: { fetch: async () => messages },
    async send(payload) {
      records.sends += 1;
      const message = {
        id: String(200000 + records.sends),
        author: { id: botId },
        components: payload.components.map((part) => part.toJSON()),
        payload
      };
      if (sender) return sender(message, messages);
      messages.set(message.id, message);
      return message;
    }
  };
  const guild = {
    id: guildId,
    channels: { fetch: async () => forum },
    roles: { create: async () => ({ id: String(++records.roles) }) }
  };
  const user = { id: userId };
  const base = {
    guild, guildId, user, member: { id: userId, guild: { ownerId: userId } },
    client: { user: { id: botId }, channels: { fetch: async () => channel } },
    isChatInputCommand: () => false,
    isButton: () => false,
    isStringSelectMenu: () => false,
    isUserSelectMenu: () => false,
    isChannelSelectMenu: () => false,
    isModalSubmit: () => false
  };
  return { base, records, messages };
}

function interaction(base, customId, options = {}) {
  const output = {};
  const input = {
    ...base, customId, values: options.values,
    isStringSelectMenu: () => Boolean(options.values),
    fields: { getTextInputValue: (field) => options[field] },
    update: async (payload) => { output.payload = payload; },
    reply: async (payload) => { output.reply = payload; },
    deferUpdate: async () => { input.deferred = true; },
    editReply: async (payload) => { output.payload = payload; },
    showModal: async (modal) => { output.modal = modal.toJSON(); }
  };
  return { input, output };
}

async function act(base, customId, options) {
  const { input, output } = interaction(base, customId, options);
  await handleInteraction(input);
  return output;
}

function control(payload, action) {
  const component = payload.components.flatMap((item) => item.toJSON().components)
    .find(({ custom_id }) => custom_id?.startsWith(`event_fast:${action}:`));
  assert.ok(component, `Controle ausente: ${action}`);
  return component.custom_id;
}

function requestCount() {
  return db.prepare('SELECT COUNT(*) FROM event_creation_requests').pluck().get();
}

function audited(eventId) {
  return db.prepare("SELECT COUNT(*) FROM audit_logs WHERE type = 'event_created' AND target_id = ?")
    .pluck().get(String(eventId));
}

function clock(t) {
  t.mock.timers.enable({ apis: ['Date'], now });
  t.mock.method(rules, 'loadSnapshot', async (type) => rules.snapshot(type));
}

async function prepare(base, action = 'repeat', options = {}) {
  const home = (await act(base, 'event_create_type:select', { values: ['group_dungeon'] })).payload;
  const days = (await act(base, control(home, action), options)).payload;
  const { modal } = await act(base, control(days, 'tomorrow'));
  const { payload: preview } = await act(base, modal.custom_id, { time: '22:00' });
  return { home, days, modal, preview };
}

test.after(() => {
  db.close();
  fs.rmSync(directory, { recursive: true, force: true });
});

test('calendário UTC estrito aceita virada de ano e recusa horários passados e datas inexistentes', () => {
  const endOfYear = new Date('2026-12-31T23:59:00Z');
  assert.equal(quick.normalizeSchedule('01/01/2027', '0:15', endOfYear), '01/01/2027 00:15 UTC');
  assert.throws(() => quick.normalizeSchedule('31/12/2026', '23:59', endOfYear), /futuro/);
  assert.throws(() => quick.normalizeSchedule('31/02/2027', '23:59', endOfYear), /invalida/);
  assert.throws(() => quick.normalizeSchedule('01/01/2027', '24:00', endOfYear), /invalida/);
  assert.throws(() => quick.normalizeSchedule('01/01', '22:00', endOfYear), /DD\/MM\/AAAA/);
});

test('painel repete apenas o último evento compatível e mantém fluxo avançado e modelos', async (t) => {
  clock(t);
  const previous = fixture();
  fixture({ title: 'Histórico sem composição visual' }, false);
  fixture({ title: 'Evento de outro autor', creatorId: 'other' });
  fixture({ title: 'Evento restrito', audience: 'staff' });
  const saved = repo.saveEventConfiguration({
    creatorId: userId, eventId: previous.id, kind: 'common', contentType: 'group_dungeon', name: 'Fama T8'
  });
  const { base, records } = fakeDiscord();
  const before = requestCount();
  const { home, days, modal, preview } = await prepare(base);
  assert.match(home.content, new RegExp(previous.event_code));
  assert.match(days.content, /Fama T8 com a guilda/);
  assert.equal(modal.components.length, 1);
  const embed = preview.embeds[0].toJSON();
  assert.match(embed.description, /05\/12\/2026 22:00 UTC/);
  assert.match(embed.description, new RegExp(`<t:${Date.parse('2026-12-05T22:00:00Z') / 1000}:F>`));
  assert.match(embed.description, /Portal de Bridgewatch/);
  assert.match(embed.description, /Livre por função/);
  assert.match(embed.description, /Looter/);
  assert.equal(embed.fields[0].value, fields.description);
  assert.equal(records.sends, 0);
  assert.equal(requestCount(), before);
  const savedFlow = await prepare(base, 'saved', { values: [String(saved.id)] });
  assert.deepEqual(savedFlow.preview.embeds[0].toJSON(), embed);

  const advanced = await act(base, control(preview, 'advanced'));
  assert.deepEqual(advanced.payload.embeds, []);
  assert.ok(advanced.payload.components.flatMap((item) => item.toJSON().components)
    .some(({ custom_id }) => custom_id?.startsWith('event_saved:delete:')));
  const without = await act(base, 'event_create_type:select', { values: ['static'] });
  assert.equal(without.modal.custom_id, 'event:create:static');
  const special = await act(base, 'event_create_type:select', { values: ['raid_avalon'] });
  assert.ok(special.payload.components[0].toJSON().components[0].custom_id.startsWith('event_special_mode:'));

  if (process.env.NOTAG_QUICK_EVENT_DEMO) {
    const screens = { home, days, modal, preview, advanced: advanced.payload };
    fs.writeFileSync(process.env.NOTAG_QUICK_EVENT_DEMO, JSON.stringify(screens, null, 2));
  }
});

test('outra data aceita data completa, recusa calendário inválido e invalida confirmação anterior', async (t) => {
  clock(t);
  const { base, records } = fakeDiscord();
  const { preview } = await prepare(base);
  const { payload: days } = await act(base, control(preview, 'date'));
  const forbidden = await act({ ...base, member: { id: userId } }, control(days, 'other'));
  assert.equal(forbidden.reply.flags, MessageFlags.Ephemeral);
  const wrongGuild = await act({ ...base, guildId: 'other' }, control(days, 'other'));
  assert.match(wrongGuild.reply.content, /rascunho expirou/);
  const wrongUser = await act({
    ...base, user: { id: 'other' }, member: { id: 'other', guild: { ownerId: 'other' } }
  }, control(days, 'other'));
  assert.match(wrongUser.reply.content, /rascunho expirou/);
  const stale = await act(base, control(preview, 'confirm'));
  assert.match(stale.reply.content, /versão mais recente/);
  const today = await act(base, control(days, 'today'));
  assert.match(today.modal.components[0].components[0].label, /04\/12\/2026/);
  const { modal } = await act(base, control(days, 'other'));
  assert.equal(modal.components.length, 2);
  const invalid = await act(base, modal.custom_id, { date: '31/02/2027', time: '21:00' });
  assert.match(invalid.reply.content, /invalida/);
  const valid = await act(base, modal.custom_id, { date: '01/01/2027', time: '02:00' });
  assert.match(valid.payload.embeds[0].toJSON().description, /01\/01\/2027 02:00 UTC/);
  assert.equal(records.sends, 0);
});

test('confirmação concorrente publica uma vez, prepara composição e cargo e audita uma vez', async (t) => {
  clock(t);
  let release;
  let sendEntered;
  const blocking = new Promise((resolve) => { release = resolve; });
  const entered = new Promise((resolve) => { sendEntered = resolve; });
  const { base, records, messages } = fakeDiscord({
    async sender(message, messages) {
      sendEntered();
      await blocking;
      messages.set(message.id, message);
      return message;
    }
  });
  const before = requestCount();
  const { preview } = await prepare(base);
  const confirmId = control(preview, 'confirm');
  const first = act(base, confirmId);
  await entered;
  const second = await act(base, confirmId);
  assert.match(second.payload.content, /ainda não foi confirmada/);
  release();
  const result = await first;
  const event = repo.getEventCreationRequest(confirmId.split(':')[2], userId, guildId);
  assert.match(result.payload.content, new RegExp(event.event_code));
  assert.equal(event.status, 'created');
  assert.equal(records.sends, 1);
  assert.equal(records.roles, 1);
  assert.equal(messages.get(event.message_id).payload.enforceNonce, true);
  assert.match(messages.get(event.message_id).payload.nonce, /^[0-9a-f]{24}$/);
  const announcement = messages.get(event.message_id).payload.embeds[0].toJSON().description;
  assert.match(announcement, /05\/12\/2026 as 22:00 UTC/);
  assert.match(announcement, /No seu fuso.*<t:\d+:F>/);
  assert.equal(audited(event.id), 1);
  assert.equal(requestCount(), before + 1);
  assert.equal(repo.getVisualEventBuildMeta(event.id).composition_mode, 'role_free');
  assert.equal(repo.listCustomEventSlots(event.id).length, 4);
  assert.deepEqual(repo.listParticipants(event.id), []);
  assert.match((await act(base, confirmId)).payload.content, /publicado/);
  assert.equal(records.sends, 1);
});

test('perda de resposta do Discord reconcilia com registro persistido e rejeita mensagens de terceiros', async (t) => {
  clock(t);
  const log = t.mock.method(console, 'error', () => {});
  let accepted;
  const { base, records, messages } = fakeDiscord({
    async sender(message, stored) {
      accepted = message;
      stored.set('wrong-author', { ...message, id: 'wrong-author', author: { id: 'other-bot' } });
      stored.set('wrong-event', {
        ...message, id: 'wrong-event', components: [{ components: [{ customId: 'other:edit:999' }] }]
      });
      throw new Error('timeout após envio');
    }
  });
  const { preview } = await prepare(base);
  const confirmId = control(preview, 'confirm');
  const pending = await act(base, confirmId);
  const requestId = confirmId.split(':')[2];
  const event = repo.getEventCreationRequest(requestId, userId, guildId);
  assert.equal(event.status, 'publishing');
  assert.equal(event.message_id, null);
  assert.equal(records.sends, 1);
  assert.equal(audited(event.id), 0);
  assert.equal(log.mock.callCount(), 1);
  assert.match(pending.payload.content, /ainda não foi confirmada/);
  assert.ok(!repo.listInteractiveEvents().some(({ id }) => id === event.id));

  // Load a new interaction handler with no in-memory sessions, as after restart.
  const modulePath = require.resolve('../src/interactions/quickEvent');
  delete require.cache[modulePath];
  const restarted = require(modulePath);
  const checkId = control(pending.payload, 'confirm');
  const missed = interaction(base, checkId);
  await restarted.handle(missed.input);
  assert.match(missed.output.payload.content, /ainda não foi confirmada/);
  messages.set(accepted.id, accepted);
  const recovered = interaction(base, checkId);
  await restarted.handle(recovered.input);
  assert.match(recovered.output.payload.content, /publicado/);
  assert.equal(repo.getEvent(event.id).message_id, accepted.id);
  assert.equal(audited(event.id), 1);
  assert.equal(records.sends, 1);
});

test('reserva atômica protege chamadas de serviço com a mesma chave mesmo sem rascunho em memória', async (t) => {
  clock(t);
  const { base, records } = fakeDiscord();
  const draft = {
    creatorId: userId, contentType: fields.contentType, title: fields.title, description: fields.description,
    location: fields.location, scheduledTime: '05/12/2026 22:00 UTC', buildsChannelId: forum.id,
    buildsChannelName: forum.name, compositionMode: 'role_free',
    composition: { tank: 1, healer: 1, support: 0, dps: 2 }, slotDefinitions: []
  };
  const before = requestCount();
  const [first, duplicate] = await Promise.all([
    events.createVisualEventFromDraft(base, draft, 'service-request'),
    events.createVisualEventFromDraft(base, draft, 'service-request')
  ]);
  assert.equal(first.id, duplicate.id);
  assert.equal(requestCount(), before + 1);
  assert.equal(records.sends, 1);
  assert.equal(audited(first.id), 1);
});
