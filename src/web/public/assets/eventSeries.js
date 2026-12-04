'use strict';

window.mountEventSeries = function mountEventSeries({ allowed, act, clock = () => new Date(), confirm = (message) => window.confirm(message) }) {
  if (!allowed) return;
  const el = (id) => document.getElementById(id);
  const root = el('event-series');
  const saved = el('series-saved');
  const form = el('series-rule');
  const dialog = el('series-occurrence-dialog');
  const status = {
    draft: 'Rascunho', active: 'Programada', suspended: 'Suspensa', published: 'Publicada',
    verifying: 'Envio em verificação', cancelled: 'Cancelada', missed: 'Horário expirado', retry: 'Nova tentativa agendada'
  };
  const local = new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short'
  });
  let templates = [];
  let busy = false;
  let current, editing, occurrence;
  root.hidden = false;

  function write(text, error = false) {
    const node = el('series-feedback');
    node.textContent = text;
    node.dataset.error = String(error);
  }

  async function run(action, values, receive, errorNode = null) {
    if (busy || !allowed) return;
    busy = true;
    try {
      const result = await act(`series_${action}`, { payload: JSON.stringify(values || {}) });
      receive(result);
    } catch (error) {
      if ([401, 403].includes(error.status)) {
        allowed = false;
        for (const control of root.querySelectorAll('button, input, select, textarea')) control.disabled = true;
        if (dialog.open) dialog.close();
      }
      if (errorNode && dialog.open) errorNode.textContent = error.message;
      else write(error.message, true);
    } finally {
      busy = false;
    }
  }

  function load(continueWith) {
    return run('list', {}, (data) => {
      templates = data.templates;
      saved.replaceChildren(new Option('Escolha uma série', ''), ...data.series.map((item) => (
        new Option(`#${item.id} · ${item.title} · ${status[item.status]}`, item.id)
      )));
      saved.value = current?.id || '';
      el('series-controls').hidden = false;
      el('series-new').disabled = !templates.length;
      continueWith?.();
      if (!templates.length) write('Salve um modelo público com composição visual para programar uma série.');
    });
  }

  function ruleForm(series) {
    editing = series;
    const model = form.elements.template;
    model.replaceChildren(...templates.map((item) => new Option(item.name, item.id)));
    if (series && !templates.some((item) => item.id === series.templateId)) model.add(new Option(series.templateName, series.templateId));
    model.value = series?.templateId || templates[0]?.id || '';
    model.disabled = Boolean(series);
    const now = clock();
    form.elements.start.value = series?.rule.start || now.toISOString().slice(0, 10);
    form.elements.end.value = series?.rule.end || new Date(now.getTime() + 6 * 86_400_000).toISOString().slice(0, 10);
    form.elements.times.value = series?.rule.times.join(', ') || templates.find((item) => String(item.id) === model.value)?.favoriteTime || '';
    for (const check of form.querySelectorAll('[name=days]')) check.checked = series?.rule.days.includes(Number(check.value)) || false;
    form.hidden = false;
    form.elements.start.focus();
  }

  function text(parent, tag, value) {
    const node = document.createElement(tag);
    node.textContent = value;
    parent.append(node);
    return node;
  }

  function button(parent, label, action) {
    const control = text(parent, 'button', label);
    control.type = 'button';
    control.className = 'pc-button pc-button-soft';
    control.addEventListener('click', action);
  }

  function show(series) {
    current = series;
    form.hidden = true;
    el('series-preview').hidden = false;
    if (![...saved.options].some((option) => Number(option.value) === series.id)) {
      saved.add(new Option(`#${series.id} · ${series.templateName}`, series.id));
    }
    saved.value = series.id;
    el('series-name').textContent = `#${series.id} · ${series.title}`;
    el('series-summary').textContent = `${status[series.status]} · ${series.occurrences.length} ocorrências · ${series.location}`
      + (series.description ? ` · ${series.description}` : '');
    const list = el('series-occurrences');
    list.replaceChildren();
    for (const item of series.occurrences) {
      const entry = text(list, 'li', '');
      text(entry, 'strong', item.utc);
      text(entry, 'p', `No seu fuso · ${local.format(new Date(item.at))}`);
      text(entry, 'p', status[item.state]);
      if (item.description) text(entry, 'p', item.description);
      if (item.url) {
        const link = text(entry, 'a', `Abrir ${item.code} no Discord`);
        link.href = item.url;
      }
      if (item.editable) {
        const actions = text(entry, 'div', '');
        actions.className = 'pc-express-actions';
        button(actions, 'Editar ocorrência', () => openOccurrence(item));
        button(actions, 'Cancelar ocorrência', () => {
          if (confirm(`Cancelar a ocorrência de ${item.utc}?`)) mutate('cancel', { occurrenceId: item.id });
        });
      }
    }
    const activate = el('series-confirm');
    activate.textContent = series.status === 'suspended' ? 'Retomar e confirmar' : 'Confirmar programação';
    activate.disabled = !series.occurrences.some((item) => series.status === 'active' ? item.requiresConfirmation : item.editable);
    el('series-suspend').disabled = series.status === 'suspended';
    write(series.status === 'draft' ? 'Revise todas as datas. Confirme para autorizar os anúncios.' : '');
  }

  function mutate(action, fields = {}, onSuccess = show, errorNode) {
    return run(action, { id: current.id, revision: current.revision, ...fields }, onSuccess, errorNode);
  }

  function openOccurrence(item) {
    occurrence = item;
    const fields = el('series-occurrence').elements;
    fields.date.value = item.at.slice(0, 10);
    fields.time.value = item.at.slice(11, 16);
    fields.description.value = item.description ?? current.description ?? '';
    el('series-occurrence-feedback').textContent = '';
    dialog.showModal();
  }

  el('series-load').addEventListener('click', () => load());
  saved.addEventListener('change', () => { if (saved.value) run('get', { id: saved.value }, show); });
  el('series-new').addEventListener('click', () => ruleForm(null));
  el('series-edit').addEventListener('click', () => ruleForm(current));
  el('series-refresh').addEventListener('click', () => run('get', { id: current.id }, show));
  el('series-confirm').addEventListener('click', () => mutate('confirm'));
  el('series-suspend').addEventListener('click', () => mutate('suspend'));
  el('series-occurrence-close').addEventListener('click', () => dialog.close());
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const fields = new FormData(form);
    const values = { start: fields.get('start'), end: fields.get('end'), times: fields.get('times'), days: fields.getAll('days') };
    if (editing) return run('edit', { id: editing.id, revision: editing.revision, ...values }, show);
    const template = templates.find((item) => String(item.id) === fields.get('template'));
    if (!template) return write('Escolha um modelo para a série.', true);
    return run('create', { ...values, templateId: template.id, templateRevision: template.revision }, show);
  });
  el('series-occurrence').addEventListener('submit', (event) => {
    event.preventDefault();
    mutate('occurrence', { ...Object.fromEntries(new FormData(event.currentTarget)), occurrenceId: occurrence.id }, (series) => {
      dialog.close();
      show(series);
    }, el('series-occurrence-feedback'));
  });
};
