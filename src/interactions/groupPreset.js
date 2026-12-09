const { ActionRowBuilder, ButtonBuilder, ButtonStyle, LabelBuilder, MessageFlags, ModalBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const { can } = require('../config/permissions');
const events = require('../modules/events/events.service');
const { scheduleFromInput } = require('../modules/events/groupPreset');
const { safeDeferReply, safeEditReply } = require('../utils/interactions');

function field(id, label, maxLength, style = TextInputStyle.Short, required = true) {
  return new LabelBuilder().setLabel(label).setTextInputComponent(
    new TextInputBuilder().setCustomId(id).setStyle(style).setRequired(required).setMaxLength(maxLength)
  );
}

async function handle(interaction) {
  const [, action, id, owner] = interaction.customId.split(':');
  if (action === 'manage') return require('./groupPresetManager').handle(interaction);
  if (action === 'panel') {
    const components = [];
    if (can(interaction.member, 'createEvent')) components.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('group_preset:open').setLabel('Teste').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('group_preset:manage').setLabel('Gerenciar composições').setStyle(ButtonStyle.Secondary)
    ));
    return interaction.reply({ ...events.pingContentIndexPayload(), components, flags: MessageFlags.Ephemeral });
  }
  if (action === 'choose' || action === 'weapon' || action === 'leave') {
    const eventId = Number(id);
    if (action === 'choose') {
      const reply = (withEmojis) => interaction.reply({
        ...events.groupPresetChoices(interaction, eventId, { withEmojis }), flags: MessageFlags.Ephemeral
      });
      try {
        return await reply(true);
      } catch (error) {
        if (error.code !== 50035 || !/COMPONENT_INVALID_EMOJI/.test(error.message)) throw error;
        return reply(false);
      }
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
      .addOptions(require('../modules/events/guildPresets').list(interaction.guildId).map(m => ({ label: m.name, value: m.key, description: m.slots.length + ' vagas' })));
    return interaction.showModal(new ModalBuilder()
      .setCustomId(`group_preset:publish:${interaction.id}:${interaction.user.id}`)
      .setTitle('Teste · Criar evento')
      .addLabelComponents(
        field('title', 'Título', 100),
        field('description', 'Descrição', 1500, TextInputStyle.Paragraph),
        field('schedule', 'Hora UTC ou minutos a partir de agora', 5)
          .setDescription('Ex.: 20:30 (hoje ou amanhã), 15 ou 120 (daqui a esse número de minutos).'),
        field('image', 'Link da imagem da build (opcional)', 1000, TextInputStyle.Short, false),
        new LabelBuilder().setLabel('Composição do grupo').setStringSelectMenuComponent(size)
      ));
  }
  if (action !== 'publish' || owner !== interaction.user.id) return;
  if (!await safeDeferReply(interaction, { flags: MessageFlags.Ephemeral })) return;
  const read = (name) => interaction.fields.getTextInputValue(name).trim();
  const event = await events.createGroupPreset(interaction, {
    title: read('title'), description: read('description'), scheduledTime: scheduleFromInput(read('schedule')),
    image: read('image'), size: interaction.fields.getStringSelectValues('size')[0], requestId: `preset-${id}`
  });
  return safeEditReply(interaction, { content: event.message_id
    ? `Evento **${event.event_code}** publicado. https://discord.com/channels/${interaction.guildId}/${event.message_channel_id}/${event.message_id}`
    : `Publicação de **${event.event_code}** em verificação.` });
}

module.exports = { handle };
