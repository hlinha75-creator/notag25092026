const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder
} = require('discord.js');
const ids = require('../../config/ids');
const { getDatabase } = require('../../database/connection');
const audit = require('../audit/audit.repository');
const financeRepo = require('./finance.repository');
const { formatSilver } = require('../../utils/silver');
const { safeSend } = require('../../utils/discord');

const panelKey = 'balance-issue-report:v1';
const issueLabels = {
  lost: 'Perdeu saldo',
  gained: 'Ganhou saldo'
};

function questionPayload() {
  return {
    embeds: [
      new EmbedBuilder()
        .setTitle('Seu saldo parece estar errado?')
        .setDescription([
          'Estamos conferindo os saldos dos membros.',
          'Se você percebeu que **perdeu saldo** ou **ganhou saldo indevidamente**, sinalize abaixo e explique o que aconteceu.',
          '',
          'A staff receberá o relato com seu saldo atual para investigar o histórico.'
        ].join('\n'))
        .setColor(0xf59e0b)
    ],
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId('balance_issue:lost')
          .setLabel('Perdi saldo')
          .setEmoji('📉')
          .setStyle(ButtonStyle.Danger),
        new ButtonBuilder()
          .setCustomId('balance_issue:gained')
          .setLabel('Ganhei saldo')
          .setEmoji('📈')
          .setStyle(ButtonStyle.Success)
      )
    ],
    allowedMentions: { parse: [] }
  };
}

async function upsertQuestionPanel(client) {
  const db = getDatabase();
  const channel = await client.channels.fetch(ids.channels.announcements).catch(() => null);
  if (!channel?.isTextBased() || !channel.messages) {
    throw new Error('Canal de avisos indisponível para o painel de erros de saldo.');
  }

  const saved = db.prepare('SELECT * FROM persistent_bot_messages WHERE message_key = ?').get(panelKey);
  let message = saved?.message_id
    ? await channel.messages.fetch(saved.message_id).catch(() => null)
    : null;
  message = message
    ? await message.edit(questionPayload())
    : await channel.send(questionPayload());

  db.prepare(`
    INSERT INTO persistent_bot_messages (message_key, channel_id, message_id, updated_at)
    VALUES (?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(message_key) DO UPDATE SET
      channel_id = excluded.channel_id,
      message_id = excluded.message_id,
      updated_at = CURRENT_TIMESTAMP
  `).run(panelKey, channel.id, message.id);

  return { channelId: channel.id, messageId: message.id, updated: Boolean(saved) };
}

async function createReport({ client, userId, issueType, details, expectedBalance = null }) {
  if (!issueLabels[issueType]) throw new Error('Tipo de erro de saldo inválido.');
  const cleanDetails = String(details || '').trim();
  if (cleanDetails.length < 5) throw new Error('Explique o erro com pelo menos 5 caracteres.');
  if (cleanDetails.length > 1000) throw new Error('A explicação deve ter no máximo 1000 caracteres.');

  const reportedBalance = financeRepo.getBalance(userId);
  const result = getDatabase().prepare(`
    INSERT INTO balance_issue_reports
      (user_id, issue_type, reported_balance, expected_balance, details)
    VALUES (?, ?, ?, ?, ?)
  `).run(userId, issueType, reportedBalance, expectedBalance, cleanDetails);
  const report = getDatabase()
    .prepare('SELECT * FROM balance_issue_reports WHERE id = ?')
    .get(result.lastInsertRowid);

  audit.createAuditLog({
    type: 'balance_issue_reported',
    actorId: userId,
    targetId: userId,
    beforeValue: reportedBalance,
    afterValue: expectedBalance,
    reason: issueLabels[issueType],
    metadata: { reportId: report.id, details: cleanDetails }
  });

  await safeSend(client, ids.channels.finance, {
    embeds: [
      new EmbedBuilder()
        .setTitle(`Relato de saldo #${report.id}`)
        .setDescription(cleanDetails)
        .addFields(
          { name: 'Membro', value: `<@${userId}> (${userId})`, inline: false },
          { name: 'Tipo informado', value: issueLabels[issueType], inline: true },
          { name: 'Saldo no momento do relato', value: formatSilver(reportedBalance), inline: true },
          { name: 'Saldo que considera correto', value: expectedBalance == null ? 'Não informado' : formatSilver(expectedBalance), inline: true }
        )
        .setColor(issueType === 'lost' ? 0xef4444 : 0x22c55e)
        .setTimestamp(new Date(report.created_at.replace(' ', 'T') + 'Z'))
    ],
    allowedMentions: { parse: [] }
  });

  return report;
}

module.exports = {
  createReport,
  issueLabels,
  panelKey,
  questionPayload,
  upsertQuestionPanel
};
