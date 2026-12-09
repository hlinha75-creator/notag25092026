const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { Collection, ModalSubmitFields } = require('discord.js');

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'notag-group-preset-'));
process.env.DATABASE_PATH = path.join(directory, 'fixture.sqlite');
const ids = require('../src/config/ids');
const { getDatabase } = require('../src/database/connection');
const { migrate } = require('../src/database/migrate');
const repo = require('../src/modules/events/events.repository');
const voiceRepo = require('../src/modules/voice/voice.repository');
const { upsertSetupPanels } = require('../src/modules/setup/panels');
const { handleInteraction } = require('../src/interactions/router');
const { scheduleFromInput } = require('../src/modules/events/groupPreset');
const db = getDatabase();
migrate();
test.after(() => { db.close(); fs.rmSync(directory, { recursive: true, force: true }); });

const organizer = '100000000000000001';
const guildId = '100000000000000002';
const botId = '100000000000000003';
const image = 'https://example.com/grupo.png';
const maps = {
  M: 'T4_MAIN_HAMMER', I: 'T4_MAIN_MACE_HELL', Q: 'T4_2H_AXE_AVALON', H: 'T4_2H_MACE',
  C: 'T4_2H_HOLYSTAFF_HELL', P: 'T4_2H_NATURESTAFF_HELL', R: 'T4_MAIN_NATURESTAFF_AVALON',
  S: 'T4_MAIN_CURSEDSTAFF_AVALON', E: 'T4_2H_ENIGMATICSTAFF', X: 'T4_2H_ICECRYSTAL_UNDEAD',
  B: 'T4_2H_BOW_KEEPER', F: 'T4_2H_INFERNOSTAFF_MORGANA', A: 'T4_2H_SHAPESHIFTER_AVALON',
  W: 'T4_2H_REPEATINGCROSSBOW_UNDEAD', U: 'T4_2H_BOW_AVALON'
};
const compositions = {
  5: 'ICSXB', 7: 'ICSXBFA', 8: 'ICPSXBFA', 10: 'MICRSEXBFA',
  11: 'MIHCRSEXBFA', 20: 'MIQCCRSEBFAWUUUUUUUU', 21: 'MIQHCCRSEBFAWUUUUUUUU'
};
const schedule = '20:30';

function fakeDiscord() {
  const messages = new Map();
  const channel = {
    id: ids.channels.participate,
    isTextBased: () => true,
    messages: { fetch: async (query) => typeof query === 'string' ? messages.get(query) : messages },
    async send(payload) {
      const message = {
        id: String(messages.size + 1), payload, author: { id: botId },
        components: payload.components.map((row) => row.toJSON()),
        async edit(next) { this.payload = next; return this; }
      };
      messages.set(message.id, message);
      return message;
    }
  };
  const guild = {
    ownerId: organizer,
    emojis: { cache: new Collection() },
    roles: { create: async () => ({ id: 'test-role' }), fetch: async () => null },
    members: { fetch: async () => null },
    channels: { fetch: async () => null }
  };
  const client = {
    user: { id: botId },
    channels: { fetch: async () => channel },
    guilds: { cache: new Map([[ids.guildId, guild]]) }
  };
  return { guild, client, messages, channel };
}

async function act(fixture, customId, { user = organizer, id = '100000000000000004', fields, values, failEmoji = false } = {}) {
  const output = {};
  const input = {
    ...fixture, id, guildId, customId, user: { id: user }, member: { id: user, guild: fixture.guild }, fields, values,
    isChatInputCommand: () => false, isChannelSelectMenu: () => false, isUserSelectMenu: () => false,
    isButton: () => !fields && !values,
    isModalSubmit: () => Boolean(fields),
    isStringSelectMenu: () => Boolean(values),
    reply: async (payload) => {
      if (failEmoji && JSON.stringify(payload).includes('"emoji"')) {
        output.rejectedEmoji = true;
        throw Object.assign(new Error('COMPONENT_INVALID_EMOJI'), { code: 50035 });
      }
      output.payload = payload;
    },
    deferReply: async () => { input.deferred = true; },
    update: async (payload) => { output.payload = payload; },
    deferUpdate: async () => { input.deferred = true; },
    editReply: async (payload) => { output.payload = payload; },
    showModal: async (modal) => { output.modal = modal.toJSON(); }
  };
  await handleInteraction(input);
  return output;
}

function submit(size, groupImage = image) {
  return new ModalSubmitFields(Object.entries({ title: 'Teste da composição', description: 'Preparem a build.', schedule, image: groupImage })
    .map(([customId, value]) => ({ component: { customId, type: 4, value } }))
    .concat({ component: { customId: 'size', type: 3, values: [String(size)] } }));
}

test('painel oferece Teste ao lado de Criar Evento e preserva o menu original', async () => {
  const fixture = fakeDiscord();
  await upsertSetupPanels({
    channels: { fetch: async (id) => id === ids.channels.createEvent ? fixture.channel : null }
  });
  const buttons = fixture.messages.get('1').components[0].components;
  assert.deepEqual(buttons.slice(0, 2).map(({ label }) => label), ['Criar Evento', 'Teste']);
  const { modal } = await act(fixture, buttons[1].custom_id);
  assert.match(modal.components[2].label, /UTC/);
  assert.match(modal.components[2].description, /hoje ou amanhã/);
  assert.equal(modal.components[2].component.max_length, 5);
  assert.equal(modal.components[3].component.required, false);
  assert.deepEqual(modal.components[4].component.options.map(({ value }) => Number(value)), [5, 7, 8, 10, 11, 20, 21]);
  const denied = await act(fixture, buttons[1].custom_id, { user: 'guest' });
  assert.match(denied.payload.content, /permissão/);
  const existing = await act(fixture, buttons[0].custom_id);
  assert.ok(existing.payload.components.length);
  assert.equal(existing.modal, undefined);
});

test('hora UTC escolhe hoje ou amanhã e dois ou três dígitos somam minutos', () => {
  const now = new Date('2026-12-31T23:53:22Z');
  assert.equal(scheduleFromInput('23:55', now), '31/12/2026 23:55 UTC');
  assert.equal(scheduleFromInput('20:30', now), '01/01/2027 20:30 UTC');
  assert.equal(scheduleFromInput('15', now), '01/01/2027 00:08:22 UTC');
  assert.equal(scheduleFromInput('120', now), '01/01/2027 01:53:22 UTC');
  assert.equal(scheduleFromInput('999', now), '01/01/2027 16:32:22 UTC');
  for (const invalid of ['00', '000', '8', '1500', '24:00', '12:60', '01/01/2027 20:30']) {
    assert.throws(() => scheduleFromInput(invalid, now), /HH:mm/);
  }
});

test('sete composições publicam com ordem, horário, imagem e reserva persistente por confirmação', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-09T19:55:00Z') });
  const fixture = fakeDiscord();
  const t8Emojis = [...compositions[5]].map((key, index) => ({
    name: maps[key].replace('T4_', 'T8_'), id: String(200000000000000100n + BigInt(index))
  }));
  const hammerEmoji = { name: 'cta_t4_main_hammer', id: '200000000000000099' };
  const guildHammerEmoji = { name: 'Martelo_de_uma_mao', id: '200000000000000098' };
  const guildIncubusEmoji = { name: 'nome_local_diferente', id: '1517096493457342474' };
  for (const [size, expected] of Object.entries(compositions)) {
    const assignedEmoji = size === '11' ? hammerEmoji : size === '21' ? guildHammerEmoji : null;
    fixture.client.application = { emojis: { cache: size === '11' ? [hammerEmoji] : [] } };
    fixture.guild.emojis.cache = new Collection(size === '21'
      ? [[guildHammerEmoji.id, guildHammerEmoji], [guildIncubusEmoji.id, guildIncubusEmoji]] : []);
    fixture.guild.emojis.fetch = async () => {
      if (size === '5') for (const emoji of t8Emojis) fixture.guild.emojis.cache.set(emoji.id, emoji);
    };
    const id = `2000000000000000${size}`;
    const { modal } = await act(fixture, 'group_preset:open', { id });
    const publish = () => act(fixture, modal.custom_id, { fields: submit(size, size === '7' ? '' : image) });
    const before = fixture.messages.size;
    await Promise.all([publish(), publish()]);
    assert.match((await publish()).payload.content, /publicado/);
    assert.equal(fixture.messages.size, before + 1);
    const event = repo.getEventCreationRequest(`preset-${id}`, organizer, guildId);
    assert.equal(event.status, 'created');
    assert.equal(event.scheduled_time, `09/12/2026 ${schedule} UTC`);
    const slots = repo.listCustomEventSlots(event.id);
    assert.equal(slots.length, Number(size));
    assert.deepEqual(slots.map((slot) => slot.build_key), [...expected].map((key) => maps[key]));
    if (size === '5') assert.deepEqual(slots.map((slot) => slot.role), ['tank', 'healer', 'support', 'dps', 'dps']);
    const announcement = fixture.messages.get(event.message_id).payload.embeds[0].toJSON();
    assert.equal(announcement.image?.url, size === '7' ? undefined : image);
    const epoch = Date.parse('2026-12-09T20:30:00Z') / 1000;
    assert.ok(announcement.description.includes(`<t:${epoch}:F>`));
    assert.ok(announcement.description.includes(`<t:${epoch}:R>`));
    assert.match(announcement.description, /Preparem a build.*UTC/s);
    if (size === '5') {
      const menu = (await act(fixture, `group_preset:choose:${event.id}`)).payload.components[0].toJSON();
      for (const [index, emoji] of t8Emojis.entries()) {
        const line = announcement.fields[0].value.split('\n')[index];
        assert.ok(line.includes(`<:${emoji.name}:${emoji.id}>`), line);
        assert.equal(menu.components[0].options[index].emoji.id, emoji.id);
      }
    }
    const hammerSlots = slots.filter((slot) => slot.build_key === maps.M);
    const hasHammer = ['10', '11', '20', '21'].includes(size);
    assert.equal(hammerSlots.length, hasHammer ? 1 : 0);
    if (hasHammer) {
      const [hammer] = hammerSlots;
      assert.equal(hammer.slot_label, 'Martelo de uma mão');
      assert.equal(hammer.role, 'tank');
      const line = announcement.fields.flatMap(({ value }) => value.split('\n'))
        .find((value) => value.includes('Martelo de uma mão'));
      assert.match(line, /Martelo de uma mão · 0\/1/);
      assert.doesNotMatch(line, /1517096973352702032|HAMMER_CRYSTAL/);
      const menu = (await act(fixture, `group_preset:choose:${event.id}`)).payload.components[0].toJSON();
      const option = menu.components[0].options.find(({ value }) => value === maps.M);
      assert.equal(option.label, 'Martelo de uma mão · 0/1');
      assert.equal(option.description, 'Tank');
      if (assignedEmoji) {
        assert.ok(line.includes(`<:${assignedEmoji.name}:${assignedEmoji.id}>`));
        assert.equal(option.emoji.id, assignedEmoji.id);
      } else {
        assert.match(line, /render\.albiononline\.com\/v1\/item\/T8_MAIN_HAMMER\.png/);
        assert.equal(option.emoji, undefined);
      }
    }
    if (size === '21') {
      assert.match(announcement.fields[0].value, /<:nome_local_diferente:1517096493457342474>/);
      const choose = `group_preset:choose:${event.id}`;
      const retry = await act(fixture, choose, { failEmoji: true });
      assert.equal(retry.rejectedEmoji, true);
      assert.ok(retry.payload.components[0].toJSON().components[0].options.every(({ emoji }) => !emoji));
      fixture.guild.emojis.cache.clear();
      const withoutEmojis = await act(fixture, choose);
      assert.ok(withoutEmojis.payload.components[0].toJSON().components[0].options.every(({ emoji }) => !emoji));
    }
  }
});

test('confirmação recupera o anúncio se o Discord aceitar o envio e a resposta se perder', async (t) => {
  const fixture = fakeDiscord();
  const send = fixture.channel.send.bind(fixture.channel);
  fixture.channel.send = async (payload) => {
    await send(payload);
    throw new Error('Resposta simulada perdida');
  };
  const logged = t.mock.method(console, 'error', () => {});
  const { modal } = await act(fixture, 'group_preset:open', { id: '400000000000000005' });
  const publish = () => act(fixture, modal.custom_id, { fields: submit(5) });
  assert.match((await publish()).payload.content, /publicado/);
  assert.match((await publish()).payload.content, /publicado/);
  assert.equal(fixture.messages.size, 1);
  assert.equal(logged.mock.callCount(), 1);
});

test('arma esgotada mantém a vaga de origem, disputa é única, troca e saída liberam as vagas', async () => {
  const fixture = fakeDiscord();
  const { modal } = await act(fixture, 'group_preset:open', { id: '300000000000000021' });
  await act(fixture, modal.custom_id, { fields: submit(21) });
  const event = repo.getEventCreationRequest('preset-300000000000000021', organizer, guildId);
  const select = (user, weapon) => act(fixture, `group_preset:weapon:${event.id}`, { user, values: [weapon] });
  for (let i = 0; i < 7; i++) await select(`regular-${i}`, maps.U);
  await select('first', maps.B);
  await select('second', maps.A);
  const outcomes = await Promise.all(['first', 'second'].map((user) => select(user, maps.U)));
  assert.equal(outcomes.filter(({ payload }) => /Vaga reservada/.test(payload.content)).length, 1);
  const loser = /Vaga reservada/.test(outcomes[0].payload.content) ? 'second' : 'first';
  const winner = loser === 'first' ? 'second' : 'first';
  assert.equal(repo.getParticipant({ eventId: event.id, discordId: loser }).custom_weapon_key, loser === 'first' ? maps.B : maps.A);
  const announce = () => fixture.messages.get(event.message_id).payload.embeds[0].toJSON().fields.map(({ value }) => value).join('\n');
  assert.match(announce(), /Fura Brumas · 8\/8/);
  const menu = (await act(fixture, `group_preset:choose:${event.id}`, { user: loser })).payload.components[0].toJSON();
  assert.equal(menu.components[0].options.some(({ value }) => value === maps.U), false);
  await act(fixture, `group_preset:leave:${event.id}`, { user: winner });
  assert.match(announce(), /Fura Brumas · 7\/8/);
  await select(loser, maps.U);
  assert.match(announce(), /Fura Brumas · 8\/8/);
  assert.match(announce(), loser === 'first' ? /Badon · 0\/1/ : /Águia · 0\/1/);

  const startedAt = new Date(Date.now() - 60000).toISOString();
  repo.updateEvent(event.id, { status: 'running', started_at: startedAt, voice_channel_id: 'voice-fixture' });
  db.prepare('UPDATE event_participants SET joined_at = ? WHERE event_id = ? AND discord_id = ?').run(startedAt, event.id, loser);
  repo.startVoiceSession({ eventId: event.id, discordId: loser, joinedAt: startedAt });
  await act(fixture, `group_preset:leave:${event.id}`, { user: loser });
  const paused = repo.getParticipant({ eventId: event.id, discordId: loser });
  assert.equal(paused.is_paused, 1);
  assert.equal(paused.custom_slot_index, null);
  assert.ok(paused.calculated_seconds >= 60);
  assert.equal(repo.getOpenVoiceSession({ eventId: event.id, discordId: loser }), undefined);
  assert.match(announce(), /Fura Brumas · 7\/8/);
  const returned = new Date().toISOString();
  const ended = new Date(Date.parse(returned) + 120000).toISOString();
  voiceRepo.startSession({
    discordId: loser, discordName: loser, channelId: 'voice-fixture', channelName: 'Evento',
    categoryId: '', categoryName: '', joinedAt: returned
  });
  voiceRepo.closeOpenSession({ discordId: loser, leftAt: ended });
  repo.updateEvent(event.id, { ended_at: ended });
  repo.refreshParticipantSeconds(event.id);
  assert.equal(repo.getParticipant({ eventId: event.id, discordId: loser }).calculated_seconds, paused.calculated_seconds);
});

test('gerenciador duplica composição, preserva eventos e escolhe emoji por servidor', async () => {
  const fixture = fakeDiscord();
  const manage = 'group_preset:manage';
  const denied = await act(fixture, manage, { user: 'guest' });
  assert.match(denied.payload.content, /permissão/);
  const catalog = require('../src/modules/events/guildPresets');
  const open = async () => {
    const { payload } = await act(fixture, manage);
    return payload.components[0].components[0].data.custom_id.split(':').pop();
  };
  const token = await open();
  const step = (action, args = {}) => act(fixture, manage + ':' + action + ':' + token, args);
  await step('model', { values: ['7'] });
  const copy = await step('copy');
  const lines = copy.modal.components[1].components[0].value;
  const fields = { getTextInputValue: key => key === 'name' ? '7 (PvP)' : lines.replace('1 | Tank | Incubus', '1 | Tank | Incubus PvP') };
  assert.match((await step('copied', { fields })).payload.content, /7 vagas/);
  await step('save');
  const model = catalog.list(guildId).find(m => m.name === '7 (PvP)');
  assert.ok(model);
  assert.equal(catalog.list('other-guild').some(m => m.key === model.key), false);
  assert.equal(catalog.list(guildId).find(m => m.key === '7').slots[0].value, 'Incubus');
  const iconToken = await open();
  const iconStep = (action, args = {}) => act(fixture, manage + ':' + action + ':' + iconToken, args);
  const custom = { id: '200000000000000111', name: 'meu_icone', available: true, roles: { cache: new Collection() } };
  const auto = { ...custom, id: '200000000000000112', name: 'T8_MAIN_MACE_HELL' };
  fixture.guild.emojis.cache = new Collection([[auto.id, auto], [custom.id, custom]]);
  fixture.guild.emojis.fetch = async () => fixture.guild.emojis.cache;
  await iconStep('icons');
  await iconStep('family', { values: ['mace'] });
  const picker = await iconStep('item', { values: [maps.I] });
  assert.equal(picker.payload.components[0].toJSON().components[0].options.length, 2);
  const preview = await iconStep('emoji', { values: [custom.id] });
  assert.match(preview.payload.content, /meu_icone/);
  await iconStep('saveicon');
  const id = '200000000000000125';
  const { modal } = await act(fixture, 'group_preset:open', { id });
  assert.ok(modal.components[4].component.options.some(o => o.label === model.name));
  await act(fixture, modal.custom_id, { fields: submit(model.key) });
  const event = repo.getEventCreationRequest('preset-' + id, organizer, guildId);
  const announcement = fixture.messages.get(event.message_id).payload;
  assert.match(announcement.embeds[0].toJSON().fields[0].value, /<:meu_icone:200000000000000111> \*\*Incubus PvP/);
  const changed = { ...model, name: 'PvP novo', slots: model.slots.slice(1) };
  catalog.save(guildId, changed);
  assert.throws(() => catalog.save(guildId, changed), /mudou/);
  catalog.setIcon(guildId, maps.I, null);
  assert.equal(repo.listPresetSlots(event.id).length, 7);
  const choose = await act(fixture, 'group_preset:choose:' + event.id);
  assert.equal(choose.payload.components[0].toJSON().components[0].options[0].emoji.id, custom.id);
});

test('índice reutiliza a mensagem, abre o painel e acompanha inscrição e cancelamento', async () => {
  const fixture = fakeDiscord();
  const previous = ids.channels.pingContent;
  fixture.channel.id = '200000000000000997';
  ids.channels.pingContent = fixture.channel.id;
  fixture.client.channels.fetch = async id => id === fixture.channel.id ? fixture.channel : null;
  try {
    const events = require('../src/modules/events/events.service');
    const [index, again] = await Promise.all([1, 2].map(() => events.syncPingContentIndex(fixture.client, fixture.channel)));
    assert.equal(index.id, again.id);
    const id = '200000000000000126';
    const { modal } = await act(fixture, 'group_preset:open', { id });
    await act(fixture, modal.custom_id, { fields: submit(5) });
    const event = repo.getEventCreationRequest('preset-' + id, organizer, guildId);
    const getIndex = () => index.payload.embeds[0].toJSON().description;
    assert.ok(getIndex().includes('/' + event.message_id + ')'));
    const panel = await act(fixture, 'group_preset:panel');
    assert.ok(panel.payload.components[0].components.some(b => b.data.custom_id === 'group_preset:manage'));
    await act(fixture, 'group_preset:weapon:' + event.id, { values: [maps.I] });
    assert.match(getIndex(), /1\/5/);
    const msg = fixture.messages.get(event.message_id);
    msg.delete = async () => fixture.messages.delete(msg.id);
    const cancel = 'event:cancel_modal:' + event.id + ':' + fixture.channel.id + ':' + msg.id;
    const fields = { getTextInputValue: () => 'Fim do teste' };
    await act(fixture, cancel, { user: 'guest', fields });
    assert.ok(fixture.messages.has(msg.id));
    await act(fixture, cancel, { fields });
    assert.equal(repo.getEvent(event.id).status, 'cancelled');
    assert.equal(fixture.messages.has(msg.id), false);
    assert.ok(!getIndex().includes('/' + msg.id + ')'));
  } finally {
    ids.channels.pingContent = previous;
  }
});
