const { getDatabase } = require('../../database/connection');

const MAX_SLOTS = 25;

function nameKey(name) {
  return name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

function saveWeapon(guildId, name, emojiId, imageUrl) {
  const result = getDatabase().prepare(`
    INSERT INTO personalized_weapons (guild_id, name, name_key, emoji_id, image_url)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(guild_id, name_key) DO NOTHING
  `).run(guildId, name, nameKey(name), emojiId, imageUrl);
  if (!result.changes) throw new Error('Já existe uma arma com esse nome no catálogo.');
}

function listWeapons(guildId) {
  return getDatabase().prepare('SELECT * FROM personalized_weapons WHERE guild_id = ? ORDER BY name_key, id').all(guildId);
}

function saveTemplate(guildId, name, weapons) {
  if (!weapons.length || weapons.length > MAX_SLOTS) throw new Error('Selecione de 1 a 25 vagas.');
  const result = getDatabase().prepare(`
    INSERT INTO personalized_templates (guild_id, name, name_key, weapons_json)
    VALUES (?, ?, ?, ?) ON CONFLICT(guild_id, name_key) DO NOTHING
  `).run(guildId, name, nameKey(name), JSON.stringify(weapons.map((weapon) => weapon.id)));
  if (!result.changes) throw new Error('Já existe um template com esse nome.');
}

function listTemplates(guildId) {
  return getDatabase().prepare('SELECT id, name FROM personalized_templates WHERE guild_id = ? ORDER BY name_key, id').all(guildId);
}

function getTemplateWeapons(guildId, templateId) {
  const template = getDatabase().prepare('SELECT weapons_json FROM personalized_templates WHERE guild_id = ? AND id = ?')
    .get(guildId, Number(templateId));
  if (!template) throw new Error('Template não encontrado.');
  const byId = new Map(listWeapons(guildId).map((weapon) => [weapon.id, weapon]));
  return JSON.parse(template.weapons_json).map((id) => {
    const weapon = byId.get(id);
    if (!weapon) throw new Error('O template contém uma arma ausente no catálogo.');
    return weapon;
  });
}

function imageUrl(value) {
  const input = value.trim();
  if (!input) return null;
  try {
    const url = new URL(input);
    if (url.protocol === 'https:' && !url.username && !url.password && !/[<>\s]/u.test(input) && url.href.length <= 400) {
      return url.href.replaceAll('(', '%28').replaceAll(')', '%29');
    }
  } catch {
    // The form can be corrected and submitted again.
  }
  throw new Error('Informe um link HTTPS válido para a imagem.');
}

function scheduledTime(value, now = Date.now()) {
  const match = value.trim().match(/^(?:em\s+)?(\d{1,5})(?:\s*(min(?:utos?)?|m|h(?:oras?)?))?(?:\s*(\d{1,2})\s*(?:min(?:utos?)?|m))?$/iu);
  const isHours = match?.[2]?.toLowerCase().startsWith('h');
  const minutes = Number(match?.[1]) * (isHours ? 60 : 1) + Number(match?.[3] || 0);
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > 10080 || (match[3] && !isHours)) {
    throw new Error('Informe um tempo de saída de 1 minuto a 7 dias. Exemplos: 30, 45 min ou 1h 30m.');
  }
  const date = new Date(now + minutes * 60_000);
  const [day, time] = date.toISOString().split('T');
  return `${day.split('-').reverse().join('/')} ${time.slice(0, 8)} UTC`;
}

function escapeLabel(value) {
  return String(value).replace(/[\\`*_~|\[\]<>#]/g, '\\$&');
}

module.exports = { MAX_SLOTS, escapeLabel, getTemplateWeapons, imageUrl, listTemplates, listWeapons, nameKey, saveTemplate, saveWeapon, scheduledTime };
