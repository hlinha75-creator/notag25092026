const repo = require('./events.repository');
const eventTypes = require('./eventTypes');
const modes = require('./weaponSelectionModes');

const roles = ['tank', 'healer', 'support', 'dps'];

function compatible(config, contentType) {
  if (!config || config.content_type !== contentType || config.audience !== 'public'
    || !config.title || !config.location || !config.builds_channel_id
    || !Array.isArray(config.slots) || !Object.hasOwn(modes.modes, config.composition_mode)) return false;
  const counts = roles.map((role) => config[`${role}_slots`]);
  const total = counts.reduce((sum, count) => sum + count, 0);
  if (!counts.every((count) => Number.isSafeInteger(count) && count >= 0) || total < 1 || total > 20) return false;
  return config.composition_mode !== 'predefined' || counts.every((count, index) => (
    Array.from({ length: count }, (_, slotIndex) => slotIndex + 1).every((position) => config.slots.some((slot) => (
      slot.role === roles[index] && slot.slot_index === position && slot.build_key && slot.slot_label
    )))
  ));
}

function canUseExpress(template, config = repo.parseSavedEventTemplate(template)) {
  return template?.kind === 'common' && eventTypes.creationKindFor(template.content_type) === 'common'
    && eventTypes.usesVisualComposition(template.content_type) && compatible(config, template.content_type);
}

function templateError(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

function requireTemplate(creatorId, templateId) {
  const template = repo.getSavedEventTemplate(creatorId, templateId);
  if (!template) throw templateError('Modelo não encontrado.', 404);
  return template;
}

function editTemplate({ creatorId, templateId, revision, input, duplicate = false }) {
  requireTemplate(creatorId, templateId);
  const template = repo.assertEventTemplateRevision(creatorId, templateId, revision);
  const name = repo.normalizeEventTemplateName(input.name);
  const title = String(input.title ?? template.title).trim();
  const location = String(input.location ?? template.location ?? '').trim();
  const description = String(input.description ?? template.requirements ?? '').trim();
  const favoriteTime = String(input.favoriteTime ?? (duplicate ? '' : template.favorite_time_utc) ?? '').trim();
  if (!name || !title || title.length > 100 || location.length > 100 || description.length > 1000) {
    throw templateError('Confira o nome, o título, o local e os requisitos do modelo.');
  }
  if (favoriteTime && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(favoriteTime)) {
    throw templateError('Informe a hora favorita em UTC no formato HH:mm.');
  }
  const config = repo.parseSavedEventTemplate(template);
  if (!config) throw templateError('O modelo tem uma configuração inválida.');
  const { template_id, template_name, ...snapshot } = config;
  // Legacy templates may store their details only in the columns.
  const updated = { ...snapshot, title, location, description };
  if (favoriteTime && !canUseExpress(template, updated)) {
    throw templateError('O atalho exige um evento público com composição visual completa e local definido.');
  }
  return repo.writeSavedEventTemplate(template, {
    name, title, location, requirements: description,
    config_json: JSON.stringify(updated), favorite_time_utc: favoriteTime || null
  }, duplicate);
}

function viewTemplate(template) {
  const configuration = repo.parseSavedEventTemplate(template);
  return {
    id: template.id, name: template.name, contentType: template.content_type,
    title: template.title, location: template.location, description: template.requirements,
    revision: template.edit_revision,
    favoriteTime: template.favorite_time_utc, expressCompatible: canUseExpress(template, configuration),
    configuration
  };
}

module.exports = { roles, compatible, canUseExpress, requireTemplate, editTemplate, viewTemplate };
