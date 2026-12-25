const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { ChannelType } = require('discord.js');

process.env.DATABASE_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'notag-quick-voice-')), 'fixture.sqlite');
const ids = require('../src/config/ids');
require('../src/database/migrate').migrate();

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
  message.client.channels.fetch = async (id) => id === channel.id ? channel : null;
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
  assert.deepEqual(moved.sort(), [[message.author.id, eventVoiceId], [f.dps[0], eventVoiceId]].sort());
  assert.ok(repo.getOpenVoiceSession({ eventId: event.id, discordId: message.author.id }));
  assert.equal(repo.getOpenVoiceSession({ eventId: event.id, discordId: f.dps[1] }), undefined);
  assert.equal(repo.listParticipants(event.id).length, 3);
  const payload = stored.get(event.message_id).payload;
  const embed = payload.embeds[0].toJSON();
  assert.match(embed.description, /3\/10/);
  assert.match(embed.description, /Em andamento/);
  assert.match(embed.description, /Caller.*<@100000000000000001>/);
  assert.match(embed.fields[3].name, /DPS \(2\/7\)/);
  assert.match(embed.fields[3].value, /5 vagas livres/);
  assert.equal(embed.fields[3].value.match(/escolha a arma/gi)?.length, 1);
  assert.deepEqual(payload.components[0].toJSON().components.map((button) => button.emoji.name), ['Tank', 'Healer', 'Support', 'DPS']);
  await assert.rejects(require('../src/modules/events/events.service').startEventWithGuild({
    client: message.client, guild: message.guild, eventId: event.id, actorId: message.author.id
  }), /nao pode ser iniciado/);
  assert.equal(voiceCreates, 1);
});
