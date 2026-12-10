const { escapeHtml } = require('../../utils/htmlReport');

const silver = new Intl.NumberFormat('pt-BR');
const date = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo'
});

function attributeTax(event) {
  const members = [...event.members.values()];
  const totalWeight = members.reduce((sum, member) => sum + member.weight, 0n);
  if (totalWeight === 0n) return event.tax;

  let distributed = 0;
  for (const member of members) {
    const weightedTax = BigInt(event.tax) * member.weight;
    member.tax = Number(weightedTax / totalWeight);
    member.remainder = weightedTax % totalWeight;
    distributed += member.tax;
  }
  // Credit leftover whole silver to the largest fractional shares, with a stable tie-break.
  members.sort((a, b) => a.remainder === b.remainder ? a.id.localeCompare(b.id) : a.remainder > b.remainder ? -1 : 1);
  for (const member of members.slice(0, event.tax - distributed)) member.tax += 1;
  return 0;
}

function summarizeEventTax(rows) {
  const byEvent = new Map();
  for (const row of rows) {
    if (!byEvent.has(row.event_id)) byEvent.set(row.event_id, { ...row, members: new Map() });
    if (!row.member_id) continue;
    const event = byEvent.get(row.event_id);
    if (!event.members.has(row.member_id)) {
      event.members.set(row.member_id, { id: row.member_id, name: row.member_name, weight: 0n, tax: 0 });
    }
    event.members.get(row.member_id).weight += BigInt(Math.max(0, row.payout_amount || 0));
  }

  let total = 0;
  let unattributed = 0;
  const ranking = new Map();
  const events = [...byEvent.values()];
  for (const event of events) {
    total += event.tax;
    event.unattributed = attributeTax(event);
    unattributed += event.unattributed;
    event.members = [...event.members.values()].sort((a, b) => b.tax - a.tax || a.name.localeCompare(b.name, 'pt-BR'));

    for (const member of event.members) {
      if (!member.tax) continue;
      if (!ranking.has(member.id)) ranking.set(member.id, { name: member.name, tax: 0, events: [] });
      const rank = ranking.get(member.id);
      rank.tax += member.tax;
      rank.events.push({ id: event.event_id, code: event.event_code, tax: member.tax });
    }
  }
  return { total, unattributed, events, ranking: [...ranking.values()].sort((a, b) => b.tax - a.tax || a.name.localeCompare(b.name, 'pt-BR')) };
}

function renderEventTaxReport(report, start, end) {
  const format = (amount) => silver.format(amount);
  const eventRows = report.events.map((event) => {
    const participants = event.members.map((member) => `<li>${escapeHtml(member.name)} · ${format(member.tax)}</li>`).join('');
    const unattributed = event.unattributed > 0 ? `<li>Sem atribuição · ${format(event.unattributed)}</li>` : '';
    const approvedAt = event.approved_at ? date.format(new Date(event.approved_at)) : '—';
    return `<tr id="evento-${event.event_id}"><th scope="row"><small>${escapeHtml(event.event_code)}</small> ${escapeHtml(event.title)}</th><td>${approvedAt}</td><td>${format(event.tax_percent)}% · <strong>${format(event.tax)}</strong></td><td>${participants || unattributed ? `<ul>${participants}${unattributed}</ul>` : 'Sem participantes registrados'}</td></tr>`;
  }).join('');
  const ranking = report.ranking.map((member) => {
    const links = member.events.map((event) => `<li><a href="#evento-${event.id}">${escapeHtml(event.code)}</a> · ${format(event.tax)}</li>`).join('');
    return `<tr><th scope="row">${escapeHtml(member.name)}</th><td>${format(member.tax)}</td><td><ul>${links}</ul></td></tr>`;
  }).join('');
  return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
  <title>Arrecadação de taxas de eventos</title>
  <style>
    body{margin:0;background:#f2f5f8;color:#182632;font:16px/1.5 system-ui,sans-serif}
    main{max-width:1100px;margin:auto;padding:1.5rem}
    header,section{background:#fff;padding:1rem 1.25rem;border:1px solid #ccd7de;border-radius:.75rem;margin-bottom:1rem}
    h1,h2,p{margin:.25rem 0 .75rem} small{display:block;color:#455866} a{color:#0b557d}
    .table{overflow-x:auto} table{width:100%;border-collapse:collapse}
    td,th{text-align:left;vertical-align:top;border-bottom:1px solid #dde4e8;padding:.65rem}
    ul{padding-left:1.15rem;margin:0} tr:target{background:#dbeefa}
  </style>
</head>
<body><main>
  <header><h1>Arrecadação de taxas de eventos</h1>
    <p>Aprovações de ${date.format(start)} a ${date.format(end)} (Brasília).</p>
    <p><strong>${format(report.total)} de prata</strong> · ${format(report.events.length)} eventos · Sem atribuição: ${format(report.unattributed)} de prata</p>
    <p>A contribuição é estimada pela proporção do rateio de cada membro no evento. Contas vinculadas são agrupadas. Taxas de eventos sem valores de rateio ficam sem atribuição. A prata do chão é consultada no jogo.</p>
  </header>
  <section><h2>Ranking de contribuição</h2>
    ${ranking ? `<div class="table"><table><thead><tr><th>Membro</th><th>Taxa atribuída (prata)</th><th>Eventos e contribuição</th></tr></thead><tbody>${ranking}</tbody></table></div>` : '<p>Nenhuma contribuição atribuída no período.</p>'}
  </section>
  <section><h2>Eventos e participantes</h2>
    ${eventRows ? `<div class="table"><table><thead><tr><th>Evento</th><th>Aprovado em</th><th>Taxa (prata)</th><th>Participantes e contribuição</th></tr></thead><tbody>${eventRows}</tbody></table></div>` : '<p>Nenhum evento aprovado no período.</p>'}
  </section>
</main></body></html>`;
}

module.exports = { renderEventTaxReport, summarizeEventTax };
