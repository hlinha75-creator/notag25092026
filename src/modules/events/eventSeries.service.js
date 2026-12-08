const { createHash } = require('node:crypto');
const { transaction } = require('../../database/connection');
const { can } = require('../../config/permissions');
const models = require('./eventTemplates.service');
const express = require('./eventExpress.service');
const events = require('./events.service');
const eventsRepo = require('./events.repository');
const repo = require('./eventSeries.repository');

const DAY = 86_400_000;
const MAX_DAYS = 84;
const MAX_OCCURRENCES = 40;

function refusal(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

function authorize({ actorId, guildId, member }) {
  if (!guildId || actorId !== member?.id || !can(member, 'createEvent')) {
    throw refusal('Você não tem permissão para gerenciar séries.', 403);
  }
}

function parseDate(value) {
  const text = String(value || '').trim();
  const input = /^\d{2}\/\d{2}\/\d{4}$/.test(text) ? text.split('/').reverse().join('-') : text;
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(input)) throw refusal('Use uma data completa no calendário UTC.');
  const date = new Date(`${input}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== input) throw refusal('Data inválida.');
  return input;
}

function parseTime(value) {
  const time = String(value || '').trim();
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) throw refusal('Use horários UTC no formato HH:mm.');
  return time;
}

function ruleFor(input) {
  if (!Array.isArray(input.days) || !input.days.length || input.days.some((day) => !/^[0-6]$/.test(String(day)))) {
    throw refusal('Escolha pelo menos um dia da semana.');
  }
  const days = [...new Set(input.days.map(Number))].sort((a, b) => a - b);
  const rawTimes = Array.isArray(input.times) ? input.times : String(input.times || '').trim().split(/[\s,;]+/);
  const times = [...new Set(rawTimes.map(parseTime))].sort();
  if (!times.length || times.length > 4) throw refusal('Informe de um a quatro horários por dia.');
  const start = parseDate(input.start);
  const end = parseDate(input.end);
  const daysBetween = (Date.parse(end) - Date.parse(start)) / DAY;
  if (daysBetween < 0 || daysBetween >= MAX_DAYS) throw refusal('O período deve conter até 12 semanas.');
  return { start, end, days, times };
}

function plan(rule, now) {
  const dates = [];
  for (let day = Date.parse(rule.start); day <= Date.parse(rule.end); day += DAY) {
    const date = new Date(day);
    if (!rule.days.includes(date.getUTCDay())) continue;
    for (const time of rule.times) {
      const iso = `${date.toISOString().slice(0, 10)}T${time}:00.000Z`;
      if (Date.parse(iso) > now.getTime()) dates.push(iso);
    }
  }
  if (dates.length > MAX_OCCURRENCES) throw refusal('A série aceita até 40 ocorrências. Reduza o período ou os horários.');
  return dates;
}

function scheduledTime(iso) {
  return `${iso.slice(0, 10).split('-').reverse().join('/')} ${iso.slice(11, 16)} UTC`;
}

function requestId(row, iso) {
  return express.favoriteRequestId(row.guild_id, row.creator_id, row.template_id, scheduledTime(iso));
}

function requireSeries(ctx, id, revision) {
  const series = repo.series(id, ctx.guildId, ctx.actorId);
  if (!series) throw refusal('Série não encontrada.', 404);
  if (revision !== undefined && String(revision) !== String(series.revision)) {
    throw refusal('A série já foi alterada. Reabra a programação para revisar a versão atual.', 409);
  }
  return series;
}

function presentOccurrence(row, now) {
  const past = Date.parse(row.scheduled_at) <= now.getTime();
  const state = row.event_id ? (row.event_status === 'cancelled' ? 'cancelled' : row.message_id ? 'published' : 'verifying')
    : row.state !== 'planned' ? row.state
      : past ? 'missed' : row.needs_confirmation ? 'draft'
        : row.last_failure && row.series_status === 'active' ? 'retry' : row.series_status;
  return {
    id: row.id, at: row.scheduled_at, utc: scheduledTime(row.scheduled_at), state, code: row.event_code,
    eventId: row.event_id,
    editable: !row.event_id && !past && row.state === 'planned',
    requiresConfirmation: Boolean(!past && row.needs_confirmation && row.state === 'planned' && !row.event_id),
    description: row.description,
    url: row.message_id ? `https://discord.com/channels/${row.guild_id}/${row.message_channel_id}/${row.message_id}` : null
  };
}

function get(ctx, id, now = new Date()) {
  authorize(ctx);
  const row = requireSeries(ctx, id);
  const config = JSON.parse(row.snapshot_json);
  const occurrences = repo.occurrences(row.id).filter((item) => item.state !== 'excluded' || item.event_id)
    .map((item) => presentOccurrence(item, now));
  return { id: row.id, revision: row.revision, status: row.status, templateId: row.template_id, templateName: row.template_name,
    title: config.title, location: config.location, description: config.description,
    rule: JSON.parse(row.rule_json), occurrences };
}

function list(ctx) {
  authorize(ctx);
  const templates = eventsRepo.listAllSavedEventConfigurations(ctx.actorId).filter((template) => models.canUseExpress(template));
  return {
    templates: templates.map(({ id, name, edit_revision: revision, favorite_time_utc: favoriteTime }) => ({ id, name, revision, favoriteTime })),
    series: repo.list(ctx.guildId, ctx.actorId).map(({ id, template_name: title, status, revision }) => ({ id, title, status, revision }))
  };
}

function applyRule(series, dates, now) {
  const desired = new Set(dates);
  for (const occurrence of repo.occurrences(series.id)) {
    const remains = desired.delete(occurrence.original_at);
    if (occurrence.event_id || occurrence.is_exception || Date.parse(occurrence.scheduled_at) <= now.getTime()) continue;
    const state = remains ? 'planned' : 'excluded';
    if (occurrence.state !== state) repo.updateOccurrence({ ...occurrence, state });
  }
  for (const iso of desired) repo.insertOccurrence(series.id, iso, requestId(series, iso));
}

function write(operation) {
  try {
    return transaction(operation)();
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT_UNIQUE' && error.message.includes('event_occurrences.request_id')) {
      throw refusal('Já existe uma ocorrência deste modelo no mesmo horário em outra série.', 409);
    }
    throw error;
  }
}

function create(ctx, input, now = new Date()) {
  authorize(ctx);
  const rule = ruleFor(input);
  const id = write(() => {
    const template = models.requireTemplate(ctx.actorId, input.templateId);
    const config = eventsRepo.parseSavedEventTemplate(template);
    if (!models.canUseExpress(template, config)) throw refusal('Escolha um modelo público de composição visual compatível.');
    const key = createHash('sha256').update(JSON.stringify([template.id, rule])).digest('hex');
    const existing = repo.findRequest(ctx.guildId, ctx.actorId, key);
    if (existing) {
      if (existing.rule_json !== JSON.stringify(rule)) throw refusal('A série original já foi editada. Abra a versão atual em Minhas séries.', 409);
      return existing.id;
    }
    eventsRepo.assertEventTemplateRevision(ctx.actorId, template.id, input.templateRevision);
    const dates = plan(rule, now);
    if (!dates.length) throw refusal('A regra não gera datas futuras nesse período.');
    const seriesId = repo.insertSeries({
      guildId: ctx.guildId, creatorId: ctx.actorId, templateId: template.id, templateName: template.name,
      key, snapshot: JSON.stringify(config), rule: JSON.stringify(rule)
    });
    applyRule(requireSeries(ctx, seriesId), dates, now);
    return seriesId;
  });
  return get(ctx, id, now);
}

function editRule(ctx, id, revision, input, now = new Date()) {
  authorize(ctx);
  const rule = ruleFor(input);
  const dates = plan(rule, now);
  write(() => {
    const series = requireSeries(ctx, id, revision ?? null);
    applyRule(series, dates, now);
    const future = repo.occurrences(series.id).filter((row) => row.state === 'planned' && Date.parse(row.scheduled_at) > now.getTime());
    if (future.length > MAX_OCCURRENCES) throw refusal('A programação e as exceções ultrapassam 40 ocorrências futuras.');
    if (!future.some((row) => !row.event_id)) throw refusal('Não há ocorrências futuras para programar com esta regra.');
    repo.updateSeries(series, 'draft', JSON.stringify(rule));
  });
  return get(ctx, id, now);
}

function setState(ctx, id, revision, status, now = new Date()) {
  authorize(ctx);
  write(() => {
    const series = requireSeries(ctx, id, revision ?? null);
    if (status !== 'active' && status !== 'suspended') throw refusal('Estado de série inválido.');
    if (status === 'active') {
      if (!repo.occurrences(series.id).some((row) => row.state === 'planned' && Date.parse(row.scheduled_at) > now.getTime() && !row.event_id)) {
        throw refusal('Não há ocorrências futuras para publicar.');
      }
      const cleared = repo.confirmOccurrences(series.id);
      if (series.status === 'active' && !cleared) return;
    } else if (series.status === status) {
      return;
    }
    repo.updateSeries(series, status);
  });
  return get(ctx, id, now);
}

function editOccurrence(ctx, id, revision, occurrenceId, input, now = new Date()) {
  authorize(ctx);
  write(() => {
    const series = requireSeries(ctx, id, revision ?? null);
    const row = repo.occurrence(Number(occurrenceId));
    if (!row || row.series_id !== series.id) throw refusal('Ocorrência não encontrada.', 404);
    if (!presentOccurrence(row, now).editable) throw refusal('A ocorrência está em publicação, já foi publicada ou não está mais aberta para edição.', 409);
    let iso = row.scheduled_at;
    let description = row.description;
    if (!input.cancel) {
      iso = `${parseDate(input.date)}T${parseTime(input.time)}:00.000Z`;
      const rule = JSON.parse(series.rule_json);
      if (Date.parse(iso) <= now.getTime() || iso.slice(0, 10) < rule.start || iso.slice(0, 10) > rule.end) {
        throw refusal('Escolha um horário futuro dentro do período da série.');
      }
      if (input.description !== undefined) description = String(input.description).trim();
      if (description?.length > 1000) throw refusal('Os requisitos aceitam até 1.000 caracteres.');
      if (eventsRepo.getEventCreationRequest(requestId(series, iso), ctx.actorId, ctx.guildId)) {
        throw refusal('Já existe um evento com esse modelo e horário.', 409);
      }
    }
    repo.updateOccurrence({
      ...row, is_exception: 1, request_id: requestId(series, iso), scheduled_at: iso, description,
      needs_confirmation: input.cancel ? 0 : 1,
      state: input.cancel ? 'cancelled' : 'planned'
    });
    repo.updateSeries(series, series.status);
  });
  return get(ctx, id, now);
}

function assertClaim(original, now) {
  const latest = repo.occurrence(original.id);
  if (!latest || latest.series_revision !== original.series_revision || latest.request_id !== original.request_id
    || latest.series_status !== 'active' || latest.state !== 'planned' || latest.needs_confirmation
    || Date.parse(latest.scheduled_at) <= now.getTime()) {
    throw refusal('A ocorrência foi alterada após a seleção.', 409);
  }
}

async function workerInteraction(client, row) {
  const guild = await client.guilds.fetch(row.guild_id);
  const member = await guild.members.fetch({ user: row.creator_id, force: true });
  authorize({ actorId: row.creator_id, guildId: guild.id, member });
  return { client, guild, member, guildId: guild.id, user: { id: member.id } };
}

async function processDue(client, { clock = () => new Date(), logger = console } = {}) {
  const now = clock();
  for (const row of repo.due(now.toISOString(), new Date(now.getTime() + DAY).toISOString(), new Date(now.getTime() - DAY).toISOString())) {
    let failure;
    try {
      const interaction = await workerInteraction(client, row);
      const existing = eventsRepo.getEventCreationRequest(row.request_id, row.creator_id, row.guild_id);
      let published;
      if (existing) {
        published = await events.recoverQuickEventPublication(interaction, existing);
      } else {
        assertClaim(row, clock());
        const config = JSON.parse(row.snapshot_json);
        const draft = await express.prepareVisualDraft({
          guild: interaction.guild, guildId: row.guild_id, creatorId: row.creator_id,
          config, description: row.description ?? config.description
        });
        draft.scheduledTime = scheduledTime(row.scheduled_at);
        published = await events.createVisualEventFromDraft(interaction, draft, row.request_id, null, () => assertClaim(row, clock()));
      }
      if (!published.message_id) failure = 'unconfirmed';
    } catch (error) {
      if (error.statusCode === 409) continue;
      failure = error.statusCode === 403 ? 'permission' : 'transport';
      logger.error(`[EVENTO] Falha na ocorrência ${row.id} da série ${row.series_id}:`, error);
    }
    if (failure) {
      const latest = repo.occurrence(row.id);
      if (latest?.series_revision !== row.series_revision || latest.request_id !== row.request_id) continue;
      const retryDelay = Math.min(60, 2 ** Math.min(6, row.attempts)) * 60_000;
      repo.retry(row.id, now.toISOString(), new Date(now.getTime() + retryDelay).toISOString(), failure);
    }
  }
}

module.exports = { list, get, create, editRule, setState, editOccurrence, processDue };
