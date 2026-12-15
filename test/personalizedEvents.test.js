const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'notag-personalized-'));
process.env.DATABASE_PATH = path.join(fixture, 'fixture.sqlite');
const ids = require('../src/config/ids');
const { getDatabase } = require('../src/database/connection');
const { migrate } = require('../src/database/migrate');
const { handleInteraction } = require('../src/interactions/router');
const agenda = require('../src/modules/events/eventAgenda.service');
const catalog = require('../src/modules/events/personalizedCatalog');
const repo = require('../src/modules/events/events.repository');
const { upsertSetupPanels } = require('../src/modules/setup/panels');

migrate();
test.after(() => {
  getDatabase().close();
  fs.rmSync(fixture, { recursive: true, force: true });
});

test('painel Personalizado publica uma vez no ping-content e a Agenda resume eventos de vários fluxos', async () => {
  const botId = '100000000000000001';
  const owner = '100000000000000002';
  const member = '100000000000000003';
  const emoji = { id: '100000000000000004', name: 'Incubus' };
  let sequence = 1000;
  function mockChannel(id) {
    const messages = new Map();
    return {
      id, guildId: ids.guildId, messages: { async fetch(query) {
        if (typeof query !== 'string') return messages;
        if (!messages.has(query)) throw Object.assign(new Error('Mensagem ausente'), { code: 10008 });
        return messages.get(query);
      } },
      sent: 0, edits: 0, messagesById: messages, isTextBased: () => true,
      async send(payload) {
        this.sent++;
        const message = {
          id: String(++sequence), author: { id: botId },
          async edit(next) {
            message.embeds = (next.embeds || []).map((embed) => embed.toJSON?.() || embed);
            message.components = (next.components || []).map((part) => part.toJSON());
            return message;
          },
          async delete() { messages.delete(message.id); }
        };
        await message.edit(payload);
        const edit = message.edit;
        message.edit = (next) => { this.edits++; return edit(next); };
        messages.set(message.id, message);
        if (this.loseReply) {
          this.loseReply = false;
          throw new Error('Resposta perdida depois de publicar');
        }
        return message;
      }
    };
  }
  const create = mockChannel(ids.channels.createEvent);
  const ping = mockChannel(ids.channels.pingContent);
  const summary = mockChannel(ids.channels.agenda);
  const channels = new Map([create, ping, summary].map((channel) => [channel.id, channel]));
  const guild = {
    id: ids.guildId, ownerId: owner, emojis: { cache: new Map([[emoji.id, emoji]]) },
    roles: { fetch: async () => null, create: async () => ({ id: String(++sequence) }) },
    members: { fetch: async () => ({ roles: { add: async () => {} } }) }
  };
  const client = {
    user: { id: botId }, guilds: { cache: new Map([[ids.guildId, guild]]) },
    channels: { fetch: async (id) => channels.get(id) }
  };
  async function act(customId, { fields = {}, values, user = owner } = {}) {
    const result = {};
    const interaction = {
      id: String(++sequence), customId, values, client, guild, guildId: ids.guildId, user: { id: user },
      member: { id: user, guild, roles: { cache: new Map([[ids.roles.member, true]]) } },
      isChatInputCommand: () => false, isModalSubmit: () => Object.keys(fields).length > 0,
      isStringSelectMenu: () => Boolean(values), isButton: () => !values,
      fields: { getTextInputValue: (id) => fields[id] || '' },
      async showModal(modal) { result.modal = modal.toJSON(); },
      async reply(payload) { result.payload = payload; },
      async update(payload) { result.payload = payload; },
      async deferUpdate() { this.deferred = true; },
      async deferReply() { this.deferred = true; },
      async editReply(payload) { result.payload = payload; }
    };
    await handleInteraction(interaction);
    return result;
  }
  function control(result, name) {
    const components = result.payload.components.flatMap((part) => part.toJSON().components);
    const found = components.find(({ custom_id }) => custom_id?.startsWith(`personalized:${name}`));
    assert.ok(found, name);
    return found.custom_id;
  }

  await upsertSetupPanels(client, { only: 'create_event' });
  await upsertSetupPanels(client, { only: 'create_event' });
  const panel = [...create.messagesById.values()][0];
  assert.deepEqual(panel.components[0].components.slice(0, 2).map((component) => component.custom_id),
    ['panel:create_event', 'personalized:menu']);
  assert.equal(create.sent, 1);
  const menu = await act('personalized:menu');
  assert.equal(menu.payload.components[0].toJSON().components.length, 3);
  const weapon = await act('personalized:weapon_form', { fields: { name: 'Incubus' } });
  await act(control(weapon, 'emoji_pick:'), { values: [emoji.id] });
  const template = await act('personalized:template_form', { fields: { name: 'DG em dupla' } });
  const value = String(catalog.listWeapons(ids.guildId)[0].id);
  const pick = control(template, 'weapon_pick:');
  await act(pick, { values: [value] });
  const afterSecond = await act(pick, { values: [value] });
  await act(control(afterSecond, 'save_template:'));
  const draft = await act('personalized:event_form', {
    fields: { title: 'DG 8.2', description: 'Porta LYM', delay: '30 minutos', image: 'https://example.invalid/build.png' }
  });
  const publish = control(draft, 'publish:');
  const options = { values: [String(catalog.listTemplates(ids.guildId)[0].id)] };
  await act(publish, options);
  await act(publish, options);
  const event = repo.listInteractiveEvents()[0];
  assert.equal(ping.sent, 2);
  assert.equal(create.sent, 1);
  assert.equal(event.message_channel_id, ids.channels.pingContent);
  assert.equal(event.dps_slots, 2);
  assert.deepEqual(repo.listCustomEventSlots(event.id).map((slot) => slot.slot_label), ['Incubus', 'Incubus']);
  const publication = ping.messagesById.get(event.message_id);
  const index = [...ping.messagesById.values()].find((message) => message.id !== event.message_id);
  assert.match(index.embeds[0].description, /DG 8\.2/);
  assert.equal(publication.embeds[0].image.url, 'https://example.invalid/build.png');
  assert.match(publication.embeds[0].fields[0].value, /Incubus — Disponível/);
  assert.match((await act(`personalized:join:${event.id}`, { values: ['2'], user: member })).payload.content, /confirmada/);
  assert.match(publication.embeds[0].fields[0].value, new RegExp(member));
  assert.match((await act(`personalized:join:${event.id}`, { values: ['2'], user: owner })).payload.content, /ocupada/);

  const other = repo.createEvent({
    creatorId: owner, title: 'Outro fluxo', description: '', location: '', scheduledTime: '18/12/2026 20:00 UTC',
    tankSlots: 0, healerSlots: 0, supportSlots: 0, dpsSlots: 1
  });
  repo.updateEvent(other.id, { status: 'running' });
  summary.loseReply = true;
  await assert.rejects(agenda.syncAgenda(client), /Resposta perdida/);
  await Promise.all([agenda.syncAgenda(client), agenda.syncAgenda(client)]);
  const agendaMessage = [...summary.messagesById.values()][0];
  assert.match(agendaMessage.embeds[0].description, /Outro fluxo.*Em andamento/);
  assert.match(agendaMessage.embeds[0].description, /DG 8\.2.*1\/2/);
  assert.doesNotMatch(agendaMessage.embeds[0].description, /Incubus|Porta LYM/);
  repo.updateEvent(event.id, { status: 'cancelled' });
  await agenda.syncAgenda(client);
  assert.doesNotMatch(agendaMessage.embeds[0].description, /DG 8\.2/);
  assert.equal(summary.sent, 1);
  assert.equal(summary.edits, 1);
});

test('horário relativo preserva a virada do dia e link só aceita HTTPS', () => {
  assert.equal(catalog.scheduledTime('1h 30m', Date.parse('2026-12-15T23:45:03Z')), '16/12/2026 01:15:03 UTC');
  assert.throws(() => catalog.scheduledTime('0 minutos'), /1 minuto/);
  assert.throws(() => catalog.imageUrl('file:///etc/example'), /HTTPS/);
});
