const { getDatabase } = require('../src/database/connection');
const finance = require('../src/modules/finance/finance.service');

const REPAIR_VERSION = 'withdraw-overdraft-repair-v1';
const apply = process.argv.includes('--apply');
const db = getDatabase();

const candidates = db.prepare(`
  WITH overdrafts AS (
    SELECT
      user_id,
      SUM(ABS(amount) - MIN(ABS(amount), MAX(before_balance, 0))) AS correction,
      COUNT(*) AS incidents,
      GROUP_CONCAT(reference_id) AS request_ids
    FROM balance_transactions
    WHERE type = 'withdraw_paid'
      AND ABS(amount) > MAX(before_balance, 0)
    GROUP BY user_id
  )
  SELECT
    overdrafts.user_id,
    COALESCE(users.albion_name, users.discord_name, overdrafts.user_id) AS member_name,
    overdrafts.correction,
    overdrafts.incidents,
    overdrafts.request_ids,
    COALESCE(balances.balance, 0) AS current_balance
  FROM overdrafts
  LEFT JOIN users ON users.discord_id = overdrafts.user_id
  LEFT JOIN balances ON balances.discord_id = overdrafts.user_id
  WHERE NOT EXISTS (
    SELECT 1
    FROM balance_transactions repair
    WHERE repair.reference_type = 'balance_reconciliation'
      AND repair.reference_id = ? || ':' || overdrafts.user_id
  )
  ORDER BY overdrafts.correction DESC
`).all(REPAIR_VERSION);

const summary = candidates.map((row) => ({
  member: row.member_name,
  userId: row.user_id,
  incidents: row.incidents,
  requests: row.request_ids,
  correction: row.correction,
  before: row.current_balance,
  after: row.current_balance + row.correction
}));

console.table(summary);
console.log(JSON.stringify({
  mode: apply ? 'apply' : 'dry-run',
  affectedMembers: summary.length,
  affectedWithdrawals: summary.reduce((total, row) => total + row.incidents, 0),
  correctionTotal: summary.reduce((total, row) => total + row.correction, 0)
}));

if (!apply || !candidates.length) {
  if (!apply) console.log('Nenhuma alteracao aplicada. Use --apply para confirmar.');
  process.exit(0);
}

const actorId = process.env.REPAIR_ACTOR_ID || 'system';
finance.applyManyTransactions(candidates.map((row) => ({
  type: 'withdraw_overdraft_repair',
  userId: row.user_id,
  amount: row.correction,
  reason: `Correcao de ${row.incidents} saque(s) acima do saldo disponivel: #${String(row.request_ids).split(',').join(', #')}`,
  referenceType: 'balance_reconciliation',
  referenceId: `${REPAIR_VERSION}:${row.user_id}`,
  createdBy: actorId
})));

console.log(`Correcao aplicada a ${candidates.length} membro(s).`);
