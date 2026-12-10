const { ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const ids = require('../config/ids');
const { hasAnyRole } = require('../config/permissions');
const events = require('../modules/events/events.repository');
const { renderEventTaxReport, summarizeEventTax } = require('../modules/events/eventTaxReport');
const { safeDeferReply, safeEditReply } = require('../utils/interactions');

const commands = new Set(['!arrecadação', '!arrecadacao', '!arredação']);
const weekMs = 7 * 24 * 60 * 60 * 1000;
const silverFormatter = new Intl.NumberFormat('pt-BR');

async function handleMessage(message) {
  if (message.author?.bot || message.guild?.id !== ids.guildId) return false;
  if (!commands.has(message.content?.trim().toLowerCase())) return false;

  const end = message.createdTimestamp;
  const total = events.sumApprovedEventTax(new Date(end - weekMs), new Date(end));
  await message.reply({
    content: `**Taxas dos loots aprovados nos últimos 7 dias:** ${silverFormatter.format(total)} de prata.`,
    components: [new ActionRowBuilder().addComponents(new ButtonBuilder()
      .setCustomId(`event_tax:details:${end}:${total}`)
      .setLabel('Mais detalhes')
      .setStyle(ButtonStyle.Secondary))],
    allowedMentions: { repliedUser: false }
  });
  return true;
}

async function handleDetails(interaction) {
  if (interaction.guildId !== ids.guildId || interaction.message?.author?.id !== interaction.client.user.id) return;
  if (!interaction.member || !hasAnyRole(interaction.member, ['member', 'staff', 'adm', 'treasurer'])) {
    return interaction.reply({
      content: 'O detalhamento está disponível para membros da guilda e staff.',
      flags: MessageFlags.Ephemeral
    });
  }

  const match = /^event_tax:details:(\d{13}):(\d+)$/.exec(interaction.customId);
  if (!match) return interaction.reply({ content: 'Execute !arrecadação novamente.', flags: MessageFlags.Ephemeral });
  if (!(await safeDeferReply(interaction, { flags: MessageFlags.Ephemeral }))) return;

  const end = new Date(Number(match[1]));
  const start = new Date(end.getTime() - weekMs);
  const report = summarizeEventTax(events.listApprovedEventTaxDetails(start, end));
  if (report.total !== Number(match[2])) {
    return safeEditReply(interaction, { content: 'O total deste período mudou. Use !arrecadação para abrir uma nova consulta.' });
  }
  const attachment = new AttachmentBuilder(Buffer.from(renderEventTaxReport(report, start, end)), {
    name: `arrecadacao-${end.toISOString().slice(0, 10)}.html`
  });
  return safeEditReply(interaction, { content: 'Abra o relatório HTML para ver o ranking e os eventos.', files: [attachment] });
}

module.exports = { handleDetails, handleMessage };
