const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, ModalBuilder,
  StringSelectMenuBuilder, TextInputBuilder, TextInputStyle
} = require('discord.js');
const ids = require('../config/ids');
const { can } = require('../config/permissions');
const { createExpiringStore } = require('../runtime/expiringStore');
const catalog = require('../modules/events/personalizedCatalog');
const events = require('../modules/events/events.service');
const repo = require('../modules/events/events.repository');
const customEventWizard = require('../modules/events/customEventWizard.service');
const remoteImages = require('../modules/events/remoteImage.service');
const { parseAlbionEventTime } = require('../modules/events/eventReminders.service');

const drafts = createExpiringStore({ ttlMs: 15 * 60_000 });
const privateReply = { flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } };
const row = (...components) => new ActionRowBuilder().addComponents(...components);
const button = (id, label, style = ButtonStyle.Secondary) => new ButtonBuilder()
  .setCustomId(`personalized:${id}`).setLabel(label).setStyle(style);
const roleLabels = { tank: 'Tank', healer: 'Healer', support: 'Suporte', dps: 'DPS' };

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
  const options = catalog.listWeapons(guildId).map((weapon) => ({
    label: weapon.name, value: String(weapon.id),
    ...(weapon.emoji_id ? { emoji: { id: weapon.emoji_id, name: weapon.emoji_name || 'arma' } } : {})
  }));
  const content = [
    `**${catalog.escapeLabel(draft.name)}** · ${draft.slots.length}/${catalog.MAX_SLOTS} vagas`,
    `Nova vaga: **${roleLabels[draft.role]}**`,
    ...draft.slots.map((slot, index) => `${index + 1}. ${roleLabels[slot.role]} · ${catalog.escapeLabel(slot.weapon.name)}`)
  ].join('\n');
  const components = [];
  const pages = Math.max(1, Math.ceil(options.length / 25));
  const currentPage = Math.min(Math.max(0, Number(page) || 0), pages - 1);
  if (draft.slots.length < catalog.MAX_SLOTS && options.length) {
    components.push(row(new StringSelectMenuBuilder().setCustomId(`personalized:weapon_pick:${key}:${currentPage}`)
      .setPlaceholder(`Adicionar arma como ${roleLabels[draft.role]}`)
      .addOptions(options.slice(currentPage * 25, (currentPage + 1) * 25))));
  }
  const roleControls = catalog.roles.map((role) => button(`role_${role}:${key}:${currentPage}`, roleLabels[role],
    draft.role === role ? ButtonStyle.Primary : ButtonStyle.Secondary));
  if (pages > 1) roleControls.push(button(`page_weapon_pick:${key}:${(currentPage + 1) % pages}`, `Armas ${currentPage + 1}/${pages}`));
  components.push(row(...roleControls));
  if (draft.slots.length) {
    components.push(row(new StringSelectMenuBuilder().setCustomId(`personalized:slot_pick:${key}:${page}`)
      .setPlaceholder('Selecione uma vaga para mover ou remover')
      .addOptions(draft.slots.map((slot, index) => ({
        label: `${index + 1}. ${roleLabels[slot.role]} · ${slot.weapon.name}`.slice(0, 100), value: String(index)
      })))));
  }
  components.push(row(
    button(`slot_up:${key}:${page}`, 'Mover acima').setDisabled(draft.selected == null || draft.selected === 0),
    button(`slot_down:${key}:${page}`, 'Mover abaixo').setDisabled(draft.selected == null || draft.selected === draft.slots.length - 1),
    button(`slot_remove:${key}:${page}`, 'Remover').setDisabled(draft.selected == null),
    button(`save_template:${key}`, 'Salvar', ButtonStyle.Success).setDisabled(!draft.slots.length)
  ));
  return { content, components, allowedMentions: { parse: [] } };
}

function templatePicker(guildId, key, page) {
  const options = catalog.listTemplates(guildId).map((template) => ({ label: template.name, value: String(template.id) }));
  return choices('preview', key, options, page, 'Escolha um template para revisar antes de publicar.');
}

function managementPicker(guildId, kind, page = 0) {
  const items = kind === 'weapon' ? catalog.listWeapons(guildId) : catalog.listTemplates(guildId);
  return choices(`${kind}_manage`, 'list', items.map((item) => ({ label: item.name, value: String(item.id) })), page,
    kind === 'weapon' ? '**Catálogo de armas**' : '**Templates personalizados**', [button('menu', 'Voltar')]);
}

function weaponEmojiPicker(interaction, key, page, draft) {
  const emojis = [...interaction.guild.emojis.cache.values()].filter((emoji) => emoji.available !== false);
  const similar = (emoji) => catalog.nameKey(emoji.name).replace(/\W/gu, '');
  const target = catalog.nameKey(draft.name).replace(/\W/gu, '');
  const matches = (emoji) => target && similar(emoji) && (similar(emoji).includes(target) || target.includes(similar(emoji)));
  emojis.sort((a, b) => Number(Boolean(matches(b))) - Number(Boolean(matches(a))) || a.name.localeCompare(b.name));
  const options = emojis.map((emoji) => ({ label: emoji.name, value: emoji.id, emoji: { id: emoji.id } }));
  const controls = [];
  if (draft.originalEmojiId) controls.push(button(`emoji_keep:${key}`, 'Manter emoji atual'));
  controls.push(button(`emoji_skip:${key}`, 'Salvar sem emoji'));
  return choices('emoji_pick', key, options, page, 'Escolha um emoji do servidor ou salve a arma sem emoji.', controls);
}

function draftFor(interaction, key) {
  const draft = drafts.get(key) || catalog.getDraft(key, interaction.user.id, interaction.guildId);
  if (!draft || draft.owner !== interaction.user.id || draft.guildId !== interaction.guildId) {
    throw new Error('Esse formulário expirou. Abra o botão Personalizado novamente.');
  }
  drafts.set(key, draft);
  return draft;
}

function beginDraft(interaction, fields) {
  const key = interaction.id;
  const draft = { ...fields, id: key, owner: interaction.user.id, guildId: interaction.guildId };
  drafts.set(key, draft);
  catalog.saveDraft(draft);
  return [key, draft];
}

function persistDraft(draft) {
  drafts.set(draft.id, draft);
  catalog.saveDraft(draft);
  return draft;
}

function endDraft(draft) {
  if (!draft) return;
  drafts.delete(draft.id);
  catalog.deleteDraft(draft.id, draft.owner);
}

function storedEvent(interaction, key) {
  return repo.getEventCreationRequest(`personalized:${key}`, interaction.user.id, interaction.guildId);
}

function eventSchedule(value, now = new Date()) {
  try {
    return catalog.scheduledTime(value, now.getTime());
  } catch (relativeError) {
    try {
      const normalized = customEventWizard.normalizeCtaDateTime(value, now);
      const parsed = parseAlbionEventTime(normalized);
      if (!parsed || parsed <= now) throw new Error('past');
      return normalized;
    } catch {
      throw new Error('Informe um tempo como 30 min ou uma data/hora UTC futura como 18/12/2026 21:00.');
    }
  }
}

async function previewPayload(interaction, key, draft, templateId) {
  const template = catalog.getTemplate(interaction.guildId, templateId);
  const slots = catalog.getTemplateSlots(interaction.guildId, templateId);
  const emojis = await catalog.guildEmojis(interaction.guild);
  const resolved = await Promise.all(slots.map(async (slot) => ({
    ...slot, emoji: await catalog.resolveWeaponEmoji(interaction.guild, slot.weapon, { emojis })
  })));
  draft.templateId = template.id;
  persistDraft(draft);
  const ambiguous = resolved.find((slot) => !slot.emoji
    && catalog.weaponEmojiCandidates(emojis, slot.weapon).length > 1);
  if (ambiguous) {
    const candidates = catalog.weaponEmojiCandidates(emojis, ambiguous.weapon).slice(0, 25);
    return {
      content: `Encontrei mais de um emoji parecido com **${catalog.escapeLabel(ambiguous.weapon.name)}**. Escolha o correto:`,
      embeds: [], components: [row(new StringSelectMenuBuilder()
        .setCustomId(`personalized:repair_emoji:${key}:${ambiguous.weapon.id}`)
        .setPlaceholder('Escolha o emoji da arma')
        .addOptions(candidates.map((emoji) => ({ label: emoji.name, value: emoji.id, emoji: { id: emoji.id } }))))],
      allowedMentions: { parse: [] }
    };
  }
  const parsed = parseAlbionEventTime(draft.scheduledTime);
  const unix = parsed ? Math.floor(parsed.getTime() / 1000) : 0;
  const lines = resolved.map((slot, index) => {
    const emoji = slot.emoji ? `<:${slot.emoji.name}:${slot.emoji.id}> ` : '';
    return `${index + 1}. ${emoji}${roleLabels[slot.role]} · ${catalog.escapeLabel(slot.weapon.name)}`;
  });
  const embed = new EmbedBuilder().setTitle(draft.title).setDescription([
    draft.description,
    `Template: **${catalog.escapeLabel(template.name)}**`,
    `Horário UTC: **${draft.scheduledTime}**${unix ? ` · <t:${unix}:F>` : ''}`,
    '', '**Vagas**', ...lines
  ].join('\n').slice(0, 4096));
  if (draft.buildImageUrl) embed.addFields({ name: 'Imagem geral', value: draft.buildImageUrl.slice(0, 1024) });
  return {
    content: '**Prévia privada** · Nada foi publicado ainda.', embeds: [embed],
    components: [row(
      button(`confirm:${key}`, 'Confirmar publicação', ButtonStyle.Success),
      button(`choose_template:${key}`, 'Trocar template'),
      button('menu', 'Cancelar')
    )], allowedMentions: { parse: [] }
  };
}

async function publish(interaction, key) {
  const existing = storedEvent(interaction, key);
  if (existing?.status === 'cancelled' && !existing.message_id) {
    throw new Error('O Discord recusou o envio. Abra um novo formulário depois de corrigir o erro de publicação.');
  }
  let fields = {};
  if (!existing) {
    const draft = draftFor(interaction, key);
    if (!draft.templateId) throw new Error('Escolha e revise um template antes de publicar.');
    const slots = catalog.getTemplateSlots(interaction.guildId, draft.templateId);
    const emojis = await catalog.guildEmojis(interaction.guild);
    const resolved = await Promise.all(slots.map(async (slot) => ({
      ...slot,
      emoji: await catalog.resolveWeaponEmoji(interaction.guild, slot.weapon, { emojis })
    })));
    let generalImage = null;
    if (draft.buildImageUrl) {
      generalImage = await remoteImages.downloadImage(draft.buildImageUrl, { baseName: `evento-${key}` });
    }
    const counts = Object.fromEntries(catalog.roles.map((role) => [role, resolved.filter((slot) => slot.role === role).length]));
    fields = {
      title: draft.title, description: draft.description, location: '',
      scheduledTime: draft.scheduledTime,
      tankSlots: counts.tank, healerSlots: counts.healer, supportSlots: counts.support, dpsSlots: counts.dps,
      contentType: 'personalized', audience: 'member', postChannelId: ids.channels.pingContent,
      messageContent: '', allowedMentions: { parse: [] },
      ...(generalImage ? { files: [generalImage], buildImageAttachmentName: generalImage.name } : {}),
      customEvent: {
        eventDay: '', timeRange: '', lootRules: '', consumables: '', mountRequirement: '',
        buildImageUrl: generalImage ? `attachment://${generalImage.name}` : null,
        slots: resolved.map((slot) => {
          const roleIndex = resolved.filter((candidate) => candidate.role === slot.role).indexOf(slot) + 1;
          return {
            role: slot.role, index: roleIndex, value: slot.weapon.name,
            buildUrl: slot.weapon.image_url, emojiId: slot.emoji?.id, emojiName: slot.emoji?.name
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
  if (!existing) endDraft(draftFor(interaction, key));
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
      const options = unique.map((slot) => ({
        label: `${roleLabels[slot.role] || slot.role} · ${slot.slot_label}`.slice(0, 100),
        value: `${slot.role}:${slot.slot_index}`
      }));
      const payload = choices('icon_view', key, options, 0, 'Escolha a arma para abrir a imagem do seu ícone.');
      return interaction.reply({ ...payload, ...privateReply });
    }
    await interaction.deferReply(privateReply);
    const [role, slotIndex] = String(interaction.values[0]).includes(':')
      ? interaction.values[0].split(':') : ['dps', interaction.values[0]];
    const slot = await events.joinCustomEventSlot(interaction, event.id, role, Number(slotIndex));
    return interaction.editReply({ content: `Inscrição confirmada na vaga de **${catalog.escapeLabel(slot.slot_label)}**.` });
  }
  if (action === 'icon_view') {
    const event = repo.getEvent(key);
    const [role, slotIndex] = String(interaction.values[0]).split(':');
    const slot = event?.content_type === 'personalized' && repo.listCustomEventSlots(event.id)
      .find((entry) => entry.role === role && String(entry.slot_index) === slotIndex && entry.build_url);
    if (!slot) throw new Error('Ícone não encontrado.');
    const image = await remoteImages.downloadImage(slot.build_url, { baseName: `arma-${event.id}-${slot.slot_index}` });
    return interaction.update({
      embeds: [{ title: slot.slot_label, image: { url: `attachment://${image.name}` } }],
      files: [image], allowedMentions: { parse: [] }
    });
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
        button('new_event', 'Criar evento', ButtonStyle.Primary),
        button('add_weapon', 'Adicionar arma ao catálogo'),
        button('new_template', 'Criar template'),
        button('manage_weapons', 'Gerenciar armas'),
        button('manage_templates', 'Gerenciar templates')
      )] });
    case 'manage_weapons':
      return interaction.reply({ ...privateReply, ...managementPicker(interaction.guildId, 'weapon') });
    case 'manage_templates':
      return interaction.reply({ ...privateReply, ...managementPicker(interaction.guildId, 'template') });
    case 'page_weapon_manage':
      return interaction.update(managementPicker(interaction.guildId, 'weapon', page));
    case 'page_template_manage':
      return interaction.update(managementPicker(interaction.guildId, 'template', page));
    case 'weapon_manage': {
      const weapon = catalog.getWeapon(interaction.guildId, interaction.values[0]);
      if (!weapon) throw new Error('Arma não encontrada.');
      const emoji = weapon.emoji_id ? `<:${weapon.emoji_name || 'arma'}:${weapon.emoji_id}>` : 'Sem emoji';
      return interaction.update({
        content: `**${catalog.escapeLabel(weapon.name)}**\n${emoji}\n${weapon.image_url || 'Sem imagem'}`,
        components: [row(
          button(`weapon_edit:${weapon.id}`, 'Editar', ButtonStyle.Primary),
          button(`weapon_delete:${weapon.id}`, 'Excluir', ButtonStyle.Danger),
          button('manage_weapons', 'Voltar')
        )], allowedMentions: { parse: [] }
      });
    }
    case 'weapon_edit': {
      const weapon = catalog.getWeapon(interaction.guildId, key);
      if (!weapon) throw new Error('Arma não encontrada.');
      const modal = form(`weapon_edit_form:${weapon.id}`, 'Editar arma', [
        ['name', 'Nome da arma', 40], ['image', 'Link da imagem do ícone', 400, false]
      ]);
      modal.components[0].components[0].setValue(weapon.name);
      if (weapon.image_url) modal.components[1].components[0].setValue(weapon.image_url);
      return interaction.showModal(modal);
    }
    case 'weapon_edit_form': {
      const weapon = catalog.getWeapon(interaction.guildId, key);
      if (!weapon) throw new Error('Arma não encontrada.');
      const [id, draft] = beginDraft(interaction, {
        editWeaponId: weapon.id, name: required('name'), imageUrl: catalog.imageUrl(value('image')),
        originalEmojiId: weapon.emoji_id, originalEmojiName: weapon.emoji_name
      });
      await catalog.guildEmojis(interaction.guild);
      return interaction.reply({ ...privateReply, ...weaponEmojiPicker(interaction, id, 0, draft) });
    }
    case 'weapon_delete': {
      const weapon = catalog.getWeapon(interaction.guildId, key);
      if (!weapon) throw new Error('Arma não encontrada.');
      const dependencies = catalog.templatesUsingWeapon(interaction.guildId, weapon.id);
      if (dependencies.length) throw new Error(`Remova primeiro a arma dos templates: ${dependencies.map(({ name }) => name).join(', ')}.`);
      return interaction.update({
        content: `Excluir definitivamente **${catalog.escapeLabel(weapon.name)}**?`,
        components: [row(
          button(`weapon_delete_confirm:${weapon.id}`, 'Confirmar exclusão', ButtonStyle.Danger),
          button('manage_weapons', 'Cancelar')
        )]
      });
    }
    case 'weapon_delete_confirm':
      catalog.deleteWeapon(interaction.guildId, key);
      return interaction.update({ content: 'Arma excluída.', components: [row(button('manage_weapons', 'Voltar ao catálogo'))] });
    case 'template_manage': {
      const template = catalog.getTemplate(interaction.guildId, interaction.values[0]);
      if (!template) throw new Error('Template não encontrado.');
      const slots = catalog.getTemplateSlots(interaction.guildId, template.id);
      return interaction.update({
        content: [`**${catalog.escapeLabel(template.name)}** · ${slots.length} vagas`,
          ...slots.map((slot, index) => `${index + 1}. ${roleLabels[slot.role]} · ${catalog.escapeLabel(slot.weapon.name)}`)].join('\n'),
        components: [row(
          button(`template_edit:${template.id}`, 'Editar', ButtonStyle.Primary),
          button(`template_duplicate:${template.id}`, 'Duplicar'),
          button(`template_delete:${template.id}`, 'Excluir', ButtonStyle.Danger),
          button('manage_templates', 'Voltar')
        )], allowedMentions: { parse: [] }
      });
    }
    case 'template_edit': {
      const template = catalog.getTemplate(interaction.guildId, key);
      if (!template) throw new Error('Template não encontrado.');
      const modal = form(`template_edit_form:${template.id}`, 'Editar template', [['name', 'Nome do template', 60]]);
      modal.components[0].components[0].setValue(template.name);
      return interaction.showModal(modal);
    }
    case 'template_edit_form': {
      const template = catalog.getTemplate(interaction.guildId, key);
      if (!template) throw new Error('Template não encontrado.');
      const [id, draft] = beginDraft(interaction, {
        editTemplateId: template.id, expectedRevision: template.edit_revision,
        name: required('name'), slots: catalog.getTemplateSlots(interaction.guildId, template.id),
        role: 'dps', selected: null
      });
      return interaction.reply({ ...privateReply, ...templateBuilder(interaction.guildId, id, draft, 0) });
    }
    case 'template_duplicate': {
      const template = catalog.getTemplate(interaction.guildId, key);
      if (!template) throw new Error('Template não encontrado.');
      const modal = form(`template_duplicate_form:${template.id}`, 'Duplicar template', [['name', 'Nome da cópia', 60]]);
      modal.components[0].components[0].setValue(`${template.name} cópia`.slice(0, 60));
      return interaction.showModal(modal);
    }
    case 'template_duplicate_form':
      catalog.duplicateTemplate(interaction.guildId, key, required('name'));
      return interaction.reply({ ...privateReply, content: 'Template duplicado.', components: [row(button('manage_templates', 'Ver templates'))] });
    case 'template_delete': {
      const template = catalog.getTemplate(interaction.guildId, key);
      if (!template) throw new Error('Template não encontrado.');
      return interaction.update({
        content: `Excluir **${catalog.escapeLabel(template.name)}**? Eventos publicados serão preservados.`,
        components: [row(
          button(`template_delete_confirm:${template.id}`, 'Confirmar exclusão', ButtonStyle.Danger),
          button('manage_templates', 'Cancelar')
        )]
      });
    }
    case 'template_delete_confirm':
      catalog.deleteTemplate(interaction.guildId, key);
      return interaction.update({ content: 'Template excluído. Eventos publicados foram preservados.', components: [row(button('manage_templates', 'Voltar'))] });
    case 'add_weapon':
      return interaction.showModal(form('weapon_form', 'Adicionar arma', [
        ['name', 'Nome da arma', 40], ['image', 'Link da imagem do ícone', 400, false]
      ]));
    case 'weapon_form': {
      const name = required('name');
      const image = catalog.imageUrl(value('image'));
      const [id, draft] = beginDraft(interaction, { name, imageUrl: image });
      await catalog.guildEmojis(interaction.guild);
      return interaction.reply({ ...privateReply, ...weaponEmojiPicker(interaction, id, 0, draft) });
    }
    case 'page_emoji_pick':
      return interaction.update(weaponEmojiPicker(interaction, key, page, draftFor(interaction, key)));
    case 'emoji_skip':
    case 'emoji_keep':
    case 'emoji_pick': {
      const draft = draftFor(interaction, key);
      const emoji = action === 'emoji_pick' ? interaction.guild.emojis.cache.get(interaction.values[0])
        : action === 'emoji_keep' && draft.originalEmojiId
          ? { id: draft.originalEmojiId, name: draft.originalEmojiName }
          : null;
      if (action === 'emoji_pick' && !emoji) throw new Error('Esse emoji não está mais disponível.');
      if (draft.editWeaponId) {
        catalog.updateWeapon(interaction.guildId, draft.editWeaponId, {
          name: draft.name, imageUrl: draft.imageUrl, emojiId: emoji?.id || null, emojiName: emoji?.name || null
        });
      } else {
        catalog.saveWeapon(interaction.guildId, draft.name, emoji?.id || null, draft.imageUrl, emoji?.name || null);
      }
      endDraft(draft);
      return interaction.update({ content: 'Arma salva no catálogo.', components: [row(button('manage_weapons', 'Ver catálogo'))] });
    }
    case 'new_template':
      if (!catalog.listWeapons(interaction.guildId).length) throw new Error('Adicione uma arma ao catálogo primeiro.');
      return interaction.showModal(form('template_form', 'Criar template', [['name', 'Nome do template', 60]]));
    case 'template_form': {
      const [id, draft] = beginDraft(interaction, { name: required('name'), slots: [], role: 'dps', selected: null });
      return interaction.reply({ ...privateReply, ...templateBuilder(interaction.guildId, id, draft, 0) });
    }
    case 'weapon_pick':
    case 'page_weapon_pick': {
      const draft = draftFor(interaction, key);
      if (action === 'weapon_pick') {
        if (draft.slots.length >= catalog.MAX_SLOTS) throw new Error('O template já tem 25 vagas.');
        const weapon = catalog.listWeapons(interaction.guildId).find((entry) => String(entry.id) === interaction.values[0]);
        if (!weapon) throw new Error('Arma não encontrada.');
        draft.slots.push({ role: draft.role, weapon });
        draft.selected = draft.slots.length - 1;
      }
      persistDraft(draft);
      return interaction.update(templateBuilder(interaction.guildId, key, draft, page));
    }
    case 'role_tank':
    case 'role_healer':
    case 'role_support':
    case 'role_dps': {
      const draft = draftFor(interaction, key);
      draft.role = action.slice(5);
      persistDraft(draft);
      return interaction.update(templateBuilder(interaction.guildId, key, draft, page));
    }
    case 'slot_pick': {
      const draft = draftFor(interaction, key);
      draft.selected = Number(interaction.values[0]);
      persistDraft(draft);
      return interaction.update(templateBuilder(interaction.guildId, key, draft, page));
    }
    case 'slot_up':
    case 'slot_down':
    case 'slot_remove': {
      const draft = draftFor(interaction, key);
      const index = Number(draft.selected);
      if (!Number.isInteger(index) || !draft.slots[index]) throw new Error('Selecione uma vaga primeiro.');
      if (action === 'slot_remove') {
        draft.slots.splice(index, 1);
        draft.selected = null;
      } else {
        const target = index + (action === 'slot_up' ? -1 : 1);
        if (draft.slots[target]) {
          [draft.slots[index], draft.slots[target]] = [draft.slots[target], draft.slots[index]];
          draft.selected = target;
        }
      }
      persistDraft(draft);
      return interaction.update(templateBuilder(interaction.guildId, key, draft, page));
    }
    case 'save_template': {
      const draft = draftFor(interaction, key);
      if (draft.editTemplateId) {
        catalog.updateTemplate(interaction.guildId, draft.editTemplateId, {
          name: draft.name, slots: draft.slots, expectedRevision: draft.expectedRevision
        });
      } else {
        catalog.saveTemplate(interaction.guildId, draft.name, draft.slots);
      }
      endDraft(draft);
      return interaction.update({ content: 'Template salvo e pronto para usar.', components: [row(button('manage_templates', 'Ver templates'))] });
    }
    case 'new_event':
      if (!catalog.listTemplates(interaction.guildId).length) throw new Error('Crie um template primeiro.');
      return interaction.showModal(form('event_form', 'Criar evento personalizado', [
        ['title', 'Título', 100], ['description', 'Descrição', 1000, true, TextInputStyle.Paragraph],
        ['delay', 'Quando? Tempo ou data/hora UTC', 80], ['image', 'Link da imagem geral das builds', 400, false]
      ]));
    case 'event_form': {
      const delay = required('delay');
      const scheduledTime = eventSchedule(delay);
      const [id] = beginDraft(interaction, {
        title: required('title'), description: required('description'), scheduledTime,
        buildImageUrl: catalog.imageUrl(value('image'))
      });
      return interaction.reply({ ...privateReply, ...templatePicker(interaction.guildId, id, 0) });
    }
    case 'page_preview':
      draftFor(interaction, key);
      return interaction.update(templatePicker(interaction.guildId, key, page));
    case 'preview': {
      const draft = draftFor(interaction, key);
      return interaction.update(await previewPayload(interaction, key, draft, interaction.values[0]));
    }
    case 'repair_emoji': {
      const draft = draftFor(interaction, key);
      const emoji = interaction.guild.emojis.cache.get(interaction.values[0]);
      const weapon = catalog.getWeapon(interaction.guildId, page);
      if (!emoji || !weapon) throw new Error('O emoji ou a arma não está mais disponível.');
      catalog.updateWeapon(interaction.guildId, weapon.id, { emojiId: emoji.id, emojiName: emoji.name });
      return interaction.update(await previewPayload(interaction, key, draft, draft.templateId));
    }
    case 'choose_template':
      return interaction.update(templatePicker(interaction.guildId, key, 0));
    case 'confirm':
      return publish(interaction, key);
    default:
      throw new Error('Opção desconhecida do painel Personalizado.');
  }
}

module.exports = { eventSchedule, handle };
