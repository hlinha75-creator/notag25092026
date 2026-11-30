const assert = require('node:assert/strict');
const test = require('node:test');
const Database = require('better-sqlite3');
const { summarizeFinance } = require('../scripts/checkFinanceReconciliation');

test('reconciliação distingue negativo histórico de divergência materializada', t => {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE balances (discord_id TEXT PRIMARY KEY, balance INTEGER);
    CREATE TABLE balance_transactions (
      id INTEGER PRIMARY KEY, user_id TEXT, type TEXT,
      amount INTEGER, before_balance INTEGER, after_balance INTEGER
    );
    INSERT INTO balances VALUES ('fixture', -10);
    INSERT INTO balance_transactions VALUES (1, 'fixture', 'csv_import', -30, 20, -10);
  `);
  assert.deepEqual(summarizeFinance(db), {
    debitsAboveBalance: [{ type: 'csv_import', count: 1 }],
    negatives: [{ source: 'csv_import', count: 1 }],
    balanceDifferences: 0,
    arithmeticDifferences: 0
  });
  db.exec("UPDATE balances SET balance = -20 WHERE discord_id = 'fixture'");
  assert.equal(summarizeFinance(db).balanceDifferences, 1);
  db.exec('UPDATE balance_transactions SET after_balance = -20 WHERE id = 1');
  assert.equal(summarizeFinance(db).arithmeticDifferences, 1);
});
