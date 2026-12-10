const { toCsv } = require('../../utils/csv');
const { renderHtmlReport } = require('../../utils/htmlReport');

const queries = [
  ['saldos', 'Saldos dos membros', `
    WITH accounts AS (SELECT discord_id FROM users UNION SELECT discord_id FROM balances)
    SELECT a.discord_id, COALESCE(l.primary_discord_id, a.discord_id) AS primary_discord_id,
      u.discord_name, u.albion_name, u.registration_status,
      COALESCE(b.balance, 0) AS balance, b.updated_at AS last_updated
    FROM accounts a
    LEFT JOIN users u ON u.discord_id = a.discord_id
    LEFT JOIN balances b ON b.discord_id = a.discord_id
    LEFT JOIN linked_discord_accounts l ON l.linked_discord_id = a.discord_id
    ORDER BY a.discord_id
  `],
  ['lancamentos', 'Histórico de lançamentos', `
    SELECT t.id, t.user_id, u.albion_name, t.type, t.amount, t.before_balance, t.after_balance,
      t.reason, t.reference_type, t.reference_id, t.created_by, t.created_at, t.idempotency_key
    FROM balance_transactions t
    LEFT JOIN users u ON u.discord_id = t.user_id
    ORDER BY t.id
  `],
  ['eventos', 'Eventos e valores', `
    SELECT e.id, e.event_code, e.title, e.creator_id, e.takeover_by, e.content_type,
      e.location, e.status, e.scheduled_time, e.started_at, e.ended_at, e.created_at,
      r.status AS review_status, r.loot_total, r.repair, r.silver_bags, r.tax_percent,
      r.loot_total + r.silver_bags - r.repair - r.net_loot AS tax_amount,
      r.net_loot, r.approved_by, r.approved_at
    FROM events e
    LEFT JOIN event_reviews r ON r.event_id = e.id
    ORDER BY e.id
  `],
  ['participantes', 'Participantes e rateios dos eventos', `
    SELECT p.id, p.event_id, e.event_code, e.title, p.discord_id,
      COALESCE(l.primary_discord_id, p.discord_id) AS primary_discord_id,
      u.discord_name, u.albion_name, p.role, p.is_spectator, p.joined_at,
      p.calculated_seconds, p.manual_seconds, p.payout_amount
    FROM event_participants p
    JOIN events e ON e.id = p.event_id
    LEFT JOIN users u ON u.discord_id = p.discord_id
    LEFT JOIN linked_discord_accounts l ON l.linked_discord_id = p.discord_id
    ORDER BY p.event_id, p.id
  `]
];

function readBackupReports(db) {
  return db.transaction(() => queries.map(([name, title, sql]) => {
    const statement = db.prepare(sql);
    const columns = statement.columns().map(({ name: key }) => ({ key, label: key }));
    return { name, title, columns, rows: statement.all() };
  }))();
}

function* renderBackupReports(reports) {
  for (const { name, title, columns, rows } of reports) {
    // Quote spreadsheet formulas as text. Numeric amounts stay numeric.
    const csvRows = rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [
      key, typeof value === 'string' && /^[\t\r\n]|^\s*[=+@-]/u.test(value) ? `'${value}` : value
    ])));
    const csv = toCsv(csvRows, columns.map(({ key }) => key));
    yield { name: `${name}.csv`, attachment: Buffer.from(csv) };
    const html = renderHtmlReport({
      title, subtitle: 'Exportação privada da NOTAG', summary: [['Registros', rows.length]],
      rows, columns, csv, csvName: `${name}.csv`
    });
    yield { name: `${name}.html`, attachment: Buffer.from(html) };
  }
}

module.exports = { readBackupReports, renderBackupReports };
