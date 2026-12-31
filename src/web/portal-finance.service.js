const { staffRequestComponents, exactAmount } = require('../modules/finance/withdrawNotice');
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
  return `Saque #${request.id} | <@${request.user_id}> | ${exactAmount(request.amount)} | ${status}${note}`;
}

async function syncWithdrawStaffNotice(client, request) {
  const payload = {
    content: staffRequestContent(request),
    components: staffRequestComponents(request),
    allowedMentions: { parse: [], users: [], roles: [] }
  };
  if (request.staff_channel_id && request.staff_message_id) {
    const channel = await client.channels.fetch(request.staff_channel_id);
    const message = await channel.messages.fetch(request.staff_message_id).catch(error => {
      if (error.code === 10008) return null;
      throw error;
    });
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

async function withdrawNoticeResult(client, request, actorId, message) {
  let sent;
  try {
    sent = await syncWithdrawStaffNotice(client, request);
  } catch (error) {
    console.warn('[saque] Falha ao atualizar aviso no Discord', { requestId: request.id, code: error.code || error.name });
  }
  if (!sent) {
    try {
      audit.createAuditLog({
        type: 'withdraw_staff_notice_failed',
        actorId,
        targetId: request.user_id,
        afterValue: request.id,
        reason: 'Operação salva, mas o aviso financeiro falhou.',
        metadata: { status: request.status }
      });
    } catch (error) {
      console.error('[saque] Falha ao registrar aviso pendente', { requestId: request.id, code: error.code || error.name });
    }
    message += ' Falha no aviso do Discord. Consulte o painel e não repita a operação.';
  }
  return { request, staffNotified: Boolean(sent), message };
}

async function requestPortalWithdraw(client, input) {
  const request = createPortalWithdraw(input);
  return withdrawNoticeResult(client, request, input.discordId, `Saque #${request.id} de ${formatSilver(request.amount)} registrado para a staff.`);
}

async function editPortalWithdraw(client, input) {
  const request = editPortalWithdrawRequest(input);
  return withdrawNoticeResult(client, request, input.discordId, `Saque #${request.id} atualizado para ${formatSilver(request.amount)}.`);
}

async function cancelPortalWithdraw(client, input) {
  const request = cancelPortalWithdrawRequest(input);
  return withdrawNoticeResult(client, request, input.discordId, `Saque #${request.id} cancelado. Nenhum saldo foi alterado.`);
}

module.exports = {
  cancelPortalWithdraw,
  editPortalWithdraw,
  requestPortalWithdraw,
  staffRequestComponents,
  staffRequestContent,
  syncWithdrawStaffNotice,
  withdrawNoticeResult
};
