const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, ModalBuilder,
  StringSelectMenuBuilder, TextInputBuilder, TextInputStyle
} = require('discord.js');
const ids = require('../config/ids');
const { can } = require('../config/permissions');
const { createExpiringStore } = require('../runtime/expiringStore');
const catalog = require('../modules/events/personalizedCatalog');
const events = require('../modules/events/events.service');
const repo = require('../modules/events/events.repository');

const drafts = createExpiringStore({ ttlMs: 15 * 60_000 });
const privateReply = { flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } };
const row = (...components) => new ActionRowBuilder().addComponents(...components);
const button = (id, label, style = ButtonStyle.Secondary) => new ButtonBuilder()
  .setCustomId(`personalized:${id}`).setLabel(label).setStyle(style);

function form(action, title, fields) {
  return new ModalBuilder().setCustomId(`personalized:${action}`).setTitle(title).addComponents(
    fields.map(([id, label, max, required = true, style = TextInputStyle.Short]) => row(
      new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style)
        .setMaxLength(max).setRequired(required)
    ))
  );
}

function choices(action, key, items, requestedPage, content, controls = []) {
  const pages = Math.max(1, Math.ceil(items.length / 25));
  const page = Math.min(Math.max(0, Number(requestedPage) || 0), pages - 1);
  const components = [];
  if (items.length) {
    components.push(row(new StringSelectMenuBuilder().setCustomId(`personalized:${action}:${key}:${page}`)
      .setPlaceholder('Selecione uma opção').addOptions(items.slice(page * 25, (page + 1) * 25))));
  }
  if (pages > 1) {
    controls.unshift(
      button(`page_${action}:${key}:${page - 1}`, 'Anterior').setDisabled(page === 0),
      button(`page_${action}:${key}:${page + 1}`, 'Próxima').setDisabled(page + 1 === pages)
    );
  }
  if (controls.length) components.push(row(...controls));
  return { content, components, allowedMentions: { parse: [] } };
}

function templateBuilder(guildId, key, draft, page) {
  const options = catalog.listWeapons(guildId).map((weapon) => ({ label: weapon.name, value: String(weapon.id) }));
  const content = [
    `**${catalog.escapeLabel(draft.name)}** · ${draft.weapons.length}/${catalog.MAX_SLOTS} vagas`,
    ...draft.weapons.map((weapon, index) => `${index + 1}. ${catalog.escapeLabel(weapon.name)}`)
  ].join('\n');
  return choices('weapon_pick', key, draft.weapons.length < catalog.MAX_SLOTS ? options : [], page, content, [
    button(`undo:${key}:${page}`, 'Remover última').setDisabled(!draft.weapons.length),
    button(`save_template:${key}`, 'Salvar template', ButtonStyle.Success).setDisabled(!draft.weapons.length)
  ]);
}

function templatePicker(guildId, key, page) {
  const options = catalog.listTemplates(guildId).map((template) => ({ label: template.name, value: String(template.id) }));
  return choices('publish', key, options, page, 'Escolha um template para publicar no #ping-content.');
}

function weaponEmojiPicker(interaction, key, page, draft) {
  const emojis = [...interaction.guild.emojis.cache.values()].filter((emoji) => emoji.available !== false);
  const similar = (emoji) => catalog.nameKey(emoji.name).replace(/\W/gu, '');
  const target = catalog.nameKey(draft.name).replace(/\W/gu, '');
  const matches = (emoji) => target && similar(emoji) && (similar(emoji).includes(target) || target.includes(similar(emoji)));
  emojis.sort((a, b) => Number(Boolean(matches(b))) - Number(Boolean(matches(a))) || a.name.localeCompare(b.name));
  const options = emojis.map((emoji) => ({ label: emoji.name, value: emoji.id, emoji: { id: emoji.id } }));
  return choices('emoji_pick', key, options, page, 'Escolha um emoji do servidor ou salve a arma sem emoji.', [
    button(`emoji_skip:${key}`, 'Salvar sem emoji')
  ]);
}

function draftFor(interaction, key) {
  const draft = drafts.get(key);
  if (!draft || draft.owner !== interaction.user.id || draft.guildId !== interaction.guildId) {
    throw new Error('Esse formulário expirou. Abra o botão Personalizado novamente.');
  }
  return draft;
}

function beginDraft(interaction, fields) {
  const key = interaction.id;
  const draft = { ...fields, owner: interaction.user.id, guildId: interaction.guildId };
  drafts.set(key, draft);
  return [key, draft];
}

function storedEvent(interaction, key) {
  return repo.getEventCreationRequest(`personalized:${key}`, interaction.user.id, interaction.guildId);
}

async function publish(interaction, key) {
  const existing = storedEvent(interaction, key);
  if (existing?.status === 'cancelled' && !existing.message_id) {
    throw new Error('O Discord recusou o envio. Abra um novo formulário depois de corrigir o erro de publicação.');
  }
  let fields = {};
  if (!existing) {
    const draft = draftFor(interaction, key);
    const weapons = catalog.getTemplateWeapons(interaction.guildId, interaction.values[0]);
    fields = {
      title: draft.title, description: draft.description, location: '',
      scheduledTime: catalog.scheduledTime(draft.delay),
      tankSlots: 0, healerSlots: 0, supportSlots: 0, dpsSlots: weapons.length,
      contentType: 'personalized', audience: 'member', postChannelId: ids.channels.pingContent,
      messageContent: '', allowedMentions: { parse: [] },
      customEvent: {
        eventDay: '', timeRange: '', lootRules: '', consumables: '', mountRequirement: '',
        buildImageUrl: draft.buildImageUrl,
        slots: weapons.map((weapon, index) => {
          const emoji = interaction.guild.emojis.cache.get(weapon.emoji_id);
          return {
            role: 'dps', index: index + 1, value: weapon.name,
            buildUrl: weapon.image_url, emojiId: emoji?.id, emojiName: emoji?.name
          };
        })
      }
    };
  }
  await interaction.deferUpdate();
  const event = await events.createEventFromFields(interaction, { ...fields, requestId: `personalized:${key}` });
  if (!event.message_id) {
    return interaction.editReply({ content: 'O Discord ainda não confirmou o envio. Selecione novamente para conferir a mesma publicação.' });
  }
  drafts.delete(key);
  return interaction.editReply({ content: `Evento publicado em <#${event.message_channel_id}>.`, components: [] });
}

async function handle(interaction) {
  const [, action, key, page] = interaction.customId.split(':');
  if (interaction.guildId !== ids.guildId) throw new Error('Esse painel está disponível no servidor NOTAG.');
  if (action === 'join' || action === 'icons') {
    const event = repo.getEvent(key);
    if (event?.content_type !== 'personalized') throw new Error('Evento não encontrado.');
    if (action === 'icons') {
      const links = repo.listCustomEventSlots(event.id).filter((slot) => slot.build_url);
      const unique = [...new Map(links.map((slot) => [slot.build_url, slot])).values()];
      const options = unique.map((slot) => ({ label: slot.slot_label, value: String(slot.slot_index) }));
      const payload = choices('icon_view', key, options, 0, 'Escolha a arma para abrir a imagem do seu ícone.');
      return interaction.reply({ ...payload, ...privateReply });
    }
    await interaction.deferReply(privateReply);
    const slot = await events.joinCustomEventSlot(interaction, event.id, 'dps', Number(interaction.values[0]));
    return interaction.editReply({ content: `Inscrição confirmada na vaga de **${catalog.escapeLabel(slot.slot_label)}**.` });
  }
  if (action === 'icon_view') {
    const event = repo.getEvent(key);
    const slot = event?.content_type === 'personalized' && repo.listCustomEventSlots(event.id)
      .find((entry) => String(entry.slot_index) === interaction.values[0] && entry.build_url);
    if (!slot) throw new Error('Ícone não encontrado.');
    return interaction.update({ embeds: [{ title: slot.slot_label, image: { url: slot.build_url } }], allowedMentions: { parse: [] } });
  }
  if (!can(interaction.member, 'createEvent')) throw new Error('Você não tem permissão para criar eventos.');
  const value = (name) => interaction.fields.getTextInputValue(name).trim();
  const required = (name) => {
    const result = value(name);
    if (!result) throw new Error('Preencha todos os campos obrigatórios.');
    return result;
  };
  switch (action) {
    case 'menu':
      return interaction.reply({ ...privateReply, content: 'O que você quer fazer?', components: [row(
        button('add_weapon', 'Adicionar arma ao catálogo'),
        button('new_template', 'Criar template'),
        button('new_event', 'Criar evento', ButtonStyle.Primary)
      )] });
    case 'add_weapon':
      return interaction.showModal(form('weapon_form', 'Adicionar arma', [
        ['name', 'Nome da arma', 40], ['image', 'Link da imagem do ícone', 400, false]
      ]));
    case 'weapon_form': {
      const name = required('name');
      const image = catalog.imageUrl(value('image'));
      if (image) {
        catalog.saveWeapon(interaction.guildId, name, null, image);
        return interaction.reply({ ...privateReply, content: 'Arma adicionada ao catálogo.' });
      }
      const [id, draft] = beginDraft(interaction, { name });
      return interaction.reply({ ...privateReply, ...weaponEmojiPicker(interaction, id, 0, draft) });
    }
    case 'page_emoji_pick':
      return interaction.update(weaponEmojiPicker(interaction, key, page, draftFor(interaction, key)));
    case 'emoji_skip':
    case 'emoji_pick': {
      const draft = draftFor(interaction, key);
      const emoji = action === 'emoji_pick' ? interaction.guild.emojis.cache.get(interaction.values[0]) : null;
      if (action === 'emoji_pick' && !emoji) throw new Error('Esse emoji não está mais disponível.');
      catalog.saveWeapon(interaction.guildId, draft.name, emoji?.id || null, null);
      drafts.delete(key);
      return interaction.update({ content: 'Arma adicionada ao catálogo.', components: [] });
    }
    case 'new_template':
      if (!catalog.listWeapons(interaction.guildId).length) throw new Error('Adicione uma arma ao catálogo primeiro.');
      return interaction.showModal(form('template_form', 'Criar template', [['name', 'Nome do template', 60]]));
    case 'template_form': {
      const [id, draft] = beginDraft(interaction, { name: required('name'), weapons: [] });
      return interaction.reply({ ...privateReply, ...templateBuilder(interaction.guildId, id, draft, 0) });
    }
    case 'weapon_pick':
    case 'undo':
    case 'page_weapon_pick': {
      const draft = draftFor(interaction, key);
      if (action === 'undo') draft.weapons.pop();
      if (action === 'weapon_pick') {
        if (draft.weapons.length >= catalog.MAX_SLOTS) throw new Error('O template já tem 25 vagas.');
        const weapon = catalog.listWeapons(interaction.guildId).find((entry) => String(entry.id) === interaction.values[0]);
        if (!weapon) throw new Error('Arma não encontrada.');
        draft.weapons.push(weapon);
      }
      return interaction.update(templateBuilder(interaction.guildId, key, draft, page));
    }
    case 'save_template': {
      const draft = draftFor(interaction, key);
      catalog.saveTemplate(interaction.guildId, draft.name, draft.weapons);
      drafts.delete(key);
      return interaction.update({ content: 'Template salvo e pronto para usar.', components: [] });
    }
    case 'new_event':
      if (!catalog.listTemplates(interaction.guildId).length) throw new Error('Crie um template primeiro.');
      return interaction.showModal(form('event_form', 'Criar evento personalizado', [
        ['title', 'Título', 100], ['description', 'Descrição', 1000, true, TextInputStyle.Paragraph],
        ['delay', 'Em quanto tempo vamos sair?', 32], ['image', 'Link da imagem geral das builds', 400, false]
      ]));
    case 'event_form': {
      const delay = required('delay');
      catalog.scheduledTime(delay);
      const [id] = beginDraft(interaction, {
        title: required('title'), description: required('description'), delay,
        buildImageUrl: catalog.imageUrl(value('image'))
      });
      return interaction.reply({ ...privateReply, ...templatePicker(interaction.guildId, id, 0) });
    }
    case 'page_publish':
      draftFor(interaction, key);
      return interaction.update(templatePicker(interaction.guildId, key, page));
    case 'publish':
      return publish(interaction, key);
    default:
      throw new Error('Opção desconhecida do painel Personalizado.');
  }
}

module.exports = { handle };
