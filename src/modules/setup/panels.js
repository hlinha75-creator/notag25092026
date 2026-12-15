const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder
} = require('discord.js');
const ids = require('../../config/ids');
const env = require('../../config/env');
const { getDatabase } = require('../../database/connection');
const operations = require('../operations/operations.service');
const staffTutorial = require('../tutorials/staffTutorial.service');
const memberOnboarding = require('../tutorials/memberOnboarding.service');
const eventNotificationPreferences = require('../events/eventNotificationPreferences.service');
const { COMPOSITION_SHEET_URL } = require('../events/compositionRules');

const visualEventUrl = `${env.dashboardPublicBaseUrl}/pingcontent`;

const archiveEmbed = new EmbedBuilder()
  .setTitle('Arquivar')
  .setDescription('Exportacao e importacao manual de dados.')
  .setColor(0x805ad5);

const archiveComponents = [
  new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('csv:export_balances').setLabel('Exportar saldos').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('csv:export_transactions').setLabel('Logs financeiros').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('csv:export_audit').setLabel('Auditoria').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('guild:export_members_html').setLabel('Discord x Albion').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('csv:import_help').setLabel('Importar CSV').setStyle(ButtonStyle.Primary)
  )
];

const panels = [
  {
    type: 'create_event',
    channelId: ids.channels.createEvent,
    embed: new EmbedBuilder()
      .setTitle('Criar evento')
      .setDescription([
        'Abra o painel para ver seus modelos favoritos ou escolher outro tipo de evento.',
        '',
        'Prefere preencher data, hora e composição visualmente? Use também o **Criador de eventos no site**.'
      ].join('\n'))
      .setColor(0x3182ce),
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('panel:create_event').setLabel('Criar Evento').setEmoji('➕').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('personalized:menu').setLabel('Personalizado').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setLabel('Criar pelo site').setEmoji('🌐').setURL(visualEventUrl).setStyle(ButtonStyle.Link),
        new ButtonBuilder().setLabel('Planilha de composições').setEmoji('📋').setURL(COMPOSITION_SHEET_URL).setStyle(ButtonStyle.Link)
      )
    ]
  },
  {
    type: 'registration',
    channelId: ids.channels.register,
    embed: new EmbedBuilder().setTitle('Registro').setDescription('Clique para registrar seu nick do Albion e liberar acesso inicial.').setColor(0x38a169),
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('panel:registration').setLabel('Registrar Nick').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('panel:member_profile').setLabel('Meu perfil').setStyle(ButtonStyle.Secondary)
      )
    ]
  },
  {
    type: 'balance',
    channelId: ids.channels.consultBalance,
    embed: new EmbedBuilder().setTitle('Saldo').setDescription('Consulte saldo ou solicite saque.').setColor(0x38a169),
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('finance:balance').setLabel('Consultar').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('finance:withdraw').setLabel('Sacar').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId('finance:payment_request').setLabel('Service').setStyle(ButtonStyle.Danger)
      )
    ]
  },
  {
    type: 'admin',
    channelId: ids.channels.adminPanel,
    dynamic: operations.adminPanelPayload
  },
  {
    type: 'deposit',
    channelId: ids.channels.deposit,
    embed: new EmbedBuilder().setTitle('Deposito').setDescription('Staff pode criar deposito rapido dividido igualmente entre participantes.').setColor(0x38a169),
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('deposit:create').setLabel('Criar deposito').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('deposit:create_list').setLabel('Deposito por lista').setStyle(ButtonStyle.Success)
      )
    ]
  },
  {
    type: 'archive',
    channelId: ids.channels.archive,
    embed: archiveEmbed,
    components: archiveComponents
  },
  {
    type: 'member_tutorial',
    channelId: ids.channels.memberTutorial,
    dynamic: memberOnboarding.panelPayload
  },
  {
    type: 'staff_tutorial',
    channelId: ids.channels.staffTutorial,
    dynamic: staffTutorial.panelPayload
  }
];

const disabledPanelChannelIds = [
  ids.channels.memberList,
  ids.channels.notagChat,
  '1521169204059836607',
  ids.channels.pveCareer
].filter(Boolean);

async function upsertSetupPanels(client, { only = null } = {}) {
  const db = getDatabase();
  const results = [];
  for (const panel of panels) {
    if (only && panel.type !== only) continue;
    const channel = await client.channels.fetch(panel.channelId).catch(() => null);
    if (!channel?.isTextBased() || !channel.messages) {
      results.push({ type: panel.type, channelId: panel.channelId, ok: false, error: 'canal não encontrado ou incompatível' });
      continue;
    }
    const targetChannel = panel.type === 'admin' ? await operations.getAdminThreadTarget(client, panel.channelId) : channel;
    const previous = db.prepare('SELECT * FROM setup_messages WHERE channel_id = ?').get(panel.channelId);

    if (panel.type === 'admin' && previous) {
      const staleRootMessage = await channel.messages.fetch(previous.message_id).catch(() => null);
      if (staleRootMessage && staleRootMessage.channelId !== targetChannel.id) {
        await staleRootMessage.delete().catch(() => {});
      }
    }

    let message = previous ? await targetChannel.messages.fetch(previous.message_id).catch((error) => {
      if (only && error.code !== 10008) throw error;
      return null;
    }) : null;
    if (!message && only === 'create_event') {
      const recent = await targetChannel.messages.fetch({ limit: 100 });
      message = [...recent.values()].find((candidate) => candidate.author?.id === client.user?.id
        && candidate.components.some((row) => row.components.some((component) => component.customId === 'panel:create_event')));
    }
    try {
      const payload = panel.dynamic
        ? await panel.dynamic(channel.guild)
        : { embeds: panel.embeds || [panel.embed], components: panel.components };
      if (message) {
        await message.edit(payload);
      } else {
        message = await targetChannel.send(payload);
      }
      db.prepare(`
        INSERT INTO setup_messages (channel_id, message_id, panel_type, updated_at)
        VALUES (?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(channel_id) DO UPDATE SET message_id = excluded.message_id, panel_type = excluded.panel_type, updated_at = CURRENT_TIMESTAMP
      `).run(panel.channelId, message.id, panel.type);
      results.push({ type: panel.type, channelId: panel.channelId, ok: true });
    } catch (error) {
      results.push({
        type: panel.type,
        channelId: panel.channelId,
        ok: false,
        error: String(error?.message || error).slice(0, 160)
      });
    }
  }
  if (only) return results;
  await deleteDisabledSetupPanels(client, db);
  results.push(...await eventNotificationPreferences.upsertQuestionPanels(client));
  return results;
}

async function deleteDisabledSetupPanels(client, db) {
  for (const channelId of disabledPanelChannelIds) {
    const previous = db.prepare('SELECT * FROM setup_messages WHERE channel_id = ?').get(channelId);
    if (!previous) continue;
    const channel = await client.channels.fetch(channelId).catch(() => null);
    const message = channel?.messages
      ? await channel.messages.fetch(previous.message_id).catch(() => null)
      : null;
    await message?.delete().catch(() => {});
    db.prepare('DELETE FROM setup_messages WHERE channel_id = ?').run(channelId);
  }
}

module.exports = {
  upsertSetupPanels
};

