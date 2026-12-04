'use strict';

window.mountEventExpress = function mountEventExpress({ favorites, allowed, load, act, clock = () => new Date() }) {
  const el = (id) => document.getElementById(id);
  const root = el('event-express');
  const form = el('express-form');
  const publish = el('express-publish');
  const fields = el('express-fields');
  const models = el('express-models');
  const names = { tank: 'Tank', healer: 'Healer', support: 'Suporte', dps: 'DPS' };
  const roles = Object.keys(names);
  const today = el('express-today');
  const tomorrow = el('express-tomorrow');
  let selected, dirty, pending, completed, busy;
  let refreshSerial = 0;

  function status(message, error = false) {
    const box = el('express-status');
    box.textContent = message;
    box.dataset.error = String(error);
  }

  function utcDay(offset = 0) {
    const date = new Date(clock());
    date.setUTCDate(date.getUTCDate() + offset);
    return date.toISOString().slice(0, 10);
  }

  function schedule(offset) {
    form.elements.date.value = utcDay(offset);
    form.elements.time.value = selected.favoriteTime;
  }

  function preview() {
    if (!selected) return;
    const config = selected.configuration;
    const inputs = form.elements;
    const date = inputs.date.value;
    const time = inputs.time.value;
    const instant = new Date(`${date}T${time}:00Z`);
    const counts = roles.map((role) => inputs[role].value === '' ? NaN : Number(inputs[role].value));
    const total = counts.reduce((sum, value) => sum + value, 0);
    const valid = Boolean(date && time && instant > clock() && total >= 1 && total <= 20
      && counts.every((count, index) => Number.isInteger(count) && count >= 0 && count <= Number(inputs[roles[index]].max)));
    const current = favorites.find((model) => model.id === selected.id && model.revision === selected.revision);
    el('express-preview-title').textContent = selected.title;
    el('express-preview-utc').textContent = date && time ? `${date.split('-').reverse().join('/')} às ${time} UTC` : 'Escolha data e hora em UTC.';
    el('express-preview-local').textContent = Number.isFinite(instant.getTime()) ? `No seu fuso · ${new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short'
    }).format(instant)}` : '';
    el('express-preview-location').textContent = `Local · ${selected.location}`;
    el('express-preview-counts').textContent = `${Number.isFinite(total) ? total : '—'} de até 20 vagas · ${roles.map((role) => `${names[role]} ${inputs[role].value || '—'}`).join(' · ')}`;
    el('express-preview-requirements').textContent = inputs.description.value.replace(/\s+/g, ' ').trim() || 'Sem requisitos adicionais.';
    const fixed = config.composition_mode === 'predefined';
    const mode = { role_free: 'Livre por função', sheet_limited: 'Armas conforme a planilha', weapon_declared: 'Armas informadas pelos participantes' };
    const builds = fixed ? (config.slots || []).filter((slot) => Number(slot.slot_index) <= Number(inputs[slot.role]?.value))
      .map((slot) => `${names[slot.role]} ${slot.slot_index} · ${slot.slot_label}`) : [];
    el('express-preview-builds').textContent = [fixed ? 'Armas predefinidas' : mode[config.composition_mode], config.builds_channel_name,
      ...builds].filter(Boolean).join('\n');
    fields.disabled = !allowed || Boolean(pending) || busy;
    today.disabled = new Date(`${utcDay()}T${selected.favoriteTime}:00Z`) <= clock();
    publish.disabled = !allowed || busy || completed || (!pending && (!valid || !current));
    publish.textContent = pending ? 'Verificar publicação' : 'Publicar no Discord';
  }

  function pick(model) {
    selected = model;
    dirty = false;
    pending = null;
    completed = false;
    el('express-link').hidden = true;
    form.hidden = false;
    form.elements.description.value = model.description || '';
    const fixed = model.configuration.composition_mode === 'predefined';
    for (const role of roles) {
      const count = model.configuration[`${role}_slots`];
      form.elements[role].value = count;
      form.elements[role].max = fixed ? count : 20;
    }
    el('express-slot-hint').textContent = fixed ? 'Para adicionar armas às vagas, use o fluxo completo.' : 'A alteração vale para este evento.';
    schedule(new Date(`${utcDay()}T${model.favoriteTime}:00Z`) > clock() ? 0 : 1);
    status('');
    renderButtons();
    preview();
  }

  function renderButtons() {
    models.replaceChildren();
    for (const model of favorites) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'pc-button pc-button-soft';
      button.textContent = `${model.name} · ${model.favoriteTime} UTC`;
      button.setAttribute('aria-pressed', String(selected?.id === model.id));
      button.disabled = !allowed || busy || Boolean(pending);
      button.addEventListener('click', () => pick(model));
      models.append(button);
    }
  }

  async function refresh(force = false) {
    if (!allowed || busy || pending) return;
    const serial = ++refreshSerial;
    try {
      const latest = await load();
      if (serial !== refreshSerial || busy || pending) return;
      favorites = latest;
      if (favorites.length) root.hidden = false;
      const current = favorites.find((model) => model.id === selected?.id);
      if (force || !selected) {
        if (current || favorites.length) return pick(current || favorites[0]);
        selected = null;
        form.hidden = true;
        status('Defina uma hora favorita em um modelo compatível para usar este painel.');
      } else if (!current || selected.revision !== current.revision) {
        if (current && !dirty && !completed) return pick(current);
        status('O favorito mudou no Discord ou no site. Atualize os favoritos para revisar a versão atual.', true);
      }
      renderButtons();
      preview();
    } catch (error) {
      if (serial === refreshSerial) fail(error);
    }
  }

  function fail(error) {
    if ([401, 403].includes(error.status)) allowed = false;
    if (error.status === 409) favorites = favorites.filter((model) => model.id !== selected?.id);
    status(error.message, true);
    renderButtons();
    preview();
  }

  function change() {
    dirty = true;
    completed = false;
    el('express-link').hidden = true;
    status('');
    preview();
  }

  form.addEventListener('input', change);
  today.addEventListener('click', () => { schedule(0); change(); });
  tomorrow.addEventListener('click', () => { schedule(1); change(); });
  el('express-reload').addEventListener('click', () => refresh(true));
  window.addEventListener('focus', () => refresh());
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (publish.disabled || !allowed || busy) return;
    const data = pending || Object.fromEntries(new FormData(form));
    const [year, month, day] = data.date.split('-');
    busy = true;
    preview();
    renderButtons();
    try {
      const result = await act(pending ? 'check_express' : 'publish_express', {
        ...data, date: `${day}/${month}/${year}`, templateId: selected.id, revision: selected.revision
      });
      pending = result.published ? null : data;
      completed = result.published;
      const link = el('express-link');
      if (result.published) { link.href = result.url; link.hidden = false; }
      if (!result.published) status(`${result.code} aguardando confirmação do Discord. Verifique antes de tentar outro horário.`);
      else if (result.matchesPreview === false) status(`${result.code} já publicado. As mudanças desta prévia não foram aplicadas.`);
      else status(`${result.code} publicado no Discord.`);
    } catch (error) {
      fail(error);
    } finally {
      busy = false;
      renderButtons();
      preview();
    }
  });

  root.hidden = !allowed || !favorites.length;
  if (allowed && favorites.length) pick(favorites[0]);
  return () => { if (allowed) { root.hidden = false; return refresh(); } };
};
