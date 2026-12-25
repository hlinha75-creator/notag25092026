const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const http = require('node:http');
const { execFileSync } = require('node:child_process');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'notag-quick-event-'));
process.env.DATABASE_PATH = path.join(directory, 'fixture.sqlite');
process.env.DASHBOARD_SESSION_SECRET = 'segredo-sintetico-dos-modelos';
const { ChannelType, MessageFlags } = require('discord.js');
const { getDatabase } = require('../src/database/connection');
const { migrate } = require('../src/database/migrate');
const rules = require('../src/modules/events/compositionRules');
const repo = require('../src/modules/events/events.repository');
const events = require('../src/modules/events/events.service');
const models = require('../src/modules/events/eventTemplates.service');
const series = require('../src/modules/events/eventSeries.service');
const seriesRepo = require('../src/modules/events/eventSeries.repository');
const env = require('../src/config/env');
const { createRequestHandler } = require('../src/web/server');
const { SESSION_COOKIE, createSession, readSession } = require('../src/web/auth');
const quick = require('../src/interactions/quickEvent');
const { handleInteraction } = require('../src/interactions/router');
const { createStaffVisualEvent, validateVisualEventInput } = require('../src/web/pingcontent.service');
const slotBased = require('../src/modules/events/slotBasedEvents');
const wizard = require('../src/modules/events/customEventWizard.service');
const groupWizard = require('../src/modules/events/groupDungeonWizard.service');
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

test('review edit preserves the same draft and forum and offers keeping the draft', async () => {
  const { base } = fakeDiscord();
  const draft = wizard.createDraft({
    creatorId: userId, contentType: 'roaming', title: 'Roaming', location: 'Portal',
    scheduledTime: '19/12/2026 21:00 UTC', composition: '1,1,1,4',
    template: { compositionMode: 'weapon_declared', buildsChannelId: forum.id }
  });
  const before = groupWizard.reviewPayload(draft).components[0].toJSON().components;
  assert.ok(before.some((entry) => entry.label === 'Editar dados'));
  const edit = await act(base, `group_dungeon:edit:${draft.id}`, { button: true });
  assert.equal(edit.modal.components[0].components[0].value, 'Roaming');
  await act(base, edit.modal.custom_id, {
    modal: true, title: 'Roaming 4.2', location: 'Portal LYM', description: 'T4.2',
    scheduledTime: '19/12/2026 22:00 UTC', slots: '1,1,1,4'
  });
  assert.equal(draft.title, 'Roaming 4.2');
  assert.equal(draft.buildsChannelId, forum.id);
  assert.equal(draft.slotDefinitions.length, 7);
  const cancel = await act(base, `group_dungeon:cancel:${draft.id}`, { button: true });
  assert.match(cancel.payload.content, /Descartar/);
  await act(base, `group_dungeon:keep:${draft.id}`, { button: true });
  assert.equal(wizard.getDraft(draft.id, userId), draft);
});

test('web publishes fixed and open-weapon slots with initial members, recovers a partial send and closes once full', async () => {
  const { base, messages, records } = fakeDiscord({
    sender(message, stored) {
      stored.set(message.id, message);
      throw new Error('Simulated timeout after acceptance');
    }
  });
  const emoji = (number, name) => ({ id: String(100000000000000500n + BigInt(number)), name });
  const [hammer, healer, prism, badonA, badonB, sword] = [
    emoji(1, 'Martelo'), emoji(2, 'queda_santa'), emoji(3, 'Prisma'),
    emoji(4, 'badon_azul'), emoji(5, 'badon_verde'), emoji(6, 'broadsword')
  ];
  base.guild.emojis = { cache: new Map([hammer, healer, prism, badonA, badonB, sword].map((entry) => [entry.id, entry])) };
  const guildId = require('../src/config/ids').guildId;
  base.client.guilds.cache = new Map([[guildId, base.guild]]);
  const healerId = '100000000000000009';
  const input = {
    actorId: userId, contentType: 'roaming', title: 'Roaming 4.2', description: 'Sair do Portal LYM',
    location: 'Portal LYM', audience: 'public', tier: 4, enchantment: 2, itemPower: 0,
    dpsPolicy: 'by_slot', waitMinutes: 15, requestId: '0db2e8fa-ca78-41a2-a511-e480bc740baa',
    slots: JSON.stringify([
      { role: 'tank', index: 1, itemId: 'T4_MAIN_HAMMER', memberId: userId },
      { role: 'healer', index: 1, itemId: 'T4_2H_HOLYSTAFF_HELL', memberId: healerId },
      { role: 'support', index: 1, itemId: 'T4_MAIN_CURSEDSTAFF_AVALON' },
      { role: 'dps', index: 1, itemId: 'T4_2H_ICECRYSTAL_UNDEAD' },
      { role: 'dps', index: 2, itemId: 'T4_2H_BOW_KEEPER' },
      { role: 'dps', index: 3 },
      { role: 'dps', index: 4 }
    ])
  };
  const { event } = await createStaffVisualEvent(base.client, input);
  const retry = await createStaffVisualEvent(base.client, input);
  assert.equal(retry.event.id, event.id);
  assert.equal(records.sends, 1);
  const message = messages.get(event.message_id);
  const preview = message.payload.embeds[0].toJSON();
  assert.match(preview.description, /2\/7/);
  assert.match(preview.description, /Requisitos: T4\.2/);
  const lines = preview.fields.map((field) => field.value).join('\n');
  assert.doesNotMatch(lines, /T4\.2/);
  for (const entry of [hammer, healer, prism]) assert.ok(lines.includes(`<:${entry.name}:${entry.id}>`));
  for (const entry of [badonA, badonB, sword]) assert.ok(!lines.includes(entry.id));
  const dps = repo.listCustomEventSlots(event.id).filter((slot) => slot.role === 'dps');
  assert.deepEqual(dps.map((slot) => slot.build_key), ['T4_2H_ICECRYSTAL_UNDEAD', 'T4_2H_BOW_KEEPER', null, null]);
  assert.deepEqual(dps.map((slot) => slot.emoji_id), [prism.id, null, null, null]);
  const buttons = message.payload.components[0].toJSON().components;
  assert.deepEqual(buttons.map((button) => button.label), ['Tank', 'Healer', 'Suporte', 'DPS']);
  assert.deepEqual(buttons.map((button) => button.emoji.name), ['Tank', 'Healer', 'Support', 'DPS']);
  assert.deepEqual(preview.fields.slice(0, 4).map((field) => field.inline), [true, true, true, false]);
  assert.match(preview.fields[0].name, /<:Tank:\d+> Tank \(1\/1\)/);
  assert.match(preview.fields[3].name, /DPS \(0\/4\)/);
  assert.match(preview.fields.at(-1).value, /29%/);
  const visitor = { ...base, user: { id: '100000000000000105' } };
  const occupied = await act(visitor, buttons[0].custom_id, { button: true });
  assert.match(occupied.reply.content, /sem vagas/i);
  const choices = await act(visitor, buttons[3].custom_id, { button: true });
  const menu = choices.reply.components[0].toJSON().components[0];
  assert.equal(menu.options.length, 4);
  assert.equal(menu.options.find((option) => option.value === 'dps:1').emoji.id, prism.id);
  db.prepare("UPDATE custom_event_slots SET slot_label = 'T4.2 · Prisma' WHERE event_id = ? AND role = 'dps' AND slot_index = 1").run(event.id);
  await events.refreshSlotBasedEvent(base.client, event.id, true);
  assert.doesNotMatch(message.payload.embeds[0].toJSON().fields.map(({ value }) => value).join('\n'), /T4\.2/);
  const updated = await act(visitor, buttons[3].custom_id, { button: true });
  assert.match(updated.reply.components[0].toJSON().components[0].options.find((option) => option.value === 'dps:1').label, /^DPS 1 · Prisma$/);
  const attacker = { ...base, user: { id: '100000000000000011' } };
  await assert.rejects(events.joinCustomEventSlot(attacker, event.id, 'dps', 3), /Escolha uma arma/);
  await events.joinCustomEventSlot(attacker, event.id, 'dps', 3, 'T4_MAIN_SWORD');
  assert.equal(repo.getParticipant({ eventId: event.id, discordId: attacker.user.id }).custom_weapon_key, 'T4_MAIN_SWORD');
  assert.ok(message.payload.embeds[0].toJSON().fields.some(({ value }) => value.includes(`<:${sword.name}:${sword.id}>`)));
  const direct = await act(visitor, buttons[2].custom_id, { button: true });
  assert.match(direct.payload.content, /Inscrição confirmada/);
  assert.equal(repo.getParticipant({ eventId: event.id, discordId: visitor.user.id }).role, 'support');
  const stale = await act({ ...base, user: { id: '100000000000000028' } }, menu.custom_id, { values: ['dps:3'] });
  assert.match(stale.reply.content, /ocupada/);
  for (const [i, slot] of [dps[0], dps[1], dps[3]].entries()) {
    const participant = { ...base, user: { id: String(100000000000000021n + BigInt(i)) } };
    await events.joinCustomEventSlot(participant, event.id, slot.role, slot.slot_index ?? slot.index, 'T4_MAIN_SWORD');
  }
  assert.equal(slotBased.get(event.id).closed_reason, 'full');
  assert.ok(message.payload.components[0].toJSON().components.every((button) => button.disabled));
  assert.match(message.payload.embeds[0].toJSON().fields.at(-1).value, /100%/);
  assert.match(message.payload.embeds[0].toJSON().description, /Grupo completo.*7\/7/);
  await assert.rejects(events.joinCustomEventSlot(attacker, event.id, 'dps', 3, 'T4_MAIN_SWORD'), /encerradas/);
  assert.equal(slotBased.reopen(event.id), true);
  await events.refreshSlotBasedEvent(base.client, event.id);
  assert.equal(slotBased.get(event.id).closed_reason, null);
  assert.ok(message.payload.components[0].toJSON().components.every((button) => !button.disabled));
});

test('any open slot can be published without a weapon and asks the member to pick one before joining', async () => {
  const { base, messages } = fakeDiscord();
  const openSlots = ['tank', 'healer', 'support', 'dps'].map((role) => ({ role, index: 1 }));
  const input = {
    actorId: userId, contentType: 'roaming', title: 'Roaming composição aberta',
    location: 'Portal LYM', audience: 'public', tier: 4, enchantment: 2,
    dpsPolicy: 'by_slot', waitMinutes: 15, requestId: '230a6b80-9a50-4bfb-8f48-ce86924dee72',
    slots: JSON.stringify(openSlots)
  };
  assert.throws(() => validateVisualEventInput({ ...input, dpsPolicy: 'predefined' }), /arma válida para tank/);
  assert.throws(() => validateVisualEventInput({
    ...input, slots: JSON.stringify([{ ...openSlots[0], memberId: userId }])
  }), /arma fixa para cada membro/);
  const { event } = await createStaffVisualEvent(base.client, input);
  const publication = messages.get(event.message_id);
  assert.match(publication.payload.embeds[0].toJSON().description, /0\/4/);
  assert.ok(repo.listCustomEventSlots(event.id).every((slot) => slot.build_key === null));
  const pick = await act(base, `slot_event:role:${event.id}:tank`, { button: true });
  assert.match(pick.reply.content, /família/);
  assert.equal(repo.listParticipants(event.id).length, 0);
  await assert.rejects(events.joinCustomEventSlot(base, event.id, 'tank', 1), /arma válida/);
  await assert.rejects(events.joinCustomEventSlot(base, event.id, 'dps', 1, 'T4_MAIN_HOLYSTAFF'), /arma válida/);
  const weapons = await act(base, `slot_event:family:${event.id}:tank:1`, { values: ['hammer'] });
  assert.match(weapons.payload.content, /Escolha a arma/);
  const confirmation = await act(base, `slot_event:weapon:${event.id}:tank:1`, { values: ['T4_MAIN_HAMMER'] });
  assert.match(confirmation.payload.content, /Inscrição confirmada/);
  assert.equal(repo.getParticipant({ eventId: event.id, discordId: userId }).custom_weapon_key, 'T4_MAIN_HAMMER');
  assert.match(JSON.stringify(publication.payload.embeds[0].toJSON()), /Martelo/);
});

test('twenty fixed slots split safely, and simultaneous requests cannot take the same slot twice', async () => {
  const { base, messages } = fakeDiscord();
  const slots = Array.from({ length: 20 }, (_, i) => ({
    role: 'dps', index: i + 1, itemId: 'T4_MAIN_SWORD', note: 'A'.repeat(60)
  }));
  const { event } = await createStaffVisualEvent(base.client, {
    actorId: userId, contentType: 'roaming', title: 'Vinte vagas', location: 'Portal LYM',
    audience: 'public', tier: 4, enchantment: 2, dpsPolicy: 'by_slot', waitMinutes: 15,
    requestId: '230a6b80-9a50-4bfb-8f48-ce86924dee73', slots: JSON.stringify(slots)
  });
  const message = messages.get(event.message_id);
  const embed = message.payload.embeds[0].toJSON();
  assert.ok(embed.fields.length >= 3);
  assert.ok(embed.fields.every((field) => field.value.length <= 1024));
  assert.match(embed.fields.map((field) => field.value).join('\n'), /\*\*20\.\*\*/);
  const buttons = message.payload.components[0].toJSON().components;
  assert.deepEqual(buttons.map((button) => button.disabled), [true, true, true, false]);
  const result = await act(base, buttons[3].custom_id, { button: true });
  const menu = result.reply.components[0].toJSON().components[0];
  assert.equal(menu.options.length, 20);
  const other = { ...base, user: { id: '100000000000000031' } };
  const results = await Promise.allSettled([base, other].map((interaction) =>
    events.joinCustomEventSlot(interaction, event.id, 'dps', 20)));
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  assert.match(results.find((result) => result.status === 'rejected').reason.message, /ocupada/);
  assert.equal(repo.listParticipants(event.id).length, 1);
  assert.match(message.payload.embeds[0].toJSON().fields.at(-1).value, /5%/);
});

test('persisted deadline closes an incomplete group when background processing resumes', () => {
  const event = repo.createEvent(fields);
  repo.updateEvent(event.id, { message_id: 'fixture-deadline' });
  slotBased.create(event.id, 15);
  slotBased.evaluate(event.id, now);
  const deadline = now + 15 * 60_000;
  slotBased.refreshed(event.id, slotBased.get(event.id));
  assert.equal(slotBased.pollIds(deadline - 1).includes(event.id), false);
  assert.equal(slotBased.pollIds(deadline).includes(event.id), true);
  execFileSync(process.execPath, [
    '-e',
    "require('./src/modules/events/slotBasedEvents').evaluate(Number(process.argv[1]), Number(process.argv[2]))",
    String(event.id), String(deadline)
  ], { cwd: path.join(__dirname, '..'), env: process.env });
  slotBased.evaluate(event.id, deadline + 5000);
  assert.equal(slotBased.get(event.id).closed_reason, 'timeout');
  assert.equal(slotBased.get(event.id).pending_refresh, 1);
});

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
    messages: { fetch: async (query) => typeof query === 'string' ? messages.get(query) : messages },
    async send(payload) {
      records.sends += 1;
      const message = {
        id: String(200000 + records.sends),
        author: { id: botId },
        components: payload.components.map((part) => part.toJSON()),
        payload,
        async edit(next) { this.payload = next; return this; }
      };
      if (sender) return sender(message, messages);
      messages.set(message.id, message);
      return message;
    }
  };
  const guild = {
    id: guildId,
    ownerId: userId,
    channels: { fetch: async () => forum },
    roles: { create: async () => ({ id: String(++records.roles) }), fetch: async () => null },
    members: { fetch: async ({ user }) => ({ id: user, guild: { ownerId: userId } }) }
  };
  const user = { id: userId };
  const base = {
    guild, guildId, user, member: { id: userId, guild: { ownerId: userId } },
    client: { user: { id: botId }, channels: { fetch: async () => channel }, guilds: { fetch: async () => guild } },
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
    isButton: () => Boolean(options.button),
    isStringSelectMenu: () => Boolean(options.values),
    isModalSubmit: () => Boolean(options.modal),
    fields: {
      getTextInputValue: (field) => options[field] ?? '',
      fields: new Map(Object.entries(options).map(([key, value]) => [key, { value }]))
    },
    update: async (payload) => { output.payload = payload; },
    reply: async (payload) => { output.reply = payload; },
    deferReply: async (payload) => { input.deferred = true; output.deferred = payload; },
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

function favorite(name, favoriteTime, options = {}) {
  const event = fixture(options);
  const saved = repo.saveEventConfiguration({
    creatorId: event.creator_id, eventId: event.id, kind: 'common', contentType: event.content_type, name
  });
  return models.editTemplate({ creatorId: event.creator_id, templateId: saved.id, revision: saved.edit_revision, input: { name, favoriteTime } });
}

async function panel(base) {
  return act(base, 'panel:create_event', { button: true });
}

test('painel privado abre diretamente na prévia favorita e alterna modelo ou dia sem formulário', async (t) => {
  clock(t);
  const { base, records } = fakeDiscord();
  const alternate = favorite('Outro favorito', '23:50', { title: 'DG de grupo 8.1' });
  const preferred = favorite('Modelo principal', '23:55');
  const opened = await panel(base);
  assert.equal(opened.deferred.flags, MessageFlags.Ephemeral);
  const { payload: initial } = opened;
  assert.match(initial.content, new RegExp(preferred.name));
  assert.match(initial.embeds[0].toJSON().description, /04\/12\/2026 23:55 UTC/);
  assert.match(initial.embeds[0].toJSON().description, /No seu fuso:.*<t:\d+:F>/);
  assert.equal(records.sends, 0);
  const tomorrow = (await act(base, control(initial, 'shortcut_tomorrow'))).payload;
  assert.match(tomorrow.embeds[0].toJSON().description, /05\/12\/2026 23:55 UTC/);
  assert.match((await act(base, control(initial, 'confirm'))).reply.content, /mais recente/);
  const today = (await act(base, control(tomorrow, 'shortcut_today'))).payload;
  assert.match(today.embeds[0].toJSON().description, /04\/12\/2026 23:55 UTC/);
  const alternatePreview = (await act(base, control(today, `favorite_${alternate.id}`))).payload;
  assert.match(alternatePreview.embeds[0].toJSON().description, /04\/12\/2026 23:50 UTC/);
  assert.match(alternatePreview.content, /Outro favorito/);
  const alternateTomorrow = (await act(base, control(alternatePreview, 'shortcut_tomorrow'))).payload;
  assert.match(alternateTomorrow.embeds[0].toJSON().description, /05\/12\/2026 23:50 UTC/);
  assert.equal(records.sends, 0);
  const advanced = (await act(base, control(alternateTomorrow, 'type_menu'))).payload;
  assert.ok(advanced.components[0].toJSON().components.some(({ custom_id }) => custom_id === 'event_create_type:select'));
  if (process.env.NOTAG_EXPRESS_DEMO) {
    fs.writeFileSync(process.env.NOTAG_EXPRESS_DEMO, JSON.stringify({ initial, tomorrow, alternatePreview, alternateTomorrow, advanced }, null, 2));
  }
});

test('duas aberturas do painel e o caminho manual da mesma ocorrência usam uma única chave persistida', async (t) => {
  clock(t);
  const { base, records } = fakeDiscord();
  const template = favorite('Modelo teste de repetição', '22:00');
  const first = (await panel(base)).payload;
  const second = (await panel(base)).payload;
  const fromManual = await prepare(base, 'saved', { values: [String(template.id)] });
  const firstId = control(first, 'confirm');
  const secondId = control(second, 'confirm');
  assert.notEqual(firstId, secondId);
  assert.equal(firstId.split(':')[4], secondId.split(':')[4]);
  assert.equal(firstId.split(':')[4], control(fromManual.preview, 'confirm').split(':')[4]);
  assert.ok(firstId.length <= 100);
  const before = requestCount();
  await Promise.all([act(base, firstId), act(base, secondId), act(base, control(fromManual.preview, 'confirm'))]);
  assert.equal(records.sends, 1);
  assert.equal(records.roles, 1);
  assert.equal(requestCount(), before + 1);
  const existing = repo.getEventCreationRequest(firstId.split(':')[4], userId, guildId);
  assert.equal(audited(existing.id), 1);
  assert.match((await act(base, firstId)).payload.content, new RegExp(existing.event_code));
});

test('Discord edita e duplica o modelo existente sem regravar publicação ou composição', async (t) => {
  clock(t);
  const { base, records } = fakeDiscord();
  const original = favorite('Modelo Discord', '22:00');
  const details = await act(base, 'event_model:select', { values: [String(original.id)] });
  assert.match(details.payload.content, /22:00 UTC/);
  const { modal } = await act(base, `event_model:edit:${original.id}`);
  assert.equal(modal.components.length, 5);
  assert.equal(modal.components.at(-1).components[0].value, '22:00');
  const input = { name: 'Modelo revisado', title: 'Novo título', location: 'Ponte de Caerleon', description: 'Traga comida T8', favoriteTime: '00:15' };
  const edited = await act(base, modal.custom_id, input);
  assert.match(edited.payload.content, /00:15 UTC/);
  const nowSaved = repo.getSavedEventConfiguration(userId, original.id);
  assert.equal(nowSaved.title, input.title);
  assert.deepEqual(nowSaved.slots, JSON.parse(original.config_json).slots);
  assert.equal(repo.getEvent(original.source_event_id).title, fields.title);
  const copyModal = (await act(base, `event_model:duplicate:${original.id}`)).modal;
  assert.equal(copyModal.components.at(-1).components[0].value, undefined);
  await act(base, copyModal.custom_id, { ...input, name: 'Cópia Discord', favoriteTime: '' });
  const copy = repo.listAllSavedEventConfigurations(userId).find(({ name }) => name === 'Cópia Discord');
  assert.equal(copy.favorite_time_utc, null);
  assert.notEqual(copy.id, original.id);
  assert.equal(copy.config_json, repo.getSavedEventTemplate(userId, original.id).config_json);
  const denied = await act({ ...base, member: { id: userId } }, modal.custom_id, input);
  assert.match(denied.reply.content, /permissão/);
  assert.equal(records.sends, 0);
});

async function siteHarness(t, base, roleFor = () => require('../src/config/ids').roles.staff) {
  const guild = base.guild;
  const client = { ...base.client, guilds: { fetch: async () => guild } };
  guild.members = { fetch: async (target) => {
    const id = target.user ?? target;
    return { id, guild, roles: { cache: new Map([[roleFor(id, target), {}]]) } };
  } };
  const server = http.createServer(createRequestHandler(client));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  function options(id) {
    const token = createSession({ id, username: 'Fixture' }, env.dashboardSessionSecret);
    const { csrf } = readSession(token, env.dashboardSessionSecret);
    return { csrf, headers: { cookie: `${SESSION_COOKIE}=${token}`, origin: new URL(env.dashboardBaseUrl).origin } };
  }
  function action(action, data, id = userId, csrfOverride, path = '/api/staff/pingcontent') {
    const { headers, csrf } = options(id);
    return fetch(baseUrl + path, { method: 'POST', headers, body: new URLSearchParams({ action, csrf: csrfOverride ?? csrf, ...data }) });
  }
  return { action, options, url: baseUrl + '/api/staff/pingcontent' };
}

test('site salva modelo, protege edição e duplicação com sessão e CSRF e atualiza o painel Discord', async (t) => {
  clock(t);
  const previous = fixture();
  const staffId = '100000000000000009';
  const { base, records } = fakeDiscord();
  const { action, options, url } = await siteHarness(t, base);
  const save = await action('save_config', { eventId: previous.id, name: 'Modelo salvo pelo site' });
  assert.equal(save.status, 200);
  const { result: saved } = await save.json();
  const input = { templateId: saved.id, revision: saved.revision, name: saved.name, title: 'DG do site', location: 'Portal', favoriteTime: '22:15' };
  assert.equal((await action('update_config', input, userId, 'incorreto')).status, 403);
  assert.equal((await action('update_config', input, staffId)).status, 404);
  assert.equal((await action('update_config', { ...input, favoriteTime: '24:00' })).status, 400);
  const update = await action('update_config', input);
  assert.equal(update.status, 200);
  const revision = (await update.json()).result.revision;
  const preview = (await panel(base)).payload;
  assert.match(preview.embeds[0].toJSON().description, /DG do site.*22:15 UTC/);
  assert.equal((await action('duplicate_config', input)).status, 409);
  const duplicate = await action('duplicate_config', { ...input, revision, name: 'Cópia site', favoriteTime: '' });
  assert.equal(duplicate.status, 200);
  assert.equal((await duplicate.json()).result.favoriteTime, null);
  const get = await fetch(url, { headers: options(userId).headers });
  assert.equal(get.status, 200);
  assert.ok((await get.json()).savedConfigurations.some(({ id, favoriteTime }) => id === saved.id && favoriteTime === '22:15'));
  assert.equal((await action('update_config', { ...input, revision, favoriteTime: '' })).status, 200);
  const stale = await act(base, control(preview, 'confirm'));
  assert.match(stale.reply.content, /modelo favorito mudou/);
  assert.equal(records.sends, 0);
});

test('edição aberta no Discord não sobrescreve revisão salva no site, nem o contrário', async (t) => {
  clock(t);
  const { base } = fakeDiscord();
  const { action } = await siteHarness(t, base);
  const model = favorite('Conflito de modelos', '22:20');
  const { modal } = await act(base, `event_model:edit:${model.id}`);
  const discordFields = { name: model.name, title: 'Atualizado no Discord', location: model.location, favoriteTime: '22:20' };
  const webFields = { ...discordFields, templateId: model.id, revision: model.edit_revision, title: 'Atualizado no site' };
  const saved = await action('update_config', webFields);
  assert.equal(saved.status, 200);
  const staleDiscord = await act(base, modal.custom_id, discordFields);
  assert.match(staleDiscord.reply.content, /modelo foi alterado/);
  const refreshed = (await act(base, `event_model:edit:${model.id}`)).modal;
  assert.match((await act(base, refreshed.custom_id, discordFields)).payload.content, /Atualizado no Discord/);
  const staleSite = await action('update_config', { ...webFields, revision: (await saved.json()).result.revision });
  assert.equal(staleSite.status, 409);
  assert.equal((await action('save_config', { name: model.name, eventId: model.source_event_id })).status, 409);
  assert.equal(repo.getSavedEventTemplate(userId, model.id).title, discordFields.title);
});

test('publicação expressa local usa a chave do Discord e recusa se a permissão caiu desde a leitura', async (t) => {
  clock(t);
  const { base, records } = fakeDiscord();
  const owner = base.guild.ownerId;
  const staff = require('../src/config/ids').roles.staff;
  const member = require('../src/config/ids').roles.member;
  const staffId = '100000000000000010';
  const { action, options, url } = await siteHarness(t, base, (id, target) => id === staffId && target.force ? member : staff);
  const model = favorite('Expressão conjunta', '22:00');
  const disallowed = favorite('Outro autor', '22:00', { creatorId: staffId });
  const noStaff = await fetch(url);
  assert.equal(noStaff.status, 401);
  assert.equal((await fetch(url, { headers: options(staffId).headers })).status, 200);
  const input = { templateId: model.id, revision: model.edit_revision, date: '05/12/2026', time: '22:00',
    description: 'IP 1.300', tank: '1', healer: '1', support: '1', dps: '3' };
  assert.equal((await action('publish_express', { ...input, templateId: disallowed.id }, staffId)).status, 403);
  assert.equal((await action('publish_express', { ...input, templateId: disallowed.id }, owner)).status, 404);
  assert.equal((await action('publish_express', { ...input, revision: '0' })).status, 409);
  assert.equal((await action('publish_express', { ...input, dps: '20' })).status, 400);
  const discord = (await panel(base)).payload;
  const published = await action('publish_express', input);
  assert.equal(published.status, 200);
  const { result } = await published.json();
  assert.equal(result.matchesPreview, true);
  const event = repo.getEventByCode(result.code);
  assert.equal(event.description, input.description);
  assert.equal(event.dps_slots, 3);
  assert.equal(repo.listCustomEventSlots(event.id).length, 6);
  assert.equal(repo.getSavedEventTemplate(userId, model.id).requirements, fields.description);
  assert.match((await act(base, control(discord, 'confirm'))).payload.content, new RegExp(result.code));
  const replay = await action('publish_express', { ...input, description: 'Outro texto' });
  assert.equal((await replay.json()).result.matchesPreview, false);
  assert.equal(records.sends, 1);
  assert.equal(audited(event.id), 1);
});

test('informações de evento publicado sincronizam pelo mesmo serviço e formulário desatualizado recebe conflito', async (t) => {
  clock(t);
  const { base, messages } = fakeDiscord();
  const { action } = await siteHarness(t, base);
  const model = favorite('Publicação editável', '21:00');
  const input = { templateId: model.id, revision: model.edit_revision, date: '05/12/2026', time: '21:00',
    description: 'Prévia original', tank: '1', healer: '1', support: '0', dps: '2' };
  const created = (await (await action('publish_express', input)).json()).result;
  const original = repo.getEventByCode(created.code);
  const discordModal = (await act(base, `event:edit_info:${original.id}:main`, { button: true })).modal;
  const webFields = { eventId: original.id, revision: original.edit_revision, title: original.title, description: 'Alterado no site', location: original.location,
    scheduledTime: original.scheduled_time, contentType: original.content_type, audience: 'public',
    tankSlots: '1', healerSlots: '1', supportSlots: '0', dpsSlots: '2' };
  const edit = await action('edit', webFields, userId, undefined, '/api/staff/events');
  assert.equal(edit.status, 200, JSON.stringify(await edit.json()));
  assert.match(messages.get(original.message_id).payload.embeds[0].toJSON().description, /Alterado no site/);
  const stale = await act(base, discordModal.custom_id, { modal: true, title: original.title, description: 'Formulário antigo' });
  assert.match(stale.payload.content, /evento mudou/);
  const fresh = (await act(base, `event:edit_info:${original.id}:main`, { button: true })).modal;
  const edited = await act(base, fresh.custom_id, {
    modal: true, title: original.title, description: 'Alterado no Discord', location: original.location, scheduledTime: original.scheduled_time
  });
  assert.match(edited.payload.content, /atualizado/);
  const staleSite = await action('edit', { ...webFields, revision: original.edit_revision + 1 }, userId, undefined, '/api/staff/events');
  assert.equal(staleSite.status, 409);
  assert.equal(repo.getEvent(original.id).description, 'Alterado no Discord');
});

function seriesContext(base) {
  return { actorId: base.user.id, guildId: base.guildId, member: base.member };
}

function seriesInput(model, overrides = {}) {
  return { templateId: model.id, templateRevision: model.edit_revision,
    start: '2026-12-05', end: '2026-12-14', days: ['6', '1'], times: '22:00, 23:00',
    ...overrides };
}

function seriesAction(harness, action, input = {}, actor) {
  return harness.action(`series_${action}`, { payload: JSON.stringify(input) }, actor);
}

test('recorrência UTC grava todos os rascunhos, sobrevive a novo processo e impede sobreposição', async (t) => {
  clock(t);
  const { base, records } = fakeDiscord();
  const ctx = seriesContext(base);
  const model = favorite('Programação de duas semanas', '22:00');
  const before = requestCount();
  const data = series.create(ctx, seriesInput(model));
  assert.equal(data.status, 'draft');
  assert.equal(data.occurrences.length, 8);
  assert.equal(data.occurrences[0].at, '2026-12-05T22:00:00.000Z');
  assert.equal(data.occurrences.at(-1).at, '2026-12-14T23:00:00.000Z');
  assert.equal(series.create(ctx, seriesInput(model, { times: ['23:00', '22:00', '22:00'], days: [1, 6] })).id, data.id);
  assert.throws(() => series.create(ctx, seriesInput(model, { end: '2026-12-10' })), { statusCode: 409 });
  assert.throws(() => series.create(ctx, seriesInput(model, { start: '31/11/2026' })), /Data inválida/);
  assert.throws(() => series.create(ctx, seriesInput(model, { times: '24:00' })), /HH:mm/);
  assert.throws(() => series.create(ctx, seriesInput(model, { end: '2027-12-05' })), /12 semanas/);
  assert.throws(() => series.create(ctx, seriesInput(model, { end: '2027-01-05', days: [0, 1, 2, 3, 4, 5, 6] })), /40 ocorrências/);
  assert.throws(() => series.get({ ...ctx, member: { id: userId } }, data.id), { statusCode: 403 });
  const restored = execFileSync(process.execPath, ['-e', `
    const service = require('./src/modules/events/eventSeries.service');
    const ctx = JSON.parse(process.argv[1]);
    const series = service.get(ctx, Number(process.argv[2]), new Date(process.argv[3]));
    process.stdout.write(JSON.stringify(series));
  `, JSON.stringify(ctx), String(data.id), new Date(now).toISOString()], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(restored), data);
  await series.processDue(base.client);
  assert.equal(requestCount(), before);
  assert.equal(records.sends, 0);
});

test('Discord e site disputam pela mesma revisão de série e tratam exceções individuais', async (t) => {
  clock(t);
  const { base, records } = fakeDiscord();
  const model = favorite('Série compartilhada', '22:00');
  const harness = await siteHarness(t, base);
  const entry = (await act(base, 'event_series:open')).reply;
  assert.match(entry.content, /24 horas/);
  const { payload: menu } = await act(base, 'event_series:new');
  assert.ok(menu.components[0].toJSON().components[0].options.some((item) => item.value === `${model.id}:${model.edit_revision}`));
  const daySelect = (await act(base, 'event_series:model', { values: [`${model.id}:${model.edit_revision}`] })).payload;
  const dayId = daySelect.components[0].toJSON().components[0].custom_id;
  const modal = (await act(base, dayId, { values: ['6', '1'] })).modal;
  const input = seriesInput(model);
  const draft = await act(base, modal.custom_id, { start: input.start, end: input.end, times: input.times });
  assert.match(draft.payload.embeds[0].toJSON().description, /23:00 UTC/);
  assert.match(draft.payload.embeds[0].toJSON().description, /<t:/);
  const webCreation = await seriesAction(harness, 'create', input);
  const { result: data } = await webCreation.json();
  const start = data.occurrences[0];
  const edited = await seriesAction(harness, 'occurrence', { id: data.id, revision: data.revision,
    occurrenceId: start.id, date: '2026-12-05', time: '21:30', description: 'Encontro mais cedo' });
  assert.equal(edited.status, 200);
  const { result: moved } = await edited.json();
  const stale = await act(base, `event_series:confirm:${data.id}:${data.revision}`);
  assert.match(stale.reply.content, /já foi alterada/);
  const next = data.occurrences[1];
  const cancel = await act(base, `event_series:cancel:${data.id}:${moved.revision}:${next.id}`);
  assert.match(cancel.payload.embeds[0].toJSON().description, /Cancelada/);
  const after = (await (await seriesAction(harness, 'get', { id: data.id })).json()).result;
  assert.equal(after.occurrences[0].description, 'Encontro mais cedo');
  assert.equal(after.occurrences[1].state, 'cancelled');
  assert.equal((await seriesAction(harness, 'suspend', { id: data.id, revision: moved.revision })).status, 409);
  assert.equal((await seriesAction(harness, 'get', { id: data.id }, 'different-member')).status, 404);
  const missingRevision = await seriesAction(harness, 'confirm', { id: data.id });
  assert.equal(missingRevision.status, 409);
  assert.equal(records.sends, 0);
});

test('agendador concorre sem duplicar, reconcilia envio ambíguo e preserva eventos concluídos', async (t) => {
  clock(t);
  t.mock.method(console, 'error', () => {});
  let accepted;
  const { base, records, messages } = fakeDiscord({
    async sender(message, stored) {
      if (!accepted) {
        accepted = message;
        throw new Error('timeout depois de aceitar');
      }
      stored.set(message.id, message);
      return message;
    }
  });
  const ctx = seriesContext(base);
  const template = favorite('Retomada persistente', '22:00');
  const input = seriesInput(template, { times: '22:00' });
  const draft = series.create(ctx, input);
  const confirmed = series.setState(ctx, draft.id, draft.revision, 'active');
  const before = requestCount();
  const fixed = () => new Date(now);
  await Promise.all([series.processDue(base.client, { clock: fixed }), series.processDue(base.client, { clock: fixed })]);
  assert.equal(records.sends, 1);
  assert.equal(requestCount(), before + 1);
  assert.equal(series.get(ctx, draft.id).occurrences[0].state, 'verifying');
  const row = seriesRepo.occurrence(draft.occurrences[0].id);
  assert.ok(row.next_attempt_at);
  messages.set(accepted.id, accepted);
  const freshModulePath = require.resolve('../src/modules/events/eventSeries.service');
  delete require.cache[freshModulePath];
  const restarted = require(freshModulePath);
  await restarted.processDue(base.client, { clock: () => new Date(now + 2 * 60_000) });
  const published = restarted.get(ctx, draft.id).occurrences[0];
  assert.equal(published.state, 'published');
  assert.equal(records.sends, 1);
  assert.equal(audited(published.eventId), 1);
  repo.updateEvent(published.eventId, { status: 'finished' });
  const completed = repo.getEvent(published.eventId);
  const finances = db.prepare('SELECT * FROM balance_transactions').all();
  const revised = restarted.editRule(ctx, draft.id, confirmed.revision, { ...input, days: ['1'], times: '21:00' });
  assert.equal(revised.status, 'draft');
  assert.ok(revised.occurrences.some((item) => item.eventId === published.eventId));
  assert.throws(() => restarted.editOccurrence(ctx, draft.id, revised.revision, published.id, { cancel: true }), { statusCode: 409 });
  restarted.setState(ctx, draft.id, revised.revision, 'suspended');
  await restarted.processDue(base.client, { clock: () => new Date('2026-12-07T20:00:00Z') });
  assert.equal(records.sends, 1);
  assert.deepEqual(repo.getEvent(published.eventId), completed);
  assert.deepEqual(db.prepare('SELECT * FROM balance_transactions').all(), finances);
});

test('suspensão vence reserva simultânea e falha antes do envio recomeça com a mesma chave', async (t) => {
  clock(t);
  const { base, records } = fakeDiscord();
  const ctx = seriesContext(base);
  const model = favorite('Suspensão concorrente', '22:00');
  const draft = series.create(ctx, seriesInput(model, { times: '22:00' }));
  const active = series.setState(ctx, draft.id, draft.revision, 'active');
  const realFetch = base.guild.channels.fetch;
  let entered;
  let resume;
  const blocked = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { resume = resolve; });
  base.guild.channels.fetch = async (...args) => { entered(); await gate; return realFetch(...args); };
  const before = requestCount();
  const job = series.processDue(base.client);
  await blocked;
  const suspended = series.setState(ctx, draft.id, active.revision, 'suspended');
  resume();
  await job;
  assert.equal(requestCount(), before);
  assert.equal(records.sends, 0);
  base.guild.channels.fetch = async () => { throw new Error('fórum temporariamente indisponível'); };
  series.setState(ctx, draft.id, suspended.revision, 'active');
  const logger = { error: t.mock.fn() };
  await series.processDue(base.client, { logger });
  assert.equal(logger.error.mock.callCount(), 1);
  assert.equal(series.get(ctx, draft.id).occurrences[0].state, 'retry');
  assert.equal(requestCount(), before);
  base.guild.channels.fetch = realFetch;
  await series.processDue(base.client, { clock: () => new Date(now + 2 * 60_000) });
  assert.equal(series.get(ctx, draft.id).occurrences[0].state, 'published');
  assert.equal(requestCount(), before + 1);
  assert.equal(records.sends, 1);
});

test('alterar uma ocorrência ativa exige reconfirmar só aquela data e conserva o restante', async (t) => {
  clock(t);
  const { base, records } = fakeDiscord();
  const ctx = seriesContext(base);
  const model = favorite('Ajuste individual ativo', '22:00');
  const draft = series.create(ctx, seriesInput(model, { end: '2026-12-05', days: ['6'] }));
  const active = series.setState(ctx, draft.id, draft.revision, 'active');
  const edited = series.editOccurrence(ctx, active.id, active.revision, active.occurrences[0].id, {
    date: '2026-12-05', time: '21:00'
  });
  assert.equal(edited.status, 'active');
  assert.equal(edited.occurrences[0].requiresConfirmation, true);
  assert.equal(edited.occurrences[1].requiresConfirmation, false);
  await series.processDue(base.client);
  assert.equal(records.sends, 1);
  assert.deepEqual(series.get(ctx, active.id).occurrences.map((item) => item.state), ['draft', 'published']);
  const reconfirmed = series.setState(ctx, edited.id, edited.revision, 'active');
  assert.equal(reconfirmed.occurrences[0].requiresConfirmation, false);
  await series.processDue(base.client);
  assert.equal(records.sends, 2);
});
