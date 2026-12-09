const { LabelBuilder, MessageFlags, ModalBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const { can } = require('../config/permissions');
const events = require('../modules/events/events.service');
const { normalizeSchedule } = require('../modules/events/eventExpress.service');
const { sizes } = require('../modules/events/groupPreset');
const { safeDeferReply, safeEditReply } = require('../utils/interactions');

function field(id, label, maxLength, style = TextInputStyle.Short) {
  return new LabelBuilder().setLabel(label).setTextInputComponent(
    new TextInputBuilder().setCustomId(id).setStyle(style).setRequired(true).setMaxLength(maxLength)
  );
}

async function handle(interaction) {
  const [, action, id, owner] = interaction.customId.split(':');
  if (action === 'choose' || action === 'weapon' || action === 'leave') {
    const eventId = Number(id);
    if (action === 'choose') {
      return interaction.reply({ ...events.groupPresetChoices(interaction, eventId), flags: MessageFlags.Ephemeral });
    }
    if (!await safeDeferReply(interaction, { flags: MessageFlags.Ephemeral })) return;
    if (action === 'leave') {
      await events.leaveGroupPreset(interaction, eventId);
      return safeEditReply(interaction, { content: 'Você saiu da composição.' });
    }
    const slot = await events.joinGroupPreset(interaction, eventId, interaction.values[0]);
    return safeEditReply(interaction, { content: `Vaga reservada: **${slot.slot_label}**.` });
  }
  if (!interaction.guildId || !can(interaction.member, 'createEvent')) {
    return interaction.reply({ content: 'Você não tem permissão para criar eventos.', flags: MessageFlags.Ephemeral });
  }
  if (action === 'open') {
    const size = new StringSelectMenuBuilder().setCustomId('size').setRequired(true)
      .addOptions(sizes.map((value) => ({ label: `${value} membros`, value })));
    return interaction.showModal(new ModalBuilder()
      .setCustomId(`group_preset:publish:${interaction.id}:${interaction.user.id}`)
      .setTitle('Teste · Criar evento')
      .addLabelComponents(
        field('title', 'Título', 100),
        field('description', 'Descrição', 1500, TextInputStyle.Paragraph),
        field('schedule', 'Dia e horário UTC · DD/MM/AAAA HH:mm', 16),
        field('image', 'Link direto da imagem da build', 1000),
        new LabelBuilder().setLabel('Quantidade de membros').setStringSelectMenuComponent(size)
      ));
  }
  if (action !== 'publish' || owner !== interaction.user.id) return;
  if (!await safeDeferReply(interaction, { flags: MessageFlags.Ephemeral })) return;
  const read = (name) => interaction.fields.getTextInputValue(name).trim();
  const schedule = /^(\d{2}\/\d{2}\/\d{4})\s+(\d{2}:\d{2})$/.exec(read('schedule'));
  if (!schedule) throw new Error('Use DD/MM/AAAA HH:mm em UTC.');
  const event = await events.createGroupPreset(interaction, {
    title: read('title'), description: read('description'), scheduledTime: normalizeSchedule(schedule[1], schedule[2]),
    image: read('image'), size: interaction.fields.getStringSelectValues('size')[0], requestId: `preset-${id}`
  });
  return safeEditReply(interaction, { content: event.message_id
    ? `Evento **${event.event_code}** publicado. https://discord.com/channels/${interaction.guildId}/${event.message_channel_id}/${event.message_id}`
    : `Publicação de **${event.event_code}** em verificação.` });
}

module.exports = { handle };
