const path = require('node:path');
const Database = require('better-sqlite3');

function summarizeFinance(db) {
  const debitsAboveBalance = db.prepare(`
    SELECT type, COUNT(*) AS count
    FROM balance_transactions WHERE amount < 0 AND -amount > MAX(before_balance, 0)
    GROUP BY type ORDER BY type
  `).all();
  const negatives = db.prepare(`
    WITH balances_negative AS (
      SELECT discord_id FROM balances WHERE balance < 0
    ), crossing AS (
      SELECT t.user_id, t.type, ROW_NUMBER() OVER (PARTITION BY t.user_id ORDER BY t.id DESC) AS seq
      FROM balance_transactions t
      JOIN balances_negative n ON n.discord_id = t.user_id
      WHERE t.before_balance >= 0 AND t.after_balance < 0
    )
    SELECT COALESCE(c.type, 'inconclusivo') AS source, COUNT(*) AS count
    FROM balances_negative n LEFT JOIN crossing c ON c.user_id = n.discord_id AND c.seq = 1
    GROUP BY c.type ORDER BY source
  `).all();
  const balanceDifferences = db.prepare(`
    WITH latest AS (
      SELECT user_id, MAX(id) AS id FROM balance_transactions GROUP BY user_id
    )
    SELECT COUNT(*) FROM latest
    JOIN balance_transactions t ON t.id = latest.id
    LEFT JOIN balances b ON b.discord_id = latest.user_id
    WHERE b.discord_id IS NULL OR b.balance <> t.after_balance
  `).pluck().get();
  const arithmeticDifferences = db.prepare(`
    SELECT COUNT(*) FROM balance_transactions WHERE before_balance + amount <> after_balance
  `).pluck().get();
  return { debitsAboveBalance, negatives, balanceDifferences, arithmeticDifferences };
}

if (require.main === module) {
  const [file] = process.argv.slice(2);
  if (!file) throw new Error('Uso: node scripts/checkFinanceReconciliation.js <copia.sqlite>');
  const db = new Database(path.resolve(file), { readonly: true, fileMustExist: true });
  try {
    db.pragma('query_only = ON');
    const summary = summarizeFinance(db);
    console.log(JSON.stringify(summary, null, 2));
    if (summary.balanceDifferences || summary.arithmeticDifferences) process.exitCode = 2;
  } finally {
    db.close();
  }
}

module.exports = { summarizeFinance };
