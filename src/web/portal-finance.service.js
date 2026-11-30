const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const ids = require('../config/ids');
const audit = require('../modules/audit/audit.repository');
const financeRepo = require('../modules/finance/finance.repository');
const { safeSend } = require('../utils/discord');
const { formatSilver } = require('../utils/silver');
const {
  cancelPortalWithdrawRequest, createPortalWithdraw, editPortalWithdrawRequest
} = require('../modules/finance/portalWithdraw.service');

function staffRequestContent(request) {
  const note = request.note ? ` | Obs: ${request.note}` : '';
  const status = {
    requested: 'Aguardando pagamento',
    approved: `Aprovado${request.reviewed_by ? ` por <@${request.reviewed_by}>` : ''} | Aguardando pagamento`,
    refused: `Recusado${request.reviewed_by ? ` por <@${request.reviewed_by}>` : ''}`,
    paid: `Pago${request.paid_by ? ` por <@${request.paid_by}>` : ''}`,
    cancelled: `Cancelado pelo solicitante${request.cancelled_by ? ` <@${request.cancelled_by}>` : ''}`
  }[request.status] || request.status;
  return `Saque #${request.id} | <@${request.user_id}> | ${formatSilver(request.amount)} | ${status}${note}`;
}

function staffRequestComponents(request) {
  if (!['requested', 'approved'].includes(request.status)) return [];
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`finance:pay_withdraw:${request.id}`).setLabel('Pagar saque').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`finance:refuse_withdraw:${request.id}`).setLabel('Recusar saque').setStyle(ButtonStyle.Danger)
    )
  ];
}

async function syncWithdrawStaffNotice(client, request) {
  const payload = {
    content: staffRequestContent(request),
    components: staffRequestComponents(request),
    allowedMentions: { parse: [], users: [], roles: [] }
  };
  if (request.staff_channel_id && request.staff_message_id) {
    const channel = await client.channels.fetch(request.staff_channel_id).catch(() => null);
    const message = await channel?.messages?.fetch(request.staff_message_id).catch(() => null);
    if (message) {
      await message.edit(payload);
      return message;
    }
  }
  const message = await safeSend(client, ids.channels.finance, payload);
  if (message) {
    financeRepo.setWithdrawStaffMessage({
      id: request.id,
      channelId: message.channelId || message.channel?.id || ids.channels.finance,
      messageId: message.id
    });
  }
  return message;
}

async function requestPortalWithdraw(client, input) {
  const request = createPortalWithdraw(input);
  const staffMessage = await syncWithdrawStaffNotice(client, request);
  if (!staffMessage) {
    audit.createAuditLog({
      type: 'withdraw_staff_notice_failed',
      actorId: input.discordId,
      targetId: request.user_id,
      afterValue: request.id,
      reason: 'Pedido salvo, mas o aviso não pôde ser enviado ao canal financeiro.',
      metadata: { source: 'portal' }
    });
  }
  return {
    request,
    staffNotified: Boolean(staffMessage),
    message: `Saque #${request.id} de ${formatSilver(request.amount)} enviado para a staff.`
  };
}

async function editPortalWithdraw(client, input) {
  const request = editPortalWithdrawRequest(input);
  await syncWithdrawStaffNotice(client, request);
  return { request, message: `Saque #${request.id} atualizado para ${formatSilver(request.amount)}.` };
}

async function cancelPortalWithdraw(client, input) {
  const request = cancelPortalWithdrawRequest(input);
  await syncWithdrawStaffNotice(client, request);
  return { request, message: `Saque #${request.id} cancelado. Nenhum saldo foi alterado.` };
}

module.exports = {
  cancelPortalWithdraw,
  editPortalWithdraw,
  requestPortalWithdraw,
  staffRequestComponents,
  staffRequestContent,
  syncWithdrawStaffNotice
};
