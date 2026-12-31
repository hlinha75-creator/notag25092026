const ids = require('../config/ids');
const finance = require('../modules/finance/finance.service');
const financeRepo = require('../modules/finance/finance.repository');
const { formatSilver } = require('../utils/silver');
const { withdrawNoticeResult } = require('./portal-finance.service');

function actionError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

async function notifyMember(client, userId, message) {
  const user = await client.users.fetch(userId).catch(() => null);
  await user?.send(message).catch(() => {});
}

async function manageStaffWithdraw(client, { actorId, requestId, action, expectedAmount = null }) {
  const id = Number(requestId);
  if (!Number.isSafeInteger(id) || id <= 0) throw actionError('Pedido de saque inválido.');
  const before = financeRepo.getWithdrawRequest(id);
  if (!before) throw actionError('Pedido de saque não encontrado.', 404);

  if (action === 'approve') {
    finance.approveWithdraw({ requestId: id, actorId, expectedAmount });
    await notifyMember(client, before.user_id, `Seu saque #${id} de ${formatSilver(before.amount)} foi aprovado pela staff e aguarda pagamento.`);
  } else if (action === 'refuse') {
    finance.refuseWithdraw({ requestId: id, actorId });
    await notifyMember(client, before.user_id, `Seu saque #${id} de ${formatSilver(before.amount)} foi recusado pela staff. Nenhum saldo foi alterado.`);
  } else if (action === 'pay') {
    const transaction = finance.payWithdraw({ requestId: id, actorId, expectedAmount });
    await finance.notifyBalanceTransactions({ client, transactions: [transaction] });
  } else {
    throw actionError('Ação financeira inválida.');
  }

  const request = financeRepo.getWithdrawRequest(id);
  const messages = {
    approve: `Saque #${id} aprovado. O saldo será descontado somente no pagamento.`,
    refuse: `Saque #${id} recusado. Nenhum saldo foi alterado.`,
    pay: `Saque #${id} pago e descontado do saldo.`
  };
  return withdrawNoticeResult(client, request, actorId, messages[action]);
}

async function debitStaffBalance(client, { actorId, userId, amount, reason, confirmation, requestId }) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId ?? '')) {
    throw actionError('Identificador de ajuste inválido.');
  }
  const value = /^\d+$/.test(amount ?? '') ? Number(amount) : NaN;
  if (!/^\d{17,20}$/.test(userId ?? '')) throw actionError('Informe um ID de membro do Discord válido.');
  const guild = client.guilds.cache?.get(ids.guildId) || await client.guilds.fetch(ids.guildId);
  const member = guild.members.cache?.get(userId) || await guild.members.fetch(userId).catch((error) => {
    if (error.code === 10007) return null;
    throw error;
  });
  if (!member) throw actionError('Membro não encontrado no Discord da NOTAG.', 404);
  const result = finance.applyManualDebit({
    actorId, userId, amount: value, reason, allowNegative: confirmation === 'CONFIRMAR',
    referenceType: 'staff_dashboard', referenceId: `${actorId}:${requestId.toLowerCase()}`
  });
  return { ...result, message: `Débito registrado. Saldo: ${formatSilver(result.beforeBalance)} → ${formatSilver(result.afterBalance)}.` };
}

module.exports = { debitStaffBalance, manageStaffWithdraw };
