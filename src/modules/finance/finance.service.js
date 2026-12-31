const { createExpiringStore } = require('../../runtime/expiringStore');
const { transaction } = require('../../database/connection');
const audit = require('../audit/audit.repository');
const repo = require('./finance.repository');
const { formatSilver } = require('../../utils/silver');
const accountLinks = require('../accounts/accountLinks.service');

const withdrawDrafts = createExpiringStore();
const paymentRequestDrafts = createExpiringStore();
const singleOperationTypes = new Set(['manual_remove', 'campaign_donation', 'withdraw_paid', 'payment_request_approved']);
const negativeOverrideTypes = new Set(['manual_remove', 'payment_reversal', 'csv_import']);

const applyBalanceTransaction = transaction(({
  type, userId, amount, reason, referenceType, referenceId, createdBy, operationId, allowNegative = false
}) => {
  const operation = String(operationId ?? referenceId ?? '').trim();
  if (!operation || !referenceType) throw new Error('Informe a referencia da operacao financeira.');
  if (!Number.isSafeInteger(amount)) throw new Error('Valor financeiro fora do intervalo inteiro seguro.');
  const originalUserId = userId;
  // Use the original participant identity. Linked accounts may share one balance and still be separate items in a batch.
  const idempotencyKey = JSON.stringify([type, referenceType, operation, singleOperationTypes.has(type) ? null : originalUserId]);
  if (repo.hasTransaction(idempotencyKey)) {
    const error = new Error('Esta operacao financeira ja foi aplicada.');
    error.code = 'FINANCE_ALREADY_APPLIED';
    throw error;
  }
  userId = accountLinks.resolvePrimaryUserId(userId);
  repo.ensureBalance(userId);
  const beforeBalance = repo.getBalance(userId);
  const afterBalance = beforeBalance + amount;
  if (!Number.isSafeInteger(afterBalance) || !Number.isSafeInteger(beforeBalance)) {
    throw new Error('Saldo fora do intervalo inteiro seguro.');
  }
  const negativeOverride = amount < 0 && afterBalance < 0;
  if (negativeOverride && !(allowNegative && negativeOverrideTypes.has(type))) {
    const error = new Error('Essa retirada deixa saldo negativo. Digite CONFIRMAR no campo de confirmacao.');
    error.code = 'FINANCE_NEGATIVE_CONFIRMATION_REQUIRED';
    throw error;
  }
  repo.setBalance({ userId, amount: afterBalance });
  repo.insertTransaction({
    type,
    userId,
    amount,
    beforeBalance,
    afterBalance,
    reason,
    referenceType,
    referenceId,
    createdBy,
    idempotencyKey
  });
  audit.createAuditLog({
    type: `balance_${type}`,
    actorId: createdBy,
    targetId: userId,
    beforeValue: beforeBalance,
    afterValue: afterBalance,
    reason,
    metadata: { amount, referenceType, referenceId, originalUserId, ...(negativeOverride ? { negativeOverride } : {}) }
  });
  return { type, userId, originalUserId, amount, reason, referenceType, referenceId, createdBy, beforeBalance, afterBalance };
});

function applyManualDebit({ userId, amount, reason, actorId, referenceType, referenceId, allowNegative }) {
  if (!/^\d{17,20}$/.test(userId)) throw new Error('Informe um ID de membro do Discord válido.');
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('Informe um valor de débito maior que zero.');
  const description = String(reason ?? '').trim();
  if (!description || description.length > 500) throw new Error('Informe um motivo de até 500 caracteres.');
  return applyBalanceTransaction({
    type: 'manual_remove', userId, amount: -amount, reason: description,
    referenceType, referenceId, createdBy: actorId, allowNegative
  });
}

const applyManyTransactions = transaction((items) => {
  return items.map((item) => applyBalanceTransaction(item));
});

async function notifyBalanceTransactions({ client, transactions }) {
  if (!client) return;
  for (const item of transactions) {
    if (!item.amount) continue;
    await notifyBalanceChange({
      client,
      userId: item.userId,
      amount: item.amount,
      reason: item.reason,
      beforeBalance: item.beforeBalance,
      balance: item.afterBalance ?? repo.getBalance(item.userId)
    });
  }
}

async function notifyPositiveTransactions({ client, transactions }) {
  return notifyBalanceTransactions({ client, transactions });
}

async function notifyBalanceChange({ client, userId, amount, reason, beforeBalance, balance }) {
  try {
    const user = await client.users.fetch(userId);
    const direction = amount > 0 ? 'Entrou' : 'Saiu';
    const beforeText = beforeBalance == null ? '' : ` Saldo anterior: ${formatSilver(beforeBalance)}.`;
    await user.send(`${direction} ${formatSilver(Math.abs(amount))} de prata no seu saldo.${reason ? ` Motivo: ${reason}.` : ''}${beforeText} Saldo atual: ${formatSilver(balance)}.`);
  } catch (error) {
    audit.createAuditLog({
      type: 'balance_dm_failed',
      targetId: userId,
      afterValue: amount,
      reason: error.message
    });
  }
}

function createWithdrawDraft({ userId, amount, note, rawAmount }) {
  const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  withdrawDrafts.set(id, { id, userId, amount, note, rawAmount, createdAt: Date.now() });
  return withdrawDrafts.get(id);
}

function takeWithdrawDraft(id) {
  const draft = withdrawDrafts.get(id);
  withdrawDrafts.delete(id);
  return draft;
}

function createPaymentRequestDraft({ userId, amount, service, description, evidence }) {
  const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  paymentRequestDrafts.set(id, {
    id,
    userId,
    amount,
    service,
    description,
    evidence,
    createdAt: Date.now()
  });
  return paymentRequestDrafts.get(id);
}

function takePaymentRequestDraft(id) {
  const draft = paymentRequestDrafts.get(id);
  paymentRequestDrafts.delete(id);
  return draft;
}

const requestWithdraw = transaction(({ userId, amount, note }) => {
  userId = accountLinks.resolvePrimaryUserId(userId);
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new Error('O valor do saque precisa ser um inteiro maior que zero.');
  }
  const pending = repo.getPendingWithdrawForUser(userId);
  if (pending) {
    throw new Error(`Voce ja possui o saque #${pending.id} pendente.`);
  }
  const balance = repo.getBalance(userId);
  if (amount > balance) {
    throw new Error(`Saldo insuficiente. Disponivel: ${formatSilver(balance)}.`);
  }
  return repo.createWithdrawRequest({ userId, amount, note });
});

function requestPayment({ userId, amount, service, description, evidence }) {
  return repo.createPaymentRequest({ userId, amount, service, description, evidence });
}

function checkWithdrawAmount(request, expectedAmount) {
  // Internal callers may operate on the current snapshot. UI callers must supply the displayed amount.
  if (expectedAmount !== undefined && String(request.amount) !== String(expectedAmount)) {
    const error = new Error('Valor do saque desatualizado. Confira o valor atual e confirme novamente antes de pagar.');
    error.statusCode = 409;
    throw error;
  }
}

const approveWithdraw = transaction(({ requestId, actorId, expectedAmount }) => {
  const request = repo.getWithdrawRequest(requestId);
  if (!request) throw new Error('Solicitacao de saque nao encontrada.');
  if (request.status !== 'requested') throw new Error('Solicitacao de saque nao esta solicitada.');
  checkWithdrawAmount(request, expectedAmount);
  transitionWithdraw(request, 'approved', actorId);
  audit.createAuditLog({
    type: 'withdraw_approved',
    actorId,
    targetId: request.user_id,
    afterValue: request.amount,
    reason: `Saque #${request.id} aprovado`
  });
  return request;
});

const refuseWithdraw = transaction(({ requestId, actorId }) => {
  const request = repo.getWithdrawRequest(requestId);
  if (!request) throw new Error('Solicitacao de saque nao encontrada.');
  if (!['requested', 'approved'].includes(request.status)) {
    throw new Error('Solicitacao de saque nao esta pendente.');
  }
  transitionWithdraw(request, 'refused', actorId);
  audit.createAuditLog({
    type: 'withdraw_refused',
    actorId,
    targetId: request.user_id,
    afterValue: request.amount,
    reason: `Saque #${request.id} recusado`
  });
  return request;
});

const payWithdraw = transaction(({ requestId, actorId, expectedAmount }) => {
  const request = repo.getWithdrawRequest(requestId);
  if (!request) throw new Error('Solicitacao de saque nao encontrada.');
  if (!['requested', 'approved'].includes(request.status)) {
    throw new Error('Solicitacao de saque nao esta pendente.');
  }
  checkWithdrawAmount(request, expectedAmount);
  const currentBalance = repo.getBalance(request.user_id);
  if (request.amount > currentBalance) {
    throw new Error(
      `O saque #${request.id} e de ${formatSilver(request.amount)}, mas o saldo disponivel e ${formatSilver(currentBalance)}. `
      + 'Recuse este pedido e solicite um novo valor.'
    );
  }
  const result = applyBalanceTransaction({
    type: 'withdraw_paid',
    userId: request.user_id,
    amount: -Math.abs(request.amount),
    reason: `Saque #${request.id} pago`,
    referenceType: 'withdraw_request',
    referenceId: String(request.id),
    createdBy: actorId
  });
  transitionWithdraw(request, 'paid', actorId);
  return result;
});

const approvePaymentRequest = transaction(({ requestId, actorId }) => {
  const request = repo.getPaymentRequest(requestId);
  if (!request) throw new Error('Pedido de pagamento nao encontrado.');
  if (request.status !== 'requested') throw new Error('Pedido de pagamento nao esta pendente.');

  const result = applyBalanceTransaction({
    type: 'payment_request_approved',
    userId: request.user_id,
    amount: Math.abs(request.amount),
    reason: `Pedido de pagamento #${request.id}: ${request.service}`,
    referenceType: 'payment_request',
    referenceId: String(request.id),
    createdBy: actorId
  });
  transitionPaymentRequest(request, 'approved', actorId);
  audit.createAuditLog({
    type: 'payment_request_approved',
    actorId,
    targetId: request.user_id,
    afterValue: request.amount,
    reason: `Pedido de pagamento #${request.id} aprovado`,
    metadata: {
      service: request.service,
      description: request.description,
      evidence: request.evidence
    }
  });
  return result;
});

const refusePaymentRequest = transaction(({ requestId, actorId }) => {
  const request = repo.getPaymentRequest(requestId);
  if (!request) throw new Error('Pedido de pagamento nao encontrado.');
  if (request.status !== 'requested') throw new Error('Pedido de pagamento nao esta pendente.');
  transitionPaymentRequest(request, 'refused', actorId);
  audit.createAuditLog({
    type: 'payment_request_refused',
    actorId,
    targetId: request.user_id,
    afterValue: request.amount,
    reason: `Pedido de pagamento #${request.id} recusado`,
    metadata: {
      service: request.service,
      description: request.description,
      evidence: request.evidence
    }
  });
  return request;
});

function transitionWithdraw(request, status, actorId) {
  const result = repo.updateWithdrawStatus({ id: request.id, status, actorId, expectedStatus: request.status });
  if (result.changes !== 1) throw new Error('Solicitacao de saque mudou durante a operacao.');
}

function transitionPaymentRequest(request, status, actorId) {
  const result = repo.updatePaymentRequestStatus({ id: request.id, status, actorId, expectedStatus: request.status });
  if (result.changes !== 1) throw new Error('Pedido de pagamento mudou durante a operacao.');
}

module.exports = {
  applyBalanceTransaction,
  applyManualDebit,
  applyManyTransactions,
  approveWithdraw,
  approvePaymentRequest,
  createPaymentRequestDraft,
  createWithdrawDraft,
  refuseWithdraw,
  refusePaymentRequest,
  notifyBalanceTransactions,
  notifyPositiveTransactions,
  payWithdraw,
  requestPayment,
  requestWithdraw,
  takePaymentRequestDraft,
  takeWithdrawDraft
};
