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
const personalized = require('../src/interactions/personalizedEvents');
const agenda = require('../src/modules/events/eventAgenda.service');
const catalog = require('../src/modules/events/personalizedCatalog');
const remoteImages = require('../src/modules/events/remoteImage.service');
const repo = require('../src/modules/events/events.repository');
const { upsertSetupPanels } = require('../src/modules/setup/panels');

migrate();
test.after(() => {
  getDatabase().close();
  fs.rmSync(fixture, { recursive: true, force: true });
});

test('painel Personalizado publica uma vez no ping-content e a Agenda resume eventos de vários fluxos', async (t) => {
  t.mock.method(console, 'error', () => {});
  t.mock.method(remoteImages, 'downloadImage', async (url, { baseName }) => ({
    attachment: Buffer.from('imagem sintetica'), name: `${baseName}.png`, contentType: 'image/png', source: url
  }));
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
          attachments: new Map((payload.files || []).map((file, index) => [String(index), {
            name: file.name, url: `https://cdn.discord.test/${file.name}`
          }])),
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
        if (this.loseReply || this.loseOnSendNumber === this.sent) {
          this.loseReply = false;
          this.loseOnSendNumber = null;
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
  assert.equal(menu.payload.components[0].toJSON().components.length, 5);
  const weapon = await act('personalized:weapon_form', { fields: { name: 'Incubus' } });
  await act(control(weapon, 'emoji_pick:'), { values: [emoji.id] });
  const template = await act('personalized:template_form', { fields: { name: 'DG em dupla' } });
  const value = String(catalog.listWeapons(ids.guildId)[0].id);
  const tankMode = await act(control(template, 'role_tank:'));
  const afterTank = await act(control(tankMode, 'weapon_pick:'), { values: [value] });
  const dpsMode = await act(control(afterTank, 'role_dps:'));
  const afterSecond = await act(control(dpsMode, 'weapon_pick:'), { values: [value] });
  await act(control(afterSecond, 'save_template:'));
  const draft = await act('personalized:event_form', {
    fields: { title: 'DG 8.2', description: 'Porta LYM', delay: '30 minutos', image: 'https://example.invalid/build.png' }
  });
  const preview = control(draft, 'preview:');
  const options = { values: [String(catalog.listTemplates(ids.guildId)[0].id)] };
  const review = await act(preview, options);
  assert.match(review.payload.content, /Prévia privada/);
  const publish = control(review, 'confirm:');
  ping.loseOnSendNumber = 2;
  await act(publish);
  await act(publish);
  const event = repo.listInteractiveEvents()[0];
  assert.equal(ping.sent, 2);
  assert.equal(create.sent, 1);
  assert.equal(event.message_channel_id, ids.channels.pingContent);
  assert.equal(event.tank_slots, 1);
  assert.equal(event.dps_slots, 1);
  assert.deepEqual(repo.listCustomEventSlots(event.id).map((slot) => slot.slot_label), ['Incubus', 'Incubus']);
  const publication = ping.messagesById.get(event.message_id);
  const index = [...ping.messagesById.values()].find((message) => message.id !== event.message_id);
  assert.match(index.embeds[0].description, /DG 8\.2/);
  assert.equal(repo.getCustomEventMeta(event.id).build_image_url, `https://cdn.discord.test/evento-${draft.payload.components[0].toJSON().components[0].custom_id.split(':')[2]}.png`);
  assert.match(publication.embeds[0].fields[0].value, new RegExp(`<:${emoji.name}:${emoji.id}> Tank · Incubus — Disponível`));
  assert.match(publication.embeds[0].fields[0].value, new RegExp(`<:${emoji.name}:${emoji.id}> DPS · Incubus — Disponível`));
  assert.match((await act(`personalized:join:${event.id}`, { values: ['dps:1'], user: member })).payload.content, /confirmada/);
  assert.match(publication.embeds[0].fields[0].value, new RegExp(member));
  assert.match((await act(`personalized:join:${event.id}`, { values: ['dps:1'], user: owner })).payload.content, /ocupada/);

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
  assert.equal(personalized.eventSchedule('18/12/2026 21:00', new Date('2026-12-17T12:00:00Z')), '18/12/2026 21:00 UTC');
  assert.throws(() => personalized.eventSchedule('16/12/2026 21:00', new Date('2026-12-17T12:00:00Z')), /futura/);
  assert.throws(() => catalog.scheduledTime('0 minutos'), /1 minuto/);
  assert.throws(() => catalog.imageUrl('file:///etc/example'), /HTTPS/);
});

test('catálogo preserva template antigo, gerencia funções e protege dependências e revisões', () => {
  const guildId = 'catalog-guild';
  const tank = catalog.saveWeapon(guildId, 'Incubus', '111', 'https://images.example/incubus.png', 'Incubus');
  const dps = catalog.saveWeapon(guildId, 'Fura Bruma', null, null, null);
  const template = catalog.saveTemplate(guildId, 'Roaming', [
    { role: 'tank', weapon: tank }, { role: 'dps', weapon: dps }
  ]);
  assert.deepEqual(catalog.getTemplateSlots(guildId, template.id).map(({ role, weapon }) => [role, weapon.name]), [
    ['tank', 'Incubus'], ['dps', 'Fura Bruma']
  ]);
  assert.throws(() => catalog.deleteWeapon(guildId, tank.id), /Roaming/);
  const updated = catalog.updateTemplate(guildId, template.id, {
    name: 'Roaming 7', slots: [{ role: 'tank', weapon: tank }], expectedRevision: template.edit_revision
  });
  assert.equal(updated.edit_revision, 1);
  assert.throws(() => catalog.updateTemplate(guildId, template.id, {
    name: 'Desatualizado', slots: [{ role: 'tank', weapon: tank }], expectedRevision: 0
  }), /alterado/);
  const duplicate = catalog.duplicateTemplate(guildId, template.id, 'Roaming cópia');
  assert.equal(catalog.getTemplateSlots(guildId, duplicate.id)[0].role, 'tank');
  catalog.deleteTemplate(guildId, duplicate.id);
  catalog.deleteTemplate(guildId, template.id);
  catalog.deleteWeapon(guildId, tank.id);

  const legacyWeapon = catalog.saveWeapon(guildId, 'Legado', null, null, null);
  const legacy = getDatabase().prepare(`
    INSERT INTO personalized_templates (guild_id, name, name_key, weapons_json)
    VALUES (?, ?, ?, ?)
  `).run(guildId, 'Legado', 'legado', JSON.stringify([legacyWeapon.id]));
  assert.equal(catalog.getTemplateSlots(guildId, legacy.lastInsertRowid)[0].role, 'dps');

  const draft = { id: 'draft-restart', owner: 'owner', guildId, title: 'Persistente', slots: [] };
  catalog.saveDraft(draft, Date.parse('2026-12-17T12:00:00Z'));
  assert.equal(catalog.getDraft(draft.id, draft.owner, guildId, Date.parse('2026-12-17T13:00:00Z')).title, 'Persistente');
  assert.equal(catalog.getDraft(draft.id, draft.owner, guildId, Date.parse('2026-12-17T17:00:01Z')), null);
});

test('emoji por nome parecido é reparado e ambiguidades não são escolhidas no escuro', async () => {
  const guildId = 'emoji-guild';
  const weapon = catalog.saveWeapon(guildId, 'Fura Bruma', null, null, null);
  const fura = { id: '222', name: 'Fura_Bruma', available: true };
  const guild = { emojis: { cache: new Map([[fura.id, fura]]), fetch: async () => null } };
  assert.equal((await catalog.resolveWeaponEmoji(guild, weapon)).id, fura.id);
  assert.equal(catalog.getWeapon(guildId, weapon.id).emoji_name, fura.name);

  const ambiguous = catalog.saveWeapon(guildId, 'Chama', null, null, null);
  guild.emojis.cache.set('333', { id: '333', name: 'Chama_Sombra', available: true });
  guild.emojis.cache.set('444', { id: '444', name: 'Chama_Sagrada', available: true });
  assert.equal(await catalog.resolveWeaponEmoji(guild, ambiguous), null);
});

test('imagem remota aceita arquivo ou og:image e recusa rede privada e conteúdo inválido', async () => {
  const publicLookup = async () => [{ address: '203.0.113.10', family: 4 }];
  const direct = await remoteImages.downloadImage('https://images.example/build', {
    lookupImpl: publicLookup,
    fetchImpl: async () => new Response(Buffer.from('png'), {
      status: 200, headers: { 'content-type': 'image/png', 'content-length': '3' }
    }),
    baseName: 'build'
  });
  assert.equal(direct.name, 'build.png');
  assert.equal(direct.attachment.toString(), 'png');

  const requests = [];
  const fromPage = await remoteImages.downloadImage('https://page.example/post', {
    lookupImpl: publicLookup,
    fetchImpl: async (url) => {
      requests.push(String(url));
      if (requests.length === 1) return new Response('<meta property="og:image" content="https://cdn.example/build.webp">', {
        status: 200, headers: { 'content-type': 'text/html' }
      });
      return new Response(Buffer.from('webp'), { status: 200, headers: { 'content-type': 'image/webp' } });
    }
  });
  assert.equal(fromPage.name, 'imagem.webp');
  await assert.rejects(remoteImages.downloadImage('https://internal.example/image.png', {
    lookupImpl: async () => [{ address: '127.0.0.1', family: 4 }], fetchImpl: async () => null
  }), /rede privada/);
  await assert.rejects(remoteImages.downloadImage('https://images.example/file.txt', {
    lookupImpl: publicLookup,
    fetchImpl: async () => new Response('texto', { status: 200, headers: { 'content-type': 'text/plain' } })
  }), /não retornou/);
});
