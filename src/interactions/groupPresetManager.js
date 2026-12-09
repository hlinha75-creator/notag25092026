const { randomUUID } = require('node:crypto');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, ModalBuilder,
  StringSelectMenuBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const store = require('../modules/events/guildPresets');
const { families, findWeapon } = require('../modules/events/weaponCatalog');
const { weapons } = require('../modules/events/groupPreset');
const { can } = require('../config/permissions');

const { createExpiringStore } = require('../runtime/expiringStore');
const sessions = createExpiringStore({ ttlMs: 900000 });
const row = (...items) => new ActionRowBuilder().addComponents(items);
const btn = (id, text) => new ButtonBuilder().setCustomId(id).setLabel(text).setStyle(ButtonStyle.Secondary);
const menu = (id, text, options) => row(new StringSelectMenuBuilder().setCustomId(id).setPlaceholder(text).addOptions(options));
const opt = (label, value) => ({ label, value });
const field = (id, label, value, long = false) => row(new TextInputBuilder().setCustomId(id).setLabel(label)
  .setStyle(long ? TextInputStyle.Paragraph : TextInputStyle.Short).setValue(value).setRequired(true));
const alias = key => Object.values(weapons).find(w => w[2] === key);
const roles = Object.entries(store.roles);
function grouped(slots) {
  const rows = [];
  for (const slot of slots) {
    if (rows.at(-1)?.buildKey === slot.buildKey) rows.at(-1).qty++;
    else rows.push({ ...slot, qty: 1 });
  }
  return rows;
}
function parseLines(text) {
  const slots = [];
  for (const line of text.trim().split(/\r?\n/)) {
    const parts = line.split('|').map(v => v.trim());
    const [qty, roleLabel, value, buildKey] = parts;
    const role = roles.find(([k, v]) => [k, v.toLowerCase()].includes(roleLabel?.toLowerCase()))?.[0];
    if (parts.length !== 4 || !/^\d{1,2}$/.test(qty) || +qty < 1 || slots.length + Number(qty) > 25) throw Error('Use quantidade | função | nome | ID, até 25 vagas.');
    for (let i = 0; i < Number(qty); i++) slots.push({ role, value, buildKey });
  }
  return slots;
}

async function handle(i) {
  if (!i.guildId || !can(i.member, 'createEvent')) throw Error('Sem permissão para gerenciar composições.');
  const [, , action = 'open', token, pageRaw] = i.customId.split(':');
  const selected = i.values?.[0];
  if (action === 'open') {
    const key = randomUUID();
    sessions.set(key, { guild: i.guildId, user: i.user.id });
    return i.reply({ flags: MessageFlags.Ephemeral, content: 'Gerenciar composições',
      components: [menu('group_preset:manage:model:' + key, 'Escolha uma composição',
        store.list(i.guildId).map(m => opt(m.name, m.key))), row(btn('group_preset:manage:icons:' + key, 'Configurar ícone'))] });
  }
  const s = sessions.get(token);
  if (!s || s.user !== i.user.id || s.guild !== i.guildId) throw Error('Sessão expirada. Abra o gerenciador novamente.');
  sessions.set(token, s);
  const id = a => 'group_preset:manage:' + a + ':' + token;
  const update = (content, components) => i.update({ content, components, allowedMentions: { parse: [] } });
  const preview = () => update('**' + s.model.name + '** · ' + s.model.slots.length + ' vagas\n' +
    grouped(s.model.slots).map(v => v.qty + '× ' + v.value + ' · ' + store.roles[v.role]).join('\n'),
    [row(btn(id('edit'), 'Editar nome e vagas'), btn(id('copy'), 'Duplicar'), btn(id('add'), 'Adicionar arma'), btn(id('save'), 'Salvar'))]);
  if (action === 'model') {
    s.model = store.list(i.guildId).find(m => m.key === selected);
    if (!s.model) throw Error('Composição indisponível.');
    return preview();
  }
  if (action === 'edit' || action === 'copy') {
    const lines = grouped(s.model.slots).map(v => [v.qty, store.roles[v.role], v.value, v.buildKey].join(' | '));
    return i.showModal(new ModalBuilder().setCustomId(id(action === 'copy' ? 'copied' : 'edited')).setTitle('Editar composição')
      .addComponents(field('name', 'Nome da composição', action === 'copy' ? s.model.name + ' (cópia)' : s.model.name),
        field('slots', 'Quantidade | função | nome | ID da arma', lines.join('\n'), true)));
  }
  if (action === 'copied' || action === 'edited') {
    const name = i.fields.getTextInputValue('name').trim();
    const slots = parseLines(i.fields.getTextInputValue('slots'));
    store.validate(name, slots);
    s.model = { ...s.model, name, slots, ...(action === 'copied' ? { key: randomUUID(), revision: 0 } : {}) };
    return preview();
  }
  if (action === 'save') {
    store.save(i.guildId, s.model);
    sessions.delete(token);
    return update('Composição salva para novos eventos.', []);
  }
  if (action === 'icons' || action === 'add') {
    s.forIcon = action === 'icons';
    return update('Escolha a família da arma.', [menu(id('family'), 'Família', families.map(f => opt(f.label, f.key)))]);
  }
  if (action === 'family') {
    const family = families.find(f => f.key === selected);
    return update('Escolha a arma.', [menu(id('item'), 'Arma', family.weapons.map(w => opt(alias(w.key)?.[0] || w.name, w.key)))]);
  }
  if (action === 'item') {
    s.item = findWeapon(selected);
    if (!s.item) throw Error('Arma inválida.');
    if (!s.forIcon) {
      const existing = s.model.slots.find(v => v.buildKey === selected);
      const slots = [...s.model.slots, existing || { buildKey: selected, value: alias(selected)?.[0] || s.item.name, role: alias(selected)?.[1] || 'dps' }];
      store.validate(s.model.name, slots);
      s.model.slots = slots;
      return preview();
    }
    await i.deferUpdate();
    const emojis = await i.guild.emojis.fetch();
    s.emojis = [...emojis.values()].filter(e => e.available && (!e.roles.cache.size || e.roles.cache.some(r => i.guild.members.me.roles.cache.has(r.id))))
      .sort((a,b) => a.name.localeCompare(b.name)).map(e => ({ id: e.id, name: e.name, animated: e.animated }));
  }
  if (action === 'item' || action === 'page') {
    const page = Number(pageRaw || 0);
    const part = s.emojis.slice(page * 25, page * 25 + 25);
    const controls = [btn(id('auto'), 'Voltar ao automático')];
    if (page) controls.push(btn(id('page') + ':' + (page - 1), 'Anterior'));
    if ((page + 1) * 25 < s.emojis.length) controls.push(btn(id('page') + ':' + (page + 1), 'Próxima'));
    const components = part.length ? [menu(id('emoji'), 'Emoji do servidor', part.map(e => ({ ...opt(e.name, e.id), emoji: e })))] : [];
    components.push(row(...controls));
    const payload = { content: 'Ícone de ' + (alias(s.item.key)?.[0] || s.item.name), components };
    return i.deferred ? i.editReply(payload) : i.update(payload);
  }
  if (action === 'emoji' || action === 'auto') {
    const e = action === 'emoji' ? s.emojis.find(e => e.id === selected) : null;
    if (action === 'emoji' && !e) throw Error('Emoji indisponível.');
    s.icon = e?.id || null;
    return update((e ? '<' + (e.animated ? 'a' : '') + ':' + e.name + ':' + e.id + '>' : 'Ícone automático') +
      ' ' + (alias(s.item.key)?.[0] || s.item.name) + ' · 0/1', [row(btn(id('saveicon'), 'Salvar ícone'))]);
  }
  if (action === 'saveicon') {
    store.setIcon(i.guildId, s.item.key, s.icon);
    sessions.delete(token);
    return update('Ícone salvo para novos eventos deste servidor.', []);
  }
}
module.exports = { handle };
