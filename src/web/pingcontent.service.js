const ids = require('../config/ids');
const events = require('../modules/events/events.service');
const eventsRepo = require('../modules/events/events.repository');
const { normalizeCtaDateTime } = require('../modules/events/customEventWizard.service');
const { families, familyRuleForRole, findWeapon, roleRules } = require('../modules/events/weaponCatalog');
const { publicationForAudience } = require('./staff-events.service');
const { cloneDefaultDpsWeaponPool, normalizeDpsWeaponPool, normalizeDpsWeaponPolicy } = require('../modules/events/dpsWeaponPool');
const sponsoredCtaBuilds = require('../modules/events/sponsoredCtaBuilds.service');
const { eventTypes, normalizeEventType } = require('../modules/events/eventTypes');
const compositionRules = require('../modules/events/compositionRules');
const eventTemplates = require('../modules/events/eventTemplates.service');
const express = require('../modules/events/eventExpress.service');
const series = require('../modules/events/eventSeries.service');
const { hasAnyRole } = require('../config/permissions');
const { parseAlbionEventTime } = require('../modules/events/eventReminders.service');
const slotBased = require('../modules/events/slotBasedEvents');

const ROLES = ['tank', 'healer', 'support', 'dps'];
const QUALITIES = new Set(['Normal', 'Bom', 'Notável', 'Excelente', 'Obra-prima']);
const MAX_SLOTS = 20;

function actionError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function clean(value, max = 200) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function integer(value, label, min, max) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw actionError(`${label} deve estar entre ${min} e ${max}.`);
  }
  return parsed;
}

function optionalHttpUrl(value) {
  const raw = clean(value, 400);
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('protocol');
    return parsed.toString();
  } catch {
    throw actionError('O link da build precisa começar com http:// ou https://.');
  }
}

function parseSlots(value, bySlot = false) {
  let slots;
  try {
    slots = JSON.parse(String(value || '[]'));
  } catch {
    throw actionError('A composição enviada pelo navegador é inválida. Atualize a página e tente novamente.');
  }
  if (!Array.isArray(slots) || slots.length < 1 || slots.length > MAX_SLOTS) {
    throw actionError(`A composição precisa ter entre 1 e ${MAX_SLOTS} vagas.`);
  }
  const seen = new Set();
  const members = new Set();
  return slots.map((slot) => {
    const role = clean(slot.role, 20);
    const index = Number(slot.index);
    if (!ROLES.includes(role) || !Number.isInteger(index) || index < 1 || index > MAX_SLOTS) {
      throw actionError('Existe uma vaga inválida na composição.');
    }
    const position = `${role}:${index}`;
    if (seen.has(position)) throw actionError('A composição contém vagas repetidas.');
    seen.add(position);
    const weaponKey = clean(slot.itemId, 100);
    const weapon = role === 'dps' && !bySlot ? null : findWeapon(weaponKey);
    if (bySlot && weaponKey && !weapon) throw actionError('Escolha uma arma válida no catálogo.');
    const rawMember = bySlot ? clean(slot.memberId, 40) : '';
    const memberId = rawMember.match(/^(?:<@!?(\d{17,20})>|(\d{17,20}))$/)?.slice(1).find(Boolean);
    if (rawMember && !memberId) throw actionError('Use o ID do Discord ou uma menção para preencher a vaga.');
    if (memberId && members.has(memberId)) throw actionError('Um membro só pode ocupar uma vaga.');
    if (memberId && !weapon) throw actionError('Defina uma arma fixa para cada membro já inscrito.');
    if (memberId) members.add(memberId);
    if (!bySlot && role !== 'dps' && !weapon) throw actionError(`Escolha uma arma válida para ${role} ${index}.`);
    if (weapon && !familyRuleForRole(role, weapon.familyKey).allowed) {
      throw actionError(`${weapon.familyLabel} não está disponível para ${role}.`);
    }
    return {
      role,
      index,
      weapon,
      memberId,
      note: clean(slot.note, 60),
      buildUrl: optionalHttpUrl(slot.buildUrl)
    };
  });
}

function validateVisualEventInput(input) {
  const contentType = normalizeEventType(input.contentType);
  const title = clean(input.title, 80);
  const location = clean(input.location, 100);
  if (!title) throw actionError('Informe o nome do evento.');
  if (!location) throw actionError('Informe o local do evento.');
  const audience = clean(input.audience, 20) || 'member';
  if (!['public', 'member', 'staff'].includes(audience)) throw actionError('Escolha um público válido.');
  const tier = integer(input.tier, 'O tier', 4, 8);
  const enchantment = integer(input.enchantment, 'O encantamento', 0, 4);
  const itemPower = integer(input.itemPower || 0, 'O IP mínimo', 0, 3000);
  const quality = clean(input.quality, 30) || 'Excelente';
  if (!QUALITIES.has(quality)) throw actionError('Escolha uma qualidade válida.');
  const bySlot = input.dpsPolicy === 'by_slot';
  const slots = parseSlots(input.slots, bySlot);
  const counts = Object.fromEntries(ROLES.map((role) => [role, slots.filter((slot) => slot.role === role).length]));
  let dpsPolicy;
  try {
    dpsPolicy = bySlot ? 'role_free' : normalizeDpsWeaponPolicy(input.dpsPolicy);
  } catch (error) {
    throw actionError(error.message);
  }
  let rawDpsPool;
  try {
    rawDpsPool = JSON.parse(String(input.dpsPool || '[]'));
  } catch {
    throw actionError('O cardápio de DPS enviado pelo navegador é inválido.');
  }
  let dpsPool;
  try {
    dpsPool = normalizeDpsWeaponPool(rawDpsPool, counts.dps, { policy: dpsPolicy });
  } catch (error) {
    throw actionError(error.message);
  }
  for (const role of ROLES) {
    const indexes = slots.filter((slot) => slot.role === role).map((slot) => slot.index).sort((a, b) => a - b);
    if (indexes.some((index, position) => index !== position + 1)) {
      throw actionError(`As vagas de ${role} precisam estar em ordem contínua.`);
    }
  }
  const waitMinutes = input.waitMinutes ? integer(input.waitMinutes, 'A espera máxima', 1, 120) : null;
  if (waitMinutes && !bySlot) throw actionError('Use composição por vaga para configurar a saída rápida.');
  const deadline = waitMinutes ? new Date(Date.now() + waitMinutes * 60_000) : null;
  const scheduledTime = normalizeCtaDateTime(deadline
    ? `${deadline.toISOString().slice(0, 10).split('-').reverse().join('/')} ${deadline.toISOString().slice(11, 16)} UTC`
    : input.scheduledTime);
  const requirementParts = [`T${tier}.${enchantment}`, quality];
  if (itemPower) requirementParts.push(`${itemPower} IP mínimo`);
  const description = [clean(input.description, 350), `Requisitos: ${requirementParts.join(' · ')}`].filter(Boolean).join(' | ');
  return {
    contentType,
    title,
    location,
    audience,
    scheduledTime,
    tier,
    enchantment,
    itemPower,
    quality,
    description,
    lootRules: clean(input.lootRules, 500),
    consumables: clean(input.consumables, 500),
    mount: clean(input.mount, 200),
    counts,
    bySlot,
    waitMinutes,
    slots,
    dpsPool,
    dpsPolicy
  };
}

async function actorContext(client, actorId, fresh = false) {
  const guild = client.guilds.cache?.get(ids.guildId) || await client.guilds.fetch(ids.guildId);
  const member = fresh
    ? await guild.members.fetch({ user: actorId, force: true }).catch(() => null)
    : guild.members.cache?.get(actorId) || await guild.members.fetch(actorId).catch(() => null);
  if (!member) throw actionError('Membro da staff não encontrado no Discord.', 403);
  return { guild, member, interaction: { client, guild, guildId: guild.id || ids.guildId, member, user: { id: actorId } } };
}

function slotLabel(slot, fields) {
  const requirement = `T${fields.tier}.${fields.enchantment}`;
  const name = fields.bySlot ? slot.weapon.localizedName || slot.weapon.name : slot.weapon.name;
  return [requirement, name, slot.note].filter(Boolean).join(' · ').slice(0, 80);
}

function canAccessPingContent(guild, member) {
  return Boolean(member && (member.id === guild.ownerId || hasAnyRole(member, ['caller', 'staff', 'adm'])));
}

async function createStaffVisualEvent(client, input) {
  const fields = validateVisualEventInput(input);
  const context = await actorContext(client, input.actorId);
  const publication = publicationForAudience(fields.audience);
  if (fields.bySlot) {
    if (!/^[\da-f-]{36}$/i.test(input.requestId || '')) throw actionError('O rascunho precisa de uma chave de publicação válida.');
    for (const slot of fields.slots.filter(({ memberId }) => memberId)) {
      const member = await context.guild.members.fetch(slot.memberId).catch(() => null);
      if (!member || member.user?.bot) throw actionError('Uma das vagas indica um membro inválido deste servidor.');
      try {
        await events.assertEventAudience({ member }, { audience: fields.audience });
      } catch (error) {
        throw actionError(error.message, 403);
      }
    }
    const event = await events.createEventFromFields(context.interaction, {
      ...fields,
      creatorId: input.actorId,
      requestId: `visual-slot:${context.guild.id}:${input.actorId}:${input.requestId}`,
      slotBased: { waitMinutes: fields.waitMinutes, slots: fields.slots },
      tankSlots: fields.counts.tank, healerSlots: fields.counts.healer,
      supportSlots: fields.counts.support, dpsSlots: fields.counts.dps,
      postChannelId: publication.channelId,
      messageContent: publication.content,
      allowedMentions: publication.allowedMentions,
      customEvent: {
        eventDay: fields.scheduledTime.split(' ')[0],
        timeRange: fields.scheduledTime.split(' ').slice(1).join(' '),
        lootRules: fields.lootRules, consumables: fields.consumables, mountRequirement: fields.mount,
        dpsPolicy: 'role_free',
        slots: fields.slots.map((slot) => ({
          role: slot.role, index: slot.index,
          value: slot.weapon ? slotLabel(slot, fields) : 'Membro escolhe a arma',
          buildKey: slot.weapon?.itemId, buildUrl: slot.buildUrl
        }))
      }
    });
    if (!event.message_id) throw actionError('Publicação pendente. Tente novamente pelo mesmo rascunho.', 409);
    await events.refreshSlotBasedEvent(client, event.id).catch((error) => {
      console.error('[EVENTO] Falha ao atualizar a saída rápida:', error);
    });
    return { event, message: `${event.event_code} publicado no Discord.` };
  }
  const forumBuilds = await sponsoredCtaBuilds.loadCatalog(client, context.guild);
  const poolBuilds = sponsoredCtaBuilds.attachGuildEmojis(fields.dpsPool.map((weapon) => ({
    key: weapon.weaponKey,
    name: weapon.label,
    role: 'dps',
    iconUrl: weapon.imageUrl
  })), context.guild);
  const emojisByName = new Map([...forumBuilds, ...poolBuilds].map((build) => [normalizeName(build.name), build]));
  fields.dpsPool = fields.dpsPool.map((weapon) => {
    const build = emojisByName.get(normalizeName(weapon.label));
    return { ...weapon, emojiName: build?.emojiName || null, emojiId: build?.emojiId || null, buildUrl: build?.buildUrl || weapon.buildUrl || null };
  });
  const event = await events.createEventFromFields(context.interaction, {
    creatorId: input.actorId,
    title: fields.title,
    description: fields.description,
    location: fields.location,
    scheduledTime: fields.scheduledTime,
    tankSlots: fields.counts.tank,
    healerSlots: fields.counts.healer,
    supportSlots: fields.counts.support,
    dpsSlots: fields.counts.dps,
    contentType: fields.contentType,
    audience: fields.audience,
    postChannelId: publication.channelId,
    messageContent: publication.content,
    allowedMentions: publication.allowedMentions
  });
  eventsRepo.createCustomEventMeta({
    eventId: event.id,
    eventDay: fields.scheduledTime.split(' ')[0],
    timeRange: fields.scheduledTime.split(' ').slice(1).join(' '),
    lootRules: fields.lootRules,
    consumables: fields.consumables,
    mountRequirement: fields.mount,
    slots: fields.slots.filter((slot) => slot.role !== 'dps' || fields.dpsPolicy === 'role_free').map((slot) => ({
      role: slot.role,
      index: slot.index,
      value: slot.weapon ? slotLabel(slot, fields) : '',
      buildKey: slot.weapon?.itemId || null,
      buildUrl: slot.buildUrl || null
    })),
    dpsPool: fields.dpsPool,
    dpsPolicy: fields.dpsPolicy
  });
  if (['sheet_limited', 'weapon_declared'].includes(fields.dpsPolicy)) {
    eventsRepo.createVisualEventBuildMeta({
      eventId: event.id,
      buildsChannelId: ids.channels.outpostBuilds,
      buildsChannelName: null,
      slots: fields.slots.map((slot) => ({
        role: slot.role,
        index: slot.index,
        value: slot.weapon ? slotLabel(slot, fields) : '',
        buildKey: slot.weapon?.itemId || null,
        buildUrl: slot.buildUrl || null
      })),
      compositionMode: fields.dpsPolicy,
      rulesSnapshot: await compositionRules.loadSnapshot(fields.contentType),
      sheetUrl: compositionRules.COMPOSITION_SHEET_URL
    });
  }
  await events.syncEventPublication(client, event.id, publication);
  return {
    event: eventsRepo.getEvent(event.id),
    message: `${event.event_code} criado com ${fields.slots.length} vagas e publicado no Discord.`
  };
}

function lastConfiguration(actorId) {
  const previous = eventsRepo.getLastCustomEventConfiguration(actorId);
  if (!previous) return null;
  const settings = slotBased.get(previous.id);
  const requirement = String(previous.description || '').match(/Requisitos:\s*T(\d)\.(\d)\s*·\s*([^|·]+)(?:\s*·\s*(\d+) IP mínimo)?/i);
  return {
    contentType: previous.content_type,
    title: previous.title,
    description: String(previous.description || '').split(/\s*\|\s*Requisitos:/i)[0],
    location: previous.location,
    scheduledTime: settings?.wait_minutes ? null : previous.scheduled_time,
    departure: settings?.wait_minutes ? 'quick' : 'scheduled',
    waitMinutes: settings?.wait_minutes,
    audience: previous.audience,
    lootRules: previous.loot_rules,
    consumables: previous.consumables,
    mount: previous.mount_requirement,
    dpsPolicy: settings ? 'by_slot' : previous.dps_policy || 'caller',
    tier: Number(requirement?.[1] || 8),
    enchantment: Number(requirement?.[2] || 1),
    quality: clean(requirement?.[3], 30) || 'Excelente',
    itemPower: Number(requirement?.[4] || 1300),
    counts: {
      tank: Number(previous.tank_slots || 0),
      healer: Number(previous.healer_slots || 0),
      support: Number(previous.support_slots || 0),
      dps: Number(previous.dps_slots || 0)
    },
    slots: previous.slots.map((slot) => ({
      role: slot.role,
      index: slot.slot_index,
      itemId: findWeapon(slot.build_key) ? slot.build_key : null,
      buildUrl: slot.build_url || '',
      note: ''
    })),
    dpsPool: previous.dpsPool?.length ? previous.dpsPool.map((weapon) => ({
      weaponKey: weapon.weapon_key,
      maxQuantity: weapon.max_quantity,
      mandatory: Boolean(weapon.mandatory),
      enabled: true
    })) : cloneDefaultDpsWeaponPool()
  };
}

function normalizeName(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function pingContentBootstrap(actorId) {
  return {
    catalog: families,
    roleRules,
    defaultDpsPool: cloneDefaultDpsWeaponPool(),
    eventTypes,
    lastConfiguration: lastConfiguration(actorId),
    savedConfigurations: eventsRepo.listAllSavedEventConfigurations(actorId).map(eventTemplates.viewTemplate),
    favorites: eventsRepo.listFavoriteEventTemplates(actorId)
      .filter((template) => eventTemplates.canUseExpress(template)).map(eventTemplates.viewTemplate),
    limits: { maxSlots: MAX_SLOTS }
  };
}

function savePublishedConfiguration(actorId, eventId, name) {
  const event = eventsRepo.getEvent(Number(eventId));
  if (!event || String(event.creator_id) !== String(actorId)) throw actionError('Evento não disponível para salvar.', 404);
  const kind = eventsRepo.getCustomEventMeta(event.id) ? 'custom'
    : eventsRepo.getRaidAvalonEventMeta(event.id) ? 'raid'
    : eventsRepo.getWorldBossEventMeta(event.id) ? 'world' : 'common';
  const saved = eventsRepo.saveEventConfiguration({
    creatorId: actorId, eventId: event.id, kind, contentType: event.content_type, name
  });
  return { ...saved, ...eventTemplates.viewTemplate(saved) };
}

function updatePublishedConfiguration(actorId, templateId, revision, input, duplicate) {
  return eventTemplates.viewTemplate(eventTemplates.editTemplate({ creatorId: actorId, templateId, revision, input, duplicate }));
}

async function publishExpressEvent(client, input) {
  const { guild, member, interaction } = await actorContext(client, input.actorId, true);
  if (!canAccessPingContent(guild, member)) throw actionError('Você não tem permissão para criar eventos.', 403);
  const templateId = Number(input.templateId);
  if (!Number.isSafeInteger(templateId) || templateId <= 0) throw actionError('Modelo inválido.');
  const scheduledTime = express.normalizeSchedule(input.date, input.time, undefined, { allowPast: true });
  const requestId = express.favoriteRequestId(interaction.guildId, input.actorId, templateId, scheduledTime);
  const existing = eventsRepo.getEventCreationRequest(requestId, input.actorId, interaction.guildId);
  let event;
  if (existing) {
    event = await events.recoverQuickEventPublication(interaction, existing);
  } else {
    if (input.check) throw actionError('Esta publicação não foi encontrada.', 404);
    if (parseAlbionEventTime(scheduledTime) <= new Date()) throw actionError('Escolha um horário UTC futuro.');
    const config = express.readFavorite(input.actorId, templateId, input.revision);
    const counts = Object.fromEntries(ROLES.map((role) => {
      const value = input[role];
      if (typeof value !== 'string' || !/^\d{1,2}$/.test(value)) throw actionError('Informe uma quantidade inteira para cada função.');
      return [role, Number(value)];
    }));
    const draft = await express.prepareVisualDraft({
      guild, guildId: interaction.guildId, creatorId: input.actorId, config, description: input.description, counts
    });
    draft.scheduledTime = scheduledTime;
    event = await events.createVisualEventFromDraft(interaction, draft, requestId, { id: templateId, edit_revision: input.revision });
  }
  return {
    code: event.event_code,
    published: Boolean(event.message_id),
    matchesPreview: ROLES.every((role) => Number(input[role]) === event[`${role}_slots`])
      && String(input.description ?? '').replace(/\s+/g, ' ').trim() === String(event.description ?? '')
      && matchesTemplateDetails(event, input.actorId, templateId),
    url: event.message_id ? `https://discord.com/channels/${interaction.guildId}/${event.message_channel_id}/${event.message_id}` : null
  };
}

async function manageEventSeries(client, actorId, action, input) {
  const { guild, member, interaction } = await actorContext(client, actorId, true);
  if (!canAccessPingContent(guild, member)) throw actionError('Você não tem permissão para gerenciar séries.', 403);
  const ctx = { actorId, guildId: interaction.guildId, member };
  if (action === 'list') return series.list(ctx);
  if (action === 'get') return series.get(ctx, input.id);
  if (action === 'create') return series.create(ctx, input);
  if (action === 'edit') return series.editRule(ctx, input.id, input.revision ?? null, input);
  if (action === 'confirm' || action === 'suspend') {
    return series.setState(ctx, input.id, input.revision ?? null, action === 'confirm' ? 'active' : 'suspended');
  }
  if (action === 'occurrence' || action === 'cancel') {
    return series.editOccurrence(ctx, input.id, input.revision ?? null, input.occurrenceId, { ...input, cancel: action === 'cancel' });
  }
  throw actionError('Ação de recorrência inválida.');
}

function matchesTemplateDetails(event, actorId, templateId) {
  const model = eventsRepo.getSavedEventTemplate(actorId, templateId);
  return Boolean(model && event.title === model.title && event.location === model.location && event.content_type === model.content_type);
}

function deletePublishedConfiguration(actorId, templateId, revision) {
  eventTemplates.requireTemplate(actorId, templateId);
  eventsRepo.deleteSavedEventConfiguration(actorId, templateId, revision);
  return { deleted: true };
}

module.exports = {
  canAccessPingContent, createStaffVisualEvent, deletePublishedConfiguration, pingContentBootstrap, savePublishedConfiguration,
  updatePublishedConfiguration, publishExpressEvent, manageEventSeries, validateVisualEventInput
};
