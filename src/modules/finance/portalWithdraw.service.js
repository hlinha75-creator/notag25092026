const { transaction } = require('../../database/connection');
const audit = require('../audit/audit.repository');
const accountLinks = require('../accounts/accountLinks.service');
const finance = require('./finance.service');
const financeRepo = require('./finance.repository');
const { formatSilver, parseSilver } = require('../../utils/silver');

function actionError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function parsePortalAmount(rawAmount) {
  let amount;
  try {
    amount = parseSilver(rawAmount);
  } catch {
    throw actionError('Informe um valor válido. Exemplos: 850k, 1.5m ou 1500000.');
  }
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw actionError('O valor do saque precisa ser maior que zero.');
  }
  return amount;
}

function cleanPortalNote(note) {
  const cleanNote = String(note || '').replace(/\s+/g, ' ').trim();
  if (cleanNote.length > 180) throw actionError('A observação pode ter no máximo 180 caracteres.');
  return cleanNote;
}

function ownedWithdraw(discordId, requestId) {
  const userId = accountLinks.resolvePrimaryUserId(discordId);
  const request = financeRepo.getWithdrawRequest(Number(requestId));
  if (!request || request.user_id !== userId) throw actionError('Pedido de saque não encontrado.', 404);
  return { request, userId };
}

const createPortalWithdraw = transaction(({ discordId, rawAmount, note }) => {
  const userId = accountLinks.resolvePrimaryUserId(discordId);
  const amount = parsePortalAmount(rawAmount);
  const cleanNote = cleanPortalNote(note);

  const existing = financeRepo.getPendingWithdrawForUser(userId);
  if (existing) {
    throw actionError(`Você já possui o saque #${existing.id} pendente. Aguarde a conclusão antes de pedir outro.`, 409);
  }

  const balance = financeRepo.getBalance(userId);
  if (amount > balance) {
    throw actionError(`Seu saldo disponível é ${formatSilver(balance)}. Escolha um valor igual ou menor.`, 409);
  }

  const result = finance.requestWithdraw({ userId, amount, note: cleanNote });
  const request = financeRepo.getWithdrawRequest(result.lastInsertRowid);
  audit.createAuditLog({
    type: 'withdraw_requested',
    actorId: discordId,
    targetId: userId,
    afterValue: amount,
    reason: cleanNote || 'Solicitado pelo portal',
    metadata: { source: 'portal', originalDiscordId: discordId }
  });
  return request;
});

const editPortalWithdrawRequest = transaction(({ discordId, requestId, rawAmount, note }) => {
  const { request, userId } = ownedWithdraw(discordId, requestId);
  if (request.status !== 'requested') {
    throw actionError('Este saque já foi analisado pela staff e não pode mais ser alterado.', 409);
  }
  const amount = parsePortalAmount(rawAmount);
  const cleanNote = cleanPortalNote(note);
  const balance = financeRepo.getBalance(userId);
  if (amount > balance) {
    throw actionError(`Seu saldo disponível é ${formatSilver(balance)}. Escolha um valor igual ou menor.`, 409);
  }
  const updated = financeRepo.updateWithdrawRequest({ id: request.id, amount, note: cleanNote });
  if (!updated.changes) throw actionError('Este saque não está mais disponível para alteração.', 409);
  audit.createAuditLog({
    type: 'withdraw_edited_by_requester',
    actorId: discordId,
    targetId: userId,
    beforeValue: request.amount,
    afterValue: amount,
    reason: cleanNote || 'Alterado pelo solicitante no portal',
    metadata: { source: 'portal', requestId: request.id, previousNote: request.note || null }
  });
  return financeRepo.getWithdrawRequest(request.id);
});

const cancelPortalWithdrawRequest = transaction(({ discordId, requestId }) => {
  const { request, userId } = ownedWithdraw(discordId, requestId);
  if (request.status !== 'requested') {
    throw actionError('Este saque já foi analisado pela staff e não pode mais ser cancelado.', 409);
  }
  const updated = financeRepo.updateWithdrawStatus({
    id: request.id, status: 'cancelled', expectedStatus: 'requested', actorId: discordId
  });
  if (!updated.changes) throw actionError('Este saque não está mais disponível para cancelamento.', 409);
  audit.createAuditLog({
    type: 'withdraw_cancelled_by_requester',
    actorId: discordId,
    targetId: userId,
    beforeValue: request.amount,
    afterValue: 0,
    reason: `Saque #${request.id} cancelado pelo solicitante`,
    metadata: { source: 'portal', requestId: request.id }
  });
  return financeRepo.getWithdrawRequest(request.id);
});

module.exports = { cancelPortalWithdrawRequest, createPortalWithdraw, editPortalWithdrawRequest };
