const { createHash } = require('node:crypto');
const repo = require('./events.repository');
const models = require('./eventTemplates.service');
const wizard = require('./customEventWizard.service');
const groupWizard = require('./groupDungeonWizard.service');
const compositionRules = require('./compositionRules');
const { parseAlbionEventTime } = require('./eventReminders.service');

function normalizeSchedule(date, time, now = new Date(), { allowPast = false } = {}) {
  if (!/^\d{2}\/\d{2}\/\d{4}$/.test(date) || !/^\d{1,2}:\d{2}$/.test(time)) {
    throw new Error('Use DD/MM/AAAA para a data e HH:mm para o horário UTC.');
  }
  const scheduledTime = wizard.normalizeCtaDateTime(`${date} ${time} UTC`, now);
  if (!allowPast && parseAlbionEventTime(scheduledTime) <= now) throw new Error('Escolha um horário UTC futuro.');
  return scheduledTime;
}

function favoriteRequestId(guildId, creatorId, templateId, scheduledTime) {
  const key = JSON.stringify([guildId, creatorId, templateId, scheduledTime]);
  return `fav-${createHash('sha256').update(key).digest('hex').slice(0, 24)}`;
}

async function prepareVisualDraft({ guild, guildId, creatorId, config, description = config.description, counts }) {
  const composition = models.roles.map((role) => counts?.[role] ?? config[`${role}_slots`]);
  if (composition.some((count) => !Number.isSafeInteger(count) || count < 0)
    || composition.reduce((total, count) => total + count, 0) > 20) {
    throw new Error('Informe de 1 a 20 vagas no total, com quantidades inteiras.');
  }
  if (String(description ?? '').length > 1000) throw new Error('Os requisitos aceitam até 1.000 caracteres.');
  const draft = wizard.createDraft({
    creatorId, contentType: config.content_type, title: config.title,
    location: config.location, description, composition: composition.join(','), template: config
  }, { scheduleLater: true });
  const forum = await guild.channels.fetch(draft.buildsChannelId);
  if (!groupWizard.isBuildForum(forum) || forum.guildId !== guildId) {
    throw new Error('O fórum da configuração não está disponível neste servidor.');
  }
  draft.rulesSnapshot = await compositionRules.loadSnapshot(draft.contentType);
  if (draft.compositionMode === 'predefined') {
    if (draft.slotDefinitions.some((slot) => !slot.buildKey || !slot.value)) {
      throw new Error('Defina as armas das novas vagas no fluxo completo.');
    }
    if (compositionRules.validateSlots(draft.slotDefinitions, draft.rulesSnapshot).length) {
      throw new Error('A composição salva precisa ser revisada para atender às regras atuais.');
    }
  }
  return draft;
}

function readFavorite(creatorId, templateId, revision) {
  const template = models.requireTemplate(creatorId, templateId);
  const current = repo.assertEventTemplateRevision(creatorId, template.id, revision);
  const config = repo.parseSavedEventTemplate(current);
  if (!current.favorite_time_utc || !models.canUseExpress(current, config)) {
    throw Object.assign(new Error('O modelo não está disponível para criação expressa.'), { statusCode: 409 });
  }
  return config;
}

module.exports = { favoriteRequestId, normalizeSchedule, prepareVisualDraft, readFavorite };
