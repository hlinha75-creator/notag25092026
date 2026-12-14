const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { createZip } = require('../utils/zip');
const { verifySnapshot } = require('../database/backup');

const CORE_EXPORTS = [
  ['membros', 'users'],
  ['contas_vinculadas', 'linked_discord_accounts'],
  ['saldos_atuais', 'balances'],
  ['transacoes_financeiras', 'balance_transactions'],
  ['saques', 'withdraw_requests'],
  ['pedidos_pagamento', 'payment_requests'],
  ['auditoria', 'audit_logs'],
  ['eventos', 'events'],
  ['participacoes_eventos', 'event_participants'],
  ['voz_eventos', 'event_voice_sessions'],
  ['voz_geral', 'voice_sessions'],
  ['cadastros', 'registrations'],
  ['verificacoes_guilda', 'guild_verifications'],
  ['historico_membros', 'member_snapshot_rows'],
  ['pontos_carreira', 'career_point_transactions'],
  ['contribuicoes_campanhas', 'campaign_contributions'],
  ['pagamentos_campanhas', 'campaign_event_payouts']
];

async function createTotalBackup({ db, actorId, now = new Date() }) {
  if (!db?.backup) throw new Error('Banco SQLite indisponível para o backup total.');
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'notag-bktotal-'));
  const snapshotPath = path.join(tempDir, 'notag-snapshot.sqlite');
  let snapshot;

  try {
    await db.backup(snapshotPath);
    verifySnapshot(snapshotPath);
    snapshot = new Database(snapshotPath, { readonly: true, fileMustExist: true });
    snapshot.pragma('query_only = ON');
    const result = buildPackage(snapshot, fs.readFileSync(snapshotPath), { actorId, now });
    return result;
  } finally {
    if (snapshot) snapshot.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

function buildPackage(db, sqliteBuffer, { actorId, now }) {
  const generatedAt = now.toISOString();
  const stamp = generatedAt.replace(/[:.]/g, '-');
  const entries = [];
  const tables = listTables(db);
  const tableSummary = [];

  for (const table of tables) {
    const rows = tableRows(db, table);
    const columns = tableColumns(db, table);
    entries.push(fileEntry(`csv/tabelas/${table}.csv`, toCsv(rows, columns)));
    tableSummary.push({ table, rows: rows.length, columns });
  }

  for (const [exportName, table] of CORE_EXPORTS) {
    if (!tables.includes(table)) continue;
    entries.push(fileEntry(`csv/${exportName}.csv`, toCsv(tableRows(db, table), tableColumns(db, table))));
  }

  const reconciliation = reconcileBalances(db);
  entries.push(fileEntry('csv/reconciliacao_saldos.csv', toCsv(reconciliation.rows, reconciliation.columns)));
  entries.push(fileEntry('csv/inconsistencias.csv', toCsv(reconciliation.inconsistencies, reconciliation.columns)));

  const members = memberSummaries(db, reconciliation.rows);
  for (const member of members) {
    entries.push(fileEntry(`html/membros/${safePart(member.discord_id)}.html`, renderMemberHtml(db, member, generatedAt)));
  }
  entries.push(fileEntry('html/index.html', renderIndexHtml(members, reconciliation, tableSummary, generatedAt)));
  entries.push({ name: 'sqlite/notag-snapshot.sqlite', data: sqliteBuffer });

  const manifest = {
    format: 'notag-total-backup',
    version: 1,
    generatedAt,
    generatedBy: actorId || null,
    consistency: 'Todos os relatórios foram gerados a partir da mesma cópia SQLite.',
    amounts: 'Valores financeiros são inteiros em prata.',
    tables: tableSummary,
    members: members.length,
    reconciliation: {
      checked: reconciliation.rows.length,
      inconsistent: reconciliation.inconsistencies.length
    },
    sqliteSha256: sha256(sqliteBuffer)
  };
  entries.push(fileEntry('manifesto.json', `${JSON.stringify(manifest, null, 2)}\n`));
  entries.push(fileEntry('LEIA-ME.txt', readmeText(manifest)));

  const hashes = entries
    .map((entry) => `${sha256(bufferOf(entry.data))}  ${entry.name}`)
    .sort()
    .join('\n');
  entries.push(fileEntry('SHA256SUMS.txt', `${hashes}\n`));

  return {
    buffer: createZip(entries, { createdAt: now }),
    fileName: `notag-backup-total-${stamp}.zip`,
    manifest
  };
}

function listTables(db) {
  return db.prepare(`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
    ORDER BY name COLLATE NOCASE
  `).all().map((row) => row.name);
}

function tableExists(db, table) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
}

function quoteIdentifier(value) {
  return `"${String(value).replace(/"/g, '""')}"`;
}

function tableRows(db, table) {
  return db.prepare(`SELECT * FROM ${quoteIdentifier(table)}`).all();
}

function tableColumns(db, table) {
  return db.prepare(`PRAGMA table_info(${quoteIdentifier(table)})`).all().map((column) => column.name);
}

function reconcileBalances(db) {
  const balances = tableExists(db, 'balances') ? tableRows(db, 'balances') : [];
  const transactions = tableExists(db, 'balance_transactions')
    ? db.prepare('SELECT * FROM balance_transactions ORDER BY user_id, id').all()
    : [];
  const byUser = new Map();
  for (const row of transactions) {
    if (!byUser.has(String(row.user_id))) byUser.set(String(row.user_id), []);
    byUser.get(String(row.user_id)).push(row);
  }
  const current = new Map(balances.map((row) => [String(row.discord_id), Number(row.balance || 0)]));
  const ids = new Set([...current.keys(), ...byUser.keys()]);
  const rows = [...ids].sort().map((discordId) => {
    const ledger = byUser.get(discordId) || [];
    const balance = current.get(discordId) ?? 0;
    let chainValid = true;
    for (let index = 0; index < ledger.length; index += 1) {
      const item = ledger[index];
      if (Number(item.after_balance) !== Number(item.before_balance) + Number(item.amount)) chainValid = false;
      if (index > 0 && Number(item.before_balance) !== Number(ledger[index - 1].after_balance)) chainValid = false;
    }
    const opening = ledger.length ? Number(ledger[0].before_balance) : null;
    const movement = ledger.reduce((total, row) => total + Number(row.amount || 0), 0);
    const derived = opening == null ? null : opening + movement;
    const lastAfter = ledger.length ? Number(ledger.at(-1).after_balance) : null;
    const issues = [];
    if (!ledger.length && balance !== 0) issues.push('saldo_sem_ledger');
    if (lastAfter != null && lastAfter !== balance) issues.push('saldo_diferente_ultimo_after');
    if (derived != null && derived !== balance) issues.push('saldo_diferente_calculo');
    if (!chainValid) issues.push('cadeia_quebrada');
    return {
      discord_id: discordId,
      saldo_atual: balance,
      transacoes: ledger.length,
      saldo_abertura: opening ?? '',
      soma_movimentos: movement,
      saldo_calculado: derived ?? '',
      ultimo_after_balance: lastAfter ?? '',
      cadeia_valida: chainValid ? 'sim' : 'nao',
      status: issues.length ? 'inconsistente' : 'ok',
      problemas: issues.join('|')
    };
  });
  const columns = ['discord_id', 'saldo_atual', 'transacoes', 'saldo_abertura', 'soma_movimentos', 'saldo_calculado', 'ultimo_after_balance', 'cadeia_valida', 'status', 'problemas'];
  return { rows, inconsistencies: rows.filter((row) => row.status !== 'ok'), columns };
}

function memberSummaries(db, reconciliationRows) {
  const users = tableExists(db, 'users') ? tableRows(db, 'users') : [];
  const userMap = new Map(users.map((row) => [String(row.discord_id), row]));
  const balanceMap = new Map(reconciliationRows.map((row) => [String(row.discord_id), row]));
  const ids = new Set([...userMap.keys(), ...balanceMap.keys()]);
  for (const [table, column] of [
    ['event_participants', 'discord_id'],
    ['voice_sessions', 'discord_id'],
    ['withdraw_requests', 'user_id'],
    ['payment_requests', 'user_id'],
    ['career_point_transactions', 'discord_id'],
    ['campaign_contributions', 'user_id'],
    ['campaign_event_payouts', 'user_id']
  ]) {
    if (!tableExists(db, table) || !tableColumns(db, table).includes(column)) continue;
    for (const row of db.prepare(`SELECT DISTINCT ${quoteIdentifier(column)} AS member_id FROM ${quoteIdentifier(table)} WHERE ${quoteIdentifier(column)} IS NOT NULL`).all()) {
      ids.add(String(row.member_id));
    }
  }
  return [...ids].sort((a, b) => memberName(userMap.get(a), a).localeCompare(memberName(userMap.get(b), b), 'pt-BR'))
    .map((discordId) => {
      const user = userMap.get(discordId) || {};
      const reconciliation = balanceMap.get(discordId) || {};
      return {
        discord_id: discordId,
        discord_name: user.discord_name || '',
        albion_name: user.albion_name || '',
        saldo_atual: Number(reconciliation.saldo_atual || 0),
        transacoes: Number(reconciliation.transacoes || 0),
        status: reconciliation.status || 'ok'
      };
    });
}

function memberName(user, fallback) {
  return user?.albion_name || user?.discord_name || fallback;
}

function memberData(db, memberId) {
  const sections = [];
  addSection(db, sections, 'Transações financeiras', 'balance_transactions', 'user_id = ?', [memberId], 'id');
  addSection(db, sections, 'Saques', 'withdraw_requests', 'user_id = ?', [memberId], 'id');
  addSection(db, sections, 'Pedidos de pagamento', 'payment_requests', 'user_id = ?', [memberId], 'id');
  addSection(db, sections, 'Auditoria como alvo ou autor', 'audit_logs', 'target_id = ? OR actor_id = ?', [memberId, memberId], 'id');
  if (tableExists(db, 'event_participants') && tableExists(db, 'events')) {
    sections.push({
      title: 'Participações em eventos',
      rows: db.prepare(`
        SELECT ep.*, e.event_code, e.title AS event_title, e.status AS event_status
        FROM event_participants ep LEFT JOIN events e ON e.id = ep.event_id
        WHERE ep.discord_id = ? ORDER BY ep.event_id
      `).all(memberId)
    });
  }
  addSection(db, sections, 'Sessões de voz', 'voice_sessions', 'discord_id = ?', [memberId], 'id');
  addSection(db, sections, 'Pontos de carreira', 'career_point_transactions', 'discord_id = ?', [memberId], 'id');
  addSection(db, sections, 'Contribuições em campanhas', 'campaign_contributions', 'user_id = ?', [memberId], 'id');
  addSection(db, sections, 'Pagamentos de campanhas', 'campaign_event_payouts', 'user_id = ?', [memberId], 'id');
  return sections;
}

function addSection(db, sections, title, table, where, params, orderColumn) {
  if (!tableExists(db, table)) return;
  const columns = new Set(tableColumns(db, table));
  const required = [...where.matchAll(/\b([a-z_]+)\s*=/gi)].map((match) => match[1]);
  if (required.some((column) => !columns.has(column))) return;
  const order = columns.has(orderColumn) ? ` ORDER BY ${quoteIdentifier(orderColumn)}` : '';
  sections.push({ title, rows: db.prepare(`SELECT * FROM ${quoteIdentifier(table)} WHERE ${where}${order}`).all(...params) });
}

function renderIndexHtml(members, reconciliation, tables, generatedAt) {
  const rows = members.map((member) => `
    <tr><td><a href="membros/${escapeHtml(safePart(member.discord_id))}.html">${escapeHtml(member.albion_name || member.discord_name || member.discord_id)}</a></td>
    <td>${escapeHtml(member.discord_name)}</td><td><code>${escapeHtml(member.discord_id)}</code></td>
    <td class="number">${formatInteger(member.saldo_atual)}</td><td class="number">${member.transacoes}</td><td>${escapeHtml(member.status)}</td></tr>`).join('');
  return htmlDocument('Backup total NOTAG', `
    <h1>Backup total NOTAG</h1>
    <p>Snapshot consistente gerado em ${escapeHtml(generatedAt)}. Valores financeiros são inteiros em prata.</p>
    <div class="metrics"><strong>${members.length}</strong> membros · <strong>${tables.length}</strong> tabelas · <strong>${reconciliation.inconsistencies.length}</strong> inconsistências</div>
    <p>Os CSVs completos estão na pasta <code>csv/</code>; a cópia restaurável está em <code>sqlite/</code>.</p>
    <table><thead><tr><th>Membro</th><th>Discord</th><th>Discord ID</th><th>Saldo</th><th>Transações</th><th>Reconciliação</th></tr></thead><tbody>${rows}</tbody></table>`);
}

function renderMemberHtml(db, member, generatedAt) {
  const sections = memberData(db, member.discord_id).map((section) => `
    <section><h2>${escapeHtml(section.title)} (${section.rows.length})</h2>${renderRows(section.rows)}</section>`).join('');
  return htmlDocument(member.albion_name || member.discord_name || member.discord_id, `
    <p><a href="../index.html">← Voltar ao índice</a></p>
    <h1>${escapeHtml(member.albion_name || member.discord_name || member.discord_id)}</h1>
    <dl><dt>Discord</dt><dd>${escapeHtml(member.discord_name || '-')}</dd><dt>Discord ID</dt><dd><code>${escapeHtml(member.discord_id)}</code></dd><dt>Saldo atual</dt><dd>${formatInteger(member.saldo_atual)} prata</dd><dt>Gerado em</dt><dd>${escapeHtml(generatedAt)}</dd></dl>
    ${sections}`);
}

function renderRows(rows) {
  if (!rows.length) return '<p>Nenhum registro.</p>';
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  return `<div class="table-wrap"><table><thead><tr>${columns.map((column) => `<th>${escapeHtml(column)}</th>`).join('')}</tr></thead><tbody>${rows.map((row) => `<tr>${columns.map((column) => `<td>${escapeHtml(displayValue(row[column]))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

function htmlDocument(title, body) {
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>
    body{font-family:system-ui,sans-serif;margin:24px;color:#17202a;background:#f5f7fa}main{max-width:1400px;margin:auto;background:#fff;padding:24px;border-radius:10px}table{width:100%;border-collapse:collapse;font-size:13px}th,td{border:1px solid #d8dee8;padding:7px;text-align:left;vertical-align:top}th{background:#eef2f7;position:sticky;top:0}.table-wrap{overflow:auto;max-height:720px}.number{text-align:right;font-variant-numeric:tabular-nums}.metrics{padding:12px;background:#eef6ff;border-radius:6px;margin:16px 0}code{overflow-wrap:anywhere}dt{font-weight:700}dd{margin:0 0 8px}
  </style></head><body><main>${body}</main></body></html>`;
}

function toCsv(rows, columns) {
  const header = columns.map(csvCell).join(',');
  const lines = rows.map((row) => columns.map((column) => csvCell(displayValue(row[column]))).join(','));
  return `\uFEFF${[header, ...lines].join('\r\n')}\r\n`;
}

function displayValue(value) {
  if (value == null) return '';
  if (Buffer.isBuffer(value)) return `base64:${value.toString('base64')}`;
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function csvCell(value) {
  let text = displayValue(value);
  if (typeof value === 'string' && /^[\t\r ]*[=+@]/.test(text)) text = `'${text}`;
  if (typeof value === 'string' && /^[\t\r ]*-[^0-9]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function escapeHtml(value) {
  return displayValue(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

function formatInteger(value) {
  return new Intl.NumberFormat('pt-BR').format(Number(value || 0));
}

function safePart(value) {
  return String(value || 'sem-id').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120) || 'sem-id';
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function bufferOf(value) {
  return Buffer.isBuffer(value) ? value : Buffer.from(String(value ?? ''), 'utf8');
}

function fileEntry(name, data) {
  return { name, data: bufferOf(data) };
}

function readmeText(manifest) {
  return [
    'BACKUP TOTAL NOTAG',
    '',
    `Gerado em: ${manifest.generatedAt}`,
    `Gerado por: ${manifest.generatedBy || 'não informado'}`,
    `Membros: ${manifest.members}`,
    `Tabelas: ${manifest.tables.length}`,
    `Inconsistências financeiras: ${manifest.reconciliation.inconsistent}`,
    '',
    'html/index.html: relatório humano pesquisável por membro.',
    'csv/: exports para conferência e importação.',
    'csv/tabelas/: todas as tabelas SQLite, sem limite de linhas.',
    'sqlite/notag-snapshot.sqlite: cópia mestre restaurável.',
    'SHA256SUMS.txt: hashes de integridade dos arquivos.',
    '',
    'Este pacote contém dados pessoais e financeiros. Guarde-o em local restrito.',
    'Confira csv/inconsistencias.csv antes de importar saldos em outro sistema.',
    ''
  ].join('\n');
}

module.exports = {
  buildPackage,
  createTotalBackup,
  reconcileBalances,
  toCsv
};
