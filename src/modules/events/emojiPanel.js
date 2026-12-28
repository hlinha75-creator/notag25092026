const { ChannelType, PermissionFlagsBits: P, MessageFlags } = require('discord.js');
const ids = require('../../config/ids');
const { getDatabase, transaction } = require('../../database/connection');
const { createAuditLog } = require('../audit/audit.repository');
const { families, findWeapon } = require('./weaponCatalog');
const { catalogWeaponEmoji, weaponLink, cachedGuildEmojis } = require('./personalizedCatalog');

const prompts = require('../../runtime/expiringStore').createExpiringStore({ ttlMs: 120000 });
function admin(member) {
  return member?.permissions?.has(P.Administrator) || member?.roles?.cache?.has(ids.roles.adm);
}
const label = weapon => weapon.localizedName || weapon.name;
const row = (...components) => ({ type: 1, components });
const button = (action, title, style = 2, disabled = false) =>
  ({ type: 2, custom_id: 'icons:' + action, label: title, style, disabled });
const select = (action, placeholder, options) =>
  row({ type: 3, custom_id: 'icons:' + action, placeholder, options });
const iconText = icon => `<${icon.animated ? 'a' : ''}:${icon.name}:${icon.id}>`;
const pageSize = 6;
class LinkConflict extends Error {}

const save = transaction((itemId, emojiId, actorId, revision) => {
  if (!findWeapon(itemId)) throw new Error('Arma inválida.');
  const previous = weaponLink(itemId);
  if ((previous?.revision || 0) !== revision) throw new LinkConflict('Outra pessoa atualizou esta arma. Abra a lista novamente.');
  const db = getDatabase();
  if (emojiId && db.prepare('SELECT 1 FROM weapon_emoji_links WHERE emoji_id = ? AND item_id <> ?').get(emojiId, itemId)) {
    throw new LinkConflict('Este emoji já está vinculado a outra arma. Revise o vínculo anterior.');
  }
  db.prepare(`INSERT INTO weapon_emoji_links (item_id, emoji_id, revision, edited_by)
    VALUES (?, ?, 1, ?) ON CONFLICT(item_id) DO UPDATE SET emoji_id = excluded.emoji_id,
    revision = revision + 1, edited_by = excluded.edited_by, edited_at = CURRENT_TIMESTAMP`)
    .run(itemId, emojiId, actorId);
  createAuditLog({ type: 'weapon_emoji_changed', actorId, targetId: itemId,
    beforeValue: previous?.emoji_id, afterValue: emojiId });
});

function overview(icons) {
  let confirmed = 0;
  let automatic = 0;
  let total = 0;
  const fields = families.map(family => {
    const lines = family.weapons.map(weapon => {
      total++;
      const icon = catalogWeaponEmoji(icons, weapon);
      const linked = weaponLink(weapon.itemId)?.emoji_id;
      if (icon && linked) confirmed++;
      if (icon && !linked) automatic++;
      const mark = icon ? iconText({ ...icon, name: icon.name.slice(0, 8) }) + (linked ? ' ✓' : ' ?') : linked ? '⚠️' : '▫️';
      return mark + ' ' + label(weapon);
    });
    lines.sort((a, b) => Number(a.startsWith('<')) - Number(b.startsWith('<')));
    return { name: family.label, value: lines.join('\n'), inline: true };
  });
  return {
    embeds: [{ title: 'Armas e emojis do NOTAG', color: 0x4288db, fields,
      description: `**${confirmed}** confirmadas ✓ · **${automatic}** por nome ? · **${total - confirmed - automatic}** sem ícone\n▫️ Sem emoji · ⚠️ Emoji indisponível\nAdministração: escolha a família, a arma e **Escolher por reação** ou compare as imagens. A escolha vale na próxima atualização dos cartões.` }],
    components: [
      select('family', 'Revisar por família', families.map(f => ({ label: f.label, value: f.key }))),
      row(button('inventory:0', `Emojis do servidor (${icons.length})`), button('refresh', 'Atualizar'))
    ], allowedMentions: { parse: [] }
  };
}

function compare(icons, weapon, page, revision) {
  const start = page * pageSize;
  const slice = icons.slice(start, start + pageSize);
  const action = `compare:${weapon.itemId}:${revision}:`;
  const current = catalogWeaponEmoji(icons, weapon);
  const buttons = [button(action + (page - 1), 'Anterior', 2, page === 0),
    button(action + (page + 1), 'Próxima', 2, start + pageSize >= icons.length),
    button(`reset:${weapon.itemId}:${revision}`, 'Voltar ao automático', 2, !weaponLink(weapon.itemId)?.emoji_id),
    button(`react:${weapon.itemId}:${revision}`, 'Escolher por reação', 1)];
  return {
    components: [
      { type: 10, content: `**${label(weapon)}** · Atual: ${current ? iconText(current) : 'sem ícone'} · Página ${page + 1}\nPrimeira imagem: referência. Selecione um emoji para comparar antes de salvar.` },
      { type: 12, items: [{ media: { url: weapon.image }, description: weapon.name },
        ...slice.map(icon => ({ media: { url: iconUrl(icon) }, description: icon.name }))] },
      ...(slice.length ? [select(`pick:${weapon.itemId}:${revision}`, 'Conferir emoji', slice.map(icon => ({
        label: icon.name, value: icon.id, emoji: { id: icon.id, name: icon.name }
      })))] : []), row(...buttons)
    ]
  };
}

function iconUrl(icon) {
  return `https://cdn.discordapp.com/emojis/${icon.id}.${icon.animated ? 'gif' : 'png'}?size=256`;
}

function inventory(icons, page) {
  const start = page * 15;
  const links = getDatabase().prepare('SELECT item_id, emoji_id FROM weapon_emoji_links WHERE emoji_id IS NOT NULL').all();
  const lines = icons.slice(start, start + 15).map(icon => {
    const item = links.find(link => link.emoji_id === icon.id);
    return `${iconText(icon)} \`${icon.name}\` · ${item ? label(findWeapon(item.item_id)) : 'sem vínculo manual'}`;
  });
  return { content: `**Emojis do servidor · ${page + 1}**\n${lines.join('\n') || 'Nenhum emoji disponível.'}`,
    components: [row(button('inventory:' + (page - 1), 'Anterior', 2, page === 0),
      button('inventory:' + (page + 1), 'Próxima', 2, start + 15 >= icons.length))] };
}

function panelRecord(guildId) {
  return getDatabase().prepare('SELECT * FROM weapon_emoji_panel WHERE guild_id = ?').get(guildId);
}

async function publish(channel, icons) {
  const record = panelRecord(channel.guild.id);
  let message;
  if (record?.message_id) {
    try {
      message = await channel.messages.fetch(record.message_id);
    } catch (error) {
      if (error.code !== 10008) throw error;
    }
  }
  if (!message) {
    const recent = await channel.messages.fetch({ limit: 50 });
    message = recent.find(m => m.author.id === channel.guild.client.user.id &&
      m.components[0]?.components[0]?.customId === 'icons:family');
  }
  if (message && message.id === record?.message_id) return message.edit(overview(icons));
  const posted = message ? await message.edit(overview(icons)) : await channel.send({
    ...overview(icons), nonce: record.message_id || channel.id, enforceNonce: true
  });
  getDatabase().prepare('UPDATE weapon_emoji_panel SET message_id = ? WHERE guild_id = ?').run(posted.id, channel.guild.id);
}

async function ensurePanel(guild) {
  if (!guild || guild.id !== ids.guildId) return;
  const record = panelRecord(guild.id);
  const channel = await guild.channels.fetch(ids.channels.emoji);
  if (channel?.type !== ChannelType.GuildText) {
    throw new Error('Confira o canal de texto de emojis.');
  }
  if (!record) {
    getDatabase().prepare('INSERT INTO weapon_emoji_panel(guild_id, channel_id) VALUES (?, ?)').run(guild.id, channel.id);
  } else if (record.channel_id !== channel.id) {
    getDatabase().prepare('UPDATE weapon_emoji_panel SET channel_id = ?, message_id = NULL WHERE guild_id = ?').run(channel.id, guild.id);
  }
  await guild.emojis.fetch();
  await publish(channel, cachedGuildEmojis(guild));
}

async function handle(i) {
  if (i.guildId !== ids.guildId || i.channelId !== ids.channels.emoji ||
      !(i.memberPermissions?.has(P.Administrator) || admin(i.member)) ||
      panelRecord(i.guildId)?.channel_id !== i.channelId) {
    return i.reply({ content: 'Acesso exclusivo da administração no canal de emojis.', ephemeral: true });
  }
  const [, action, key, version, arg] = i.customId.split(':');
  const fresh = ['inventory', 'family'].includes(action) && i.message.id === panelRecord(i.guildId).message_id;
  if (fresh) await i.deferReply({ flags: MessageFlags.Ephemeral });
  else await i.deferUpdate();
  const reply = payload => {
    if (action === 'inventory') return i.editReply(payload);
    const { content, components = [] } = payload;
    return i.editReply({ flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] },
      components: [...(content ? [{ type: 10, content }] : []), ...components] });
  };
  if (action === 'refresh') {
    await i.guild.emojis.fetch();
    return publish(i.channel, cachedGuildEmojis(i.guild));
  }
  const icons = cachedGuildEmojis(i.guild).sort((a,b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  if (action === 'inventory') return reply(inventory(icons, Number(key)));
  if (action === 'family') {
    const family = families.find(f => f.key === i.values[0]);
    return reply({ content: family.label, components: [select('weapon', 'Escolher arma', family.weapons.map(w =>
      ({ label: label(w), value: w.itemId }))) ] });
  }
  const weapon = findWeapon(action === 'weapon' ? i.values[0] : key);
  if (!weapon) throw new Error('Arma inválida.');
  const revision = action === 'weapon' ? weaponLink(weapon.itemId)?.revision || 0 : Number(version);
  if (action === 'react') {
    const prompt = await i.channel.send({ content: `**${label(weapon)}** · Reaja com um emoji deste servidor em até 2 minutos. Somente a reação de <@${i.user.id}> vale.`, allowedMentions: { parse: [] } });
    const timer = setTimeout(() => prompt.delete().catch(reportDelete), 120000);
    timer.unref();
    prompts.set(prompt.id, { actor: i.user.id, key, revision, timer });
    return reply({ content: 'Reaja à mensagem no canal. Se o prazo expirar, escolha a arma novamente.' });
  }
  if (action === 'weapon' || action === 'compare') return reply(compare(icons, weapon, Number(arg || 0), revision));
  if (action === 'pick') {
    const icon = icons.find(e => e.id === i.values[0]);
    if (!icon) return reply({ content: 'Emoji indisponível. Atualize o painel.' });
    return reply({ content: `**${label(weapon)}** · ${iconText(icon)} · ID ${icon.id}\nEsquerda: arma do Albion. Direita: emoji do servidor.`,
      components: [{ type: 12, items: [
        { media: { url: weapon.image }, description: weapon.name },
        { media: { url: iconUrl(icon) }, description: icon.name }
      ] }, row(button(`save:${key}:${revision}:${icon.id}`, 'Confirmar vínculo', 3),
        button(`compare:${key}:${revision}:0`, 'Voltar'))] });
  }
  if (action !== 'save' && action !== 'reset') throw new Error('Ação inválida.');
  if (action === 'save') {
    const icon = await i.guild.emojis.fetch(arg);
    if (!icon || icon.available === false) return reply({ content: 'Emoji indisponível. Atualize o painel.' });
  }
  try {
    save(key, action === 'save' ? arg : null, i.user.id, revision);
  } catch (error) {
    if (!(error instanceof LinkConflict)) throw error;
    return reply({ content: error.message });
  }
  await reply({ content: `${label(weapon)} · Escolha salva. Se o painel ficar desatualizado, clique em Atualizar.` });
  await publish(i.channel, cachedGuildEmojis(i.guild));
}

function reportDelete(error) {
  if (error.code !== 10008) console.error('Falha ao remover pedido de reação:', error);
}

async function react(reaction, user) {
  const message = reaction.message;
  const pending = prompts.get(message.id);
  if (!pending || pending.actor !== user.id || message.channelId !== ids.channels.emoji ||
      message.guild?.id !== ids.guildId || !reaction.emoji.id) return;
  const guild = message.guild;
  const member = await guild.members.fetch({ user: user.id, force: true });
  if (!admin(member)) return;
  const icon = guild.emojis.cache.get(reaction.emoji.id);
  if (!icon || icon.available === false || prompts.get(message.id) !== pending) return;
  try {
    save(pending.key, icon.id, user.id, pending.revision);
  } catch (error) {
    if (!(error instanceof LinkConflict)) throw error;
    return message.edit({ content: error.message });
  }
  prompts.delete(message.id);
  clearTimeout(pending.timer);
  await message.delete().catch(reportDelete);
  await ensurePanel(guild);
}

module.exports = { ensurePanel, handle, save, overview, react };
