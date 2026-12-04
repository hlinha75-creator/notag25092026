const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags,
  ModalBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle
} = require('discord.js');
const { can } = require('../config/permissions');
const repo = require('../modules/events/events.repository');
const models = require('../modules/events/eventTemplates.service');
const eventTypes = require('../modules/events/eventTypes');

const pageSize = 25;
const row = (...items) => new ActionRowBuilder().addComponents(items);
const button = (action, label) => new ButtonBuilder().setCustomId(`event_model:${action}`)
  .setLabel(label).setStyle(ButtonStyle.Secondary);

function modelList(creatorId, requestedPage = 0) {
  const all = repo.listAllSavedEventConfigurations(creatorId);
  const pageCount = Math.max(1, Math.ceil(all.length / pageSize));
  const page = Math.max(0, Math.min(requestedPage || 0, pageCount - 1));
  const templates = all.slice(page * pageSize, (page + 1) * pageSize);
  const controls = [];
  if (templates.length) {
    controls.push(row(new StringSelectMenuBuilder().setCustomId('event_model:select')
      .setPlaceholder('Selecione um modelo').addOptions(templates.map((template) => ({
        label: template.name, value: String(template.id),
        description: [eventTypes.eventTypeLabel(template.content_type),
          template.favorite_time_utc ? `${template.favorite_time_utc} UTC · favorito` : null].filter(Boolean).join(' · ')
      })))));
  }
  if (pageCount > 1) controls.push(row(
    button(`page:${page - 1}`, 'Anterior').setDisabled(page === 0),
    button(`page:${page + 1}`, 'Próxima').setDisabled(page === pageCount - 1)
  ));
  return {
    content: templates.length
      ? '**Meus modelos**\nUse a edição para definir a hora favorita em UTC.'
      : 'Você ainda não tem modelos. Salve uma configuração após publicar um evento.',
    embeds: [], components: controls, allowedMentions: { parse: [] }
  };
}

function editSavedComponents(templateId) {
  return [row(button(`edit:${templateId}`, 'Editar ou favoritar modelo'))];
}

function details(template) {
  return {
    content: [
      `**${template.name}** · ${eventTypes.eventTypeLabel(template.content_type)}`,
      template.title, template.location,
      template.favorite_time_utc ? `⭐ Favorito às **${template.favorite_time_utc} UTC**` : null
    ].filter(Boolean).join('\n'),
    embeds: [],
    components: [row(
      button(`edit:${template.id}`, 'Editar modelo'),
      button(`duplicate:${template.id}`, 'Duplicar modelo'),
      button('page:0', 'Voltar aos modelos')
    )],
    allowedMentions: { parse: [] }
  };
}

function textInput(id, label, maxLength, value, { required = true, paragraph = false } = {}) {
  const input = new TextInputBuilder().setCustomId(id).setLabel(label).setMaxLength(maxLength)
    .setStyle(paragraph ? TextInputStyle.Paragraph : TextInputStyle.Short).setRequired(required);
  if (value) input.setValue(value.slice(0, maxLength));
  return row(input);
}

function editor(template, duplicate) {
  const modal = new ModalBuilder()
    .setCustomId(`event_model:${duplicate ? 'copy' : 'save'}:${template.id}:${template.edit_revision}`)
    .setTitle(duplicate ? 'Duplicar modelo' : 'Editar modelo')
    .addComponents(
      textInput('name', 'Nome do modelo', 80, duplicate ? `${template.name.slice(0, 72)} cópia` : template.name),
      textInput('title', 'Título do evento', 100, template.title),
      textInput('location', 'Local', 100, template.location, { required: false }),
      textInput('description', 'Descrição e requisitos', 1000, template.requirements, { required: false, paragraph: true })
    );
  if (models.canUseExpress(template)) {
    modal.addComponents(textInput('favoriteTime', 'Hora favorita (UTC) · HH:mm', 5,
      duplicate ? '' : template.favorite_time_utc, { required: false }));
  }
  return modal;
}

async function handle(interaction) {
  if (!interaction.guildId || !can(interaction.member, 'createEvent')) {
    return interaction.reply({ content: 'Você não tem permissão para gerenciar modelos.', flags: MessageFlags.Ephemeral });
  }
  const [, action, id, revision] = interaction.customId.split(':');
  const creatorId = interaction.user.id;
  if (action === 'list') return interaction.reply({ ...modelList(creatorId), flags: MessageFlags.Ephemeral });
  if (action === 'page') return interaction.update(modelList(creatorId, Number(id)));
  const template = models.requireTemplate(creatorId, action === 'select' ? interaction.values[0] : id);
  if (action === 'select') return interaction.update(details(template));
  if (action === 'edit' || action === 'duplicate') return interaction.showModal(editor(template, action === 'duplicate'));
  if (action === 'save' || action === 'copy') {
    const input = Object.fromEntries(['name', 'title', 'location', 'description'].map((key) => (
      [key, interaction.fields.getTextInputValue(key)]
    )));
    // The favorite field is optional and only displayed on compatible models.
    const favorite = interaction.fields.fields.get('favoriteTime');
    if (favorite) input.favoriteTime = favorite.value;
    const saved = models.editTemplate({ creatorId, templateId: template.id, revision, input, duplicate: action === 'copy' });
    return interaction.update(details(saved));
  }
}

module.exports = { handle, editSavedComponents };
