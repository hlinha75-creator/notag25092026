const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { ChannelType } = require('discord.js');

process.env.DATABASE_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'notag-quick-voice-')), 'fixture.sqlite');
const ids = require('../src/config/ids');
require('../src/database/migrate').migrate();

test('waiting events warn after 30 minutes, survive restart and expire only after five more minutes', async () => {
  const db = require('../src/database/connection').getDatabase();
  let events = require('../src/modules/events/events.service');
  const repo = require('../src/modules/events/events.repository');
  const base = Date.UTC(2026, 11, 25, 23, 50);
  const create = db.prepare(`INSERT INTO events
    (event_code, creator_id, title, scheduled_time, message_id, created_at)
    VALUES (?, '123', 'Teste', ?, '555', '2026-12-25 23:00:00')`);
  const first = create.run('waiting1', '25/12/2026 23:50').lastInsertRowid;
  const second = create.run('waiting2', 'Ao lotar').lastInsertRowid;
  db.prepare('INSERT INTO slot_based_events(event_id, wait_minutes, deadline_at) VALUES (?,15,?)')
    .run(second, base + 15 * 60000);
  const notices = [];
  const client = {
    user: { id: '999' },
    users: { fetch: async () => ({ send: async payload => {
      notices.push(payload.content);
      return { id: '456' };
    } }) },
    guilds: { fetch: async () => null },
    channels: { fetch: async () => null }
  };
  const tick = minutes => events.checkEventStartWarnings(client, base + minutes * 60000);
  await tick(29);
  assert.equal(notices.length, 0);
  await Promise.all([tick(30), tick(30)]);
  assert.equal(notices.length, 1);
  assert.match(notices[0], /5 minutos/);
  delete require.cache[require.resolve('../src/modules/events/events.service')];
  events = require('../src/modules/events/events.service');
  await tick(34);
  assert.equal(repo.getEvent(first).status, 'created');
  await tick(35);
  await tick(36);
  assert.match(repo.getEvent(first).cancel_reason, /Não realizado/);
  assert.equal(repo.getEvent(first).started_at, null);
  assert.equal(repo.getReview(first), undefined);
  await tick(44);
  assert.equal(notices.length, 1);
  await tick(45);
  assert.equal(notices.length, 2);
  repo.updateEvent(second, { status: 'running', started_at: new Date(base + 46 * 60000).toISOString() });
  await tick(50);
  assert.equal(repo.getEvent(second).status, 'running');
  const third = create.run('waiting3', '23:50').lastInsertRowid;
  client.users.fetch = async () => { throw Object.assign(new Error('DM bloqueada'), { code: 50007 }); };
  client.channels.fetch = async () => ({ send: async () => { throw new Error('Sem acesso'); } });
  await tick(51);
  assert.equal(repo.getEvent(third).status, 'created');
  client.channels.fetch = async () => ({
    isTextBased: () => true, messages: { fetch: async () => null }, send: async () => ({ id: '789' })
  });
  await tick(60);
  await tick(64);
  assert.equal(repo.getEvent(third).status, 'created');
  await tick(65);
  await tick(66);
  assert.equal(repo.getEvent(third).status, 'cancelled');
  const outcomes = db.prepare("SELECT metadata FROM audit_logs WHERE type = 'event_not_held'").all();
  assert.equal(outcomes.length, 2);
  for (const row of outcomes) {
    const outcome = JSON.parse(row.metadata);
    assert.equal(outcome.lootTotal, 0);
    assert.equal(outcome.payment, false);
  }
});

test('!quickevent registers the message command and the selection handler', () => {
  assert.match(fs.readFileSync(path.join(__dirname, '../src/interactions/messageDispatcher.js'), 'utf8'), /quickVoiceEvent/);
  assert.match(fs.readFileSync(path.join(__dirname, '../src/interactions/router.js'), 'utf8'), /quickVoiceEvent/);
});

function fixture(dpsCount) {
  const author = { id: '100000000000000001', bot: false, username: 'Caller' };
  const notices = [];
  const responses = [];
  const created = [];
  const started = [];
  const voice = { id: '100000000000000002', type: ChannelType.GuildVoice, name: 'Sala de teste', members: new Map() };
  const guild = { id: ids.guildId, ownerId: author.id };
  const member = { id: author.id, user: author, guild, voice: { channel: voice } };
  voice.members.set(author.id, member);
  const dps = Array.from({ length: dpsCount }, (_, i) => String(100000000000000010n + BigInt(i)));
  for (const id of dps) voice.members.set(id, { id, user: { id } });
  const announcement = { id: '100000000000000003', edit: async (value) => notices.push(value.content) };
  const channel = { id: ids.channels.pingContent, send: async (value) => { notices.push(value.content); return announcement; } };
  const message = {
    id: '100000000000000004', author, member, guild, content: '!quickevent',
    client: { channels: { fetch: async () => channel } },
    reply: async (value) => { responses.push(value); return { id: '100000000000000005', edit: async (edit) => responses.push(edit) }; }
  };
  const state = { duringWait: () => {} };
  const service = {
    createEventFromFields: async (_interaction, fields) => {
      created.push(fields);
      return { id: 1, status: 'created', message_id: '100000000000000006', message_channel_id: channel.id, event_code: 'EVT-000001' };
    },
    startEventWithGuild: async (fields) => started.push(fields)
  };
  const command = require('../src/commands/quickVoiceEvent').createHandler({
    service, wait: async (ms) => { assert.equal(ms, 5000); await state.duringWait(); }, getEvent: () => null
  });
  return { command, message, voice, dps, notices, responses, created, started, state };
}

test('uses ten slots and checks the original candidates after five seconds', async () => {
  const f = fixture(7);
  f.state.duringWait = async () => {
    assert.match(f.notices[0], /5 segundos/);
    assert.equal(f.created.length, 0);
    await f.command.handleMessage({ ...f.message, id: '100000000000000008' });
    assert.match(f.responses.at(-1).content, /em preparação/);
    f.voice.members.delete(f.dps[0]);
    f.voice.members.set('100000000000000099', { id: '100000000000000099', user: {} });
  };
  await f.command.handleMessage(f.message);
  const event = f.created[0];
  assert.deepEqual([event.tankSlots, event.healerSlots, event.supportSlots, event.dpsSlots], [1, 1, 1, 7]);
  assert.equal(event.postChannelId, ids.channels.pingContent);
  assert.deepEqual(event.slotBased.slots.filter((slot) => slot.memberId).map((slot) => slot.memberId),
    [f.message.author.id, ...f.dps.slice(1)]);
  assert.equal(f.started[0].sourceVoiceId, f.voice.id);
  await f.command.handleMessage(f.message);
  assert.equal(f.created.length, 1);
});

test('eight DPS select the twenty-slot composition', async () => {
  const f = fixture(8);
  await f.command.handleMessage(f.message);
  const event = f.created[0];
  assert.deepEqual([event.tankSlots, event.healerSlots, event.supportSlots, event.dpsSlots], [2, 2, 2, 14]);
});

test('more than fourteen DPS wait for the caller and recheck only the chosen players', async () => {
  const f = fixture(16);
  await f.command.handleMessage(f.message);
  assert.equal(f.notices.length, 0);
  const menu = f.responses[0].components[0].toJSON().components[0];
  assert.equal(menu.min_values, 14);
  assert.equal(menu.max_values, 14);
  const selection = {
    customId: menu.custom_id, guildId: f.message.guild.id, member: f.message.member, user: f.message.author,
    values: f.dps.slice(2), message: { id: '100000000000000005' }, isUserSelectMenu: () => true,
    reply: async (response) => f.responses.push(response),
    update: async (response) => f.responses.push(response)
  };
  await f.command.handleInteraction({ ...selection, user: { id: f.dps[0] } });
  assert.equal(f.notices.length, 0);
  await f.command.handleInteraction({ ...selection, values: [...selection.values.slice(1), '100000000000000099'] });
  assert.equal(f.notices.length, 0);
  f.state.duringWait = () => { f.voice.members.delete(selection.values[0]); };
  await f.command.handleInteraction(selection);
  await f.command.handleInteraction(selection);
  assert.equal(f.created.length, 1);
  assert.deepEqual(f.created[0].slotBased.slots.filter((slot) => slot.role === 'dps' && slot.memberId).map((slot) => slot.memberId), selection.values.slice(1));
  assert.equal(f.started.length, 1);
});

test('caller leaving the call cancels the countdown before creating the event', async () => {
  const f = fixture(3);
  f.state.duringWait = () => { f.voice.members.delete(f.message.author.id); };
  await f.command.handleMessage(f.message);
  assert.deepEqual(f.created, []);
  assert.match(f.notices.at(-1), /cancelado/i);
});

test('a fresh handler cannot confirm a selection abandoned by a restart', async () => {
  const f = fixture(16);
  await f.command.handleMessage(f.message);
  const menu = f.responses[0].components[0].toJSON().components[0];
  const restarted = require('../src/commands/quickVoiceEvent').createHandler();
  await restarted.handleInteraction({
    customId: menu.custom_id, guildId: f.message.guild.id, isUserSelectMenu: () => true,
    reply: async (response) => f.responses.push(response)
  });
  assert.match(f.responses.at(-1).content, /expirou/);
  assert.equal(f.notices.length, 0);
  assert.equal(f.created.length, 0);
});

test('publishes and starts once through the real services after a Discord publication timeout', async () => {
  const f = fixture(2);
  const { message, voice } = f;
  const repo = require('../src/modules/events/events.repository');
  const stored = new Map();
  const moved = [];
  const botId = '100000000000000200';
  const eventVoiceId = '100000000000000201';
  const chat = [];
  const chatChannel = {
    id: ids.channels.notagChat,
    send: async (payload) => {
      chat.push(payload);
      return { id: '100000000000000210' };
    }
  };
  let publications = 0;
  let voiceCreates = 0;
  let count = 0;
  for (const member of voice.members.values()) {
    member.voice = { ...member.voice, channelId: voice.id, setChannel: async (id) => moved.push([member.id, id]) };
    member.roles = { add: async () => {} };
  }
  message.guild.members = { cache: voice.members, fetch: async (id) => voice.members.get(id) };
  message.guild.roles = { create: async () => ({ id: '100000000000000202' }) };
  message.guild.channels = {
    create: async () => {
      voiceCreates++;
      voice.members.get(f.dps[1]).voice.channelId = '100000000000000203';
      return { id: eventVoiceId };
    }
  };
  const channel = {
    id: ids.channels.pingContent,
    messages: { fetch: async (query) => typeof query === 'string' ? stored.get(query) : stored },
    send: async (payload) => {
      const sent = {
        id: String(100000000000000300n + BigInt(++count)), payload, author: { id: botId },
        async edit(next) { this.payload = next; return this; }
      };
      stored.set(sent.id, sent);
      if (payload.nonce && !payload.nonce.startsWith('qv-')) {
        publications++;
        throw new Error('Fixture: Discord aceitou o envio antes do timeout');
      }
      return sent;
    }
  };
  message.client.user = { id: botId };
  message.guild.emojis = { cache: new Map([['1517096493457342474', { id: '1517096493457342474', name: 'Incubus' }]]) };
  message.client.guilds = { cache: new Map([[ids.guildId, message.guild]]), fetch: async () => message.guild };
  message.client.channels.fetch = async (id) => id === channel.id ? channel : id === chatChannel.id ? chatChannel : null;
  const command = require('../src/commands/quickVoiceEvent').createHandler({ wait: async () => {} });
  await command.handleMessage(message);
  await command.handleMessage(message);
  const restarted = require('../src/commands/quickVoiceEvent').createHandler({ wait: async () => {} });
  const messagesBeforeReplay = stored.size;
  await restarted.handleMessage(message);
  assert.equal(stored.size, messagesBeforeReplay);
  const event = repo.getEventCreationRequest(`voice-quick:${message.guild.id}:${message.id}`, message.author.id, message.guild.id);
  assert.equal(publications, 1);
  assert.equal(voiceCreates, 1);
  assert.equal(event.status, 'running');
  const reminders = require('../src/modules/events/eventReminders.service');
  await reminders.checkEventStartWarnings(message.client);
  await reminders.checkEventStartWarnings(message.client);
  assert.equal(chat.length, 1);
  assert.match(chat[0].content, /3\/10/);
  assert.match(chat[0].content, /1 Healer.*1 Suporte.*5 DPS/);
  assert.ok(chat[0].content.includes(`<#${eventVoiceId}>`));
  assert.ok(chat[0].content.includes(`/${event.message_channel_id}/${event.message_id}`));
  assert.equal(repo.getPersistentMessage('quick-notice:' + event.id).message_id, [...stored.keys()][0]);
  assert.ok(!chat[0].content.includes(ids.channels.waitingVoice));
  assert.doesNotMatch(chat[0].content, /Membro escolhe a arma/);
  assert.deepEqual(moved.sort(), [[message.author.id, eventVoiceId], [f.dps[0], eventVoiceId]].sort());
  assert.ok(repo.getOpenVoiceSession({ eventId: event.id, discordId: message.author.id }));
  assert.equal(repo.getOpenVoiceSession({ eventId: event.id, discordId: f.dps[1] }), undefined);
  assert.equal(repo.listParticipants(event.id).length, 3);
  const payload = stored.get(event.message_id).payload;
  const embed = payload.embeds[0].toJSON();
  assert.match(embed.description, /3\/10/);
  assert.match(embed.description, /Em andamento/);
  assert.ok(embed.description.includes(`<#${eventVoiceId}>`));
  assert.ok(!embed.description.includes(voice.name));
  assert.match(embed.description, /botão da sua função/i);
  assert.doesNotMatch(embed.description, /menu de vagas/);
  assert.match(embed.description, /Caller.*<@100000000000000001>/);
  assert.match(embed.fields[3].name, /DPS \(2\/7\)/);
  assert.match(embed.fields[3].value, /5 vagas livres/);
  assert.equal(embed.fields[3].value.match(/escolha a arma/gi)?.length, 1);
  assert.deepEqual(payload.components[0].toJSON().components.map((button) => button.emoji.name), ['Tank', 'Healer', 'Support', 'DPS']);
  const caller = { client: message.client, user: message.author, guild: message.guild, member: message.member };
  await require('../src/modules/events/events.service').joinCustomEventSlot(caller, event.id, 'tank', 1, 'T4_MAIN_MACE_HELL');
  const composition = stored.get(event.message_id).payload.embeds[0].toJSON();
  assert.match(composition.fields[0].value, /<:Incubus:1517096493457342474> Incubus/);
  await assert.rejects(require('../src/modules/events/events.service').startEventWithGuild({
    client: message.client, guild: message.guild, eventId: event.id, actorId: message.author.id
  }), /nao pode ser iniciado/);
  assert.equal(voiceCreates, 1);
});
