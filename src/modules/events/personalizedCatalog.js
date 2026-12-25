const { getDatabase } = require('../../database/connection');

const MAX_SLOTS = 25;
const roles = ['tank', 'healer', 'support', 'dps'];

function nameKey(name) {
  return String(name || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

function compactName(name) {
  return nameKey(name).replace(/\s+/g, '');
}

function cleanName(value, maxLength = 60) {
  const name = String(value || '').replace(/\s+/g, ' ').trim().slice(0, maxLength);
  if (!name) throw new Error('Informe um nome.');
  return name;
}

function normalizeRole(value) {
  const role = String(value || 'dps').toLowerCase();
  if (!roles.includes(role)) throw new Error('Escolha Tank, Healer, Suporte ou DPS.');
  return role;
}

function saveWeapon(guildId, name, emojiId, imageUrl, emojiName = null) {
  const clean = cleanName(name, 40);
  const result = getDatabase().prepare(`
    INSERT INTO personalized_weapons (guild_id, name, name_key, emoji_id, image_url, emoji_name)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(guild_id, name_key) DO NOTHING
  `).run(guildId, clean, nameKey(clean), emojiId || null, imageUrl || null, emojiName || null);
  if (!result.changes) throw new Error('Já existe uma arma com esse nome no catálogo. Edite a arma existente.');
  return getWeapon(guildId, result.lastInsertRowid);
}

function getWeapon(guildId, weaponId) {
  return getDatabase().prepare('SELECT * FROM personalized_weapons WHERE guild_id = ? AND id = ?')
    .get(String(guildId), Number(weaponId));
}

function listWeapons(guildId) {
  return getDatabase().prepare('SELECT * FROM personalized_weapons WHERE guild_id = ? ORDER BY name_key, id').all(guildId);
}

function updateWeapon(guildId, weaponId, changes) {
  const current = getWeapon(guildId, weaponId);
  if (!current) throw new Error('Arma não encontrada.');
  const name = cleanName(changes.name ?? current.name, 40);
  const emojiId = Object.hasOwn(changes, 'emojiId') ? changes.emojiId : current.emoji_id;
  const emojiName = Object.hasOwn(changes, 'emojiName') ? changes.emojiName : current.emoji_name;
  try {
    getDatabase().prepare(`
      UPDATE personalized_weapons
      SET name = ?, name_key = ?, emoji_id = ?, emoji_name = ?, image_url = ?
      WHERE guild_id = ? AND id = ?
    `).run(
      name, nameKey(name), emojiId, emojiName,
      changes.imageUrl === undefined ? current.image_url : changes.imageUrl,
      String(guildId), Number(weaponId)
    );
  } catch (error) {
    if (String(error.code || '').startsWith('SQLITE_CONSTRAINT')) throw new Error('Já existe uma arma com esse nome.');
    throw error;
  }
  return getWeapon(guildId, weaponId);
}

function templatesUsingWeapon(guildId, weaponId) {
  return listTemplates(guildId).filter((template) => getTemplateSlots(guildId, template.id)
    .some((slot) => slot.weapon.id === Number(weaponId)));
}

function deleteWeapon(guildId, weaponId) {
  const dependencies = templatesUsingWeapon(guildId, weaponId);
  if (dependencies.length) {
    throw new Error(`Essa arma ainda é usada por: ${dependencies.map(({ name }) => name).join(', ')}.`);
  }
  const result = getDatabase().prepare('DELETE FROM personalized_weapons WHERE guild_id = ? AND id = ?')
    .run(String(guildId), Number(weaponId));
  if (!result.changes) throw new Error('Arma não encontrada.');
}

function serializeSlots(slots) {
  if (!Array.isArray(slots) || !slots.length || slots.length > MAX_SLOTS) {
    throw new Error('Selecione de 1 a 25 vagas.');
  }
  return JSON.stringify(slots.map((slot) => ({
    weaponId: Number(slot.weapon?.id ?? slot.id ?? slot.weaponId),
    role: normalizeRole(slot.role)
  })));
}

function saveTemplate(guildId, name, slots) {
  const clean = cleanName(name);
  const result = getDatabase().prepare(`
    INSERT INTO personalized_templates (guild_id, name, name_key, weapons_json)
    VALUES (?, ?, ?, ?) ON CONFLICT(guild_id, name_key) DO NOTHING
  `).run(guildId, clean, nameKey(clean), serializeSlots(slots));
  if (!result.changes) throw new Error('Já existe um template com esse nome.');
  return getTemplate(guildId, result.lastInsertRowid);
}

function getTemplate(guildId, templateId) {
  return getDatabase().prepare('SELECT * FROM personalized_templates WHERE guild_id = ? AND id = ?')
    .get(String(guildId), Number(templateId));
}

function listTemplates(guildId) {
  return getDatabase().prepare('SELECT * FROM personalized_templates WHERE guild_id = ? ORDER BY name_key, id').all(guildId);
}

function parseSlotReferences(template) {
  let raw;
  try {
    raw = JSON.parse(template.weapons_json || '[]');
  } catch {
    throw new Error(`O template ${template.name} está corrompido.`);
  }
  return raw.map((entry) => typeof entry === 'number'
    ? { weaponId: entry, role: 'dps' }
    : { weaponId: Number(entry.weaponId ?? entry.id), role: normalizeRole(entry.role) });
}

function getTemplateSlots(guildId, templateId) {
  const template = getTemplate(guildId, templateId);
  if (!template) throw new Error('Template não encontrado.');
  const byId = new Map(listWeapons(guildId).map((weapon) => [weapon.id, weapon]));
  return parseSlotReferences(template).map((entry) => {
    const weapon = byId.get(entry.weaponId);
    if (!weapon) throw new Error(`O template ${template.name} contém uma arma ausente do catálogo.`);
    return { role: entry.role, weapon };
  });
}

function getTemplateWeapons(guildId, templateId) {
  return getTemplateSlots(guildId, templateId).map(({ role, weapon }) => ({ ...weapon, role }));
}

function updateTemplate(guildId, templateId, { name, slots, expectedRevision }) {
  const template = getTemplate(guildId, templateId);
  if (!template) throw new Error('Template não encontrado.');
  const clean = cleanName(name ?? template.name);
  let result;
  try {
    result = getDatabase().prepare(`
      UPDATE personalized_templates
      SET name = ?, name_key = ?, weapons_json = ?, edit_revision = edit_revision + 1
      WHERE guild_id = ? AND id = ? AND edit_revision = ?
    `).run(clean, nameKey(clean), serializeSlots(slots), String(guildId), Number(templateId), Number(expectedRevision));
  } catch (error) {
    if (String(error.code || '').startsWith('SQLITE_CONSTRAINT')) throw new Error('Já existe um template com esse nome.');
    throw error;
  }
  if (!result.changes) throw new Error('O template foi alterado. Abra novamente antes de salvar.');
  return getTemplate(guildId, templateId);
}

function duplicateTemplate(guildId, templateId, name) {
  return saveTemplate(guildId, name, getTemplateSlots(guildId, templateId));
}

function deleteTemplate(guildId, templateId) {
  const result = getDatabase().prepare('DELETE FROM personalized_templates WHERE guild_id = ? AND id = ?')
    .run(String(guildId), Number(templateId));
  if (!result.changes) throw new Error('Template não encontrado.');
}

function saveDraft(draft, now = Date.now()) {
  const expiresAt = new Date(now + 4 * 60 * 60_000).toISOString();
  getDatabase().prepare(`
    INSERT INTO personalized_drafts (id, owner_id, guild_id, payload_json, expires_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET payload_json = excluded.payload_json, expires_at = excluded.expires_at
  `).run(String(draft.id), String(draft.owner), String(draft.guildId), JSON.stringify(draft), expiresAt);
  return draft;
}

function getDraft(id, owner, guildId, now = Date.now()) {
  const row = getDatabase().prepare(`
    SELECT * FROM personalized_drafts WHERE id = ? AND owner_id = ? AND guild_id = ?
  `).get(String(id), String(owner), String(guildId));
  if (!row) return null;
  if (Date.parse(row.expires_at) <= now) {
    deleteDraft(id, owner);
    return null;
  }
  try {
    return JSON.parse(row.payload_json);
  } catch {
    deleteDraft(id, owner);
    return null;
  }
}

function deleteDraft(id, owner) {
  getDatabase().prepare('DELETE FROM personalized_drafts WHERE id = ? AND owner_id = ?')
    .run(String(id), String(owner));
}

function cachedGuildEmojis(guild) {
  return [...(guild?.emojis?.cache?.values?.() || [])].filter((emoji) => emoji.available !== false);
}

async function guildEmojis(guild) {
  if (typeof guild?.emojis?.fetch === 'function') await guild.emojis.fetch().catch(() => null);
  return cachedGuildEmojis(guild);
}

function weaponEmojiCandidates(emojis, weapon, { allowShorterName = true } = {}) {
  const targets = [weapon.emoji_name, weapon.name, weapon.localizedName].map(compactName).filter(Boolean);
  const exact = emojis.filter((candidate) => targets.includes(compactName(candidate.name)));
  if (exact.length) return exact;
  return emojis.filter((candidate) => {
    const name = compactName(candidate.name);
    return targets.some((target) => target.length >= 4
      && (name.includes(target) || (allowShorterName && name && target.includes(name))));
  });
}

function weaponLink(itemId) {
  return getDatabase().prepare('SELECT * FROM weapon_emoji_links WHERE item_id = ?').get(itemId);
}

function catalogWeaponEmoji(emojis, weapon) {
  if (!weapon) return null;
  const link = weapon.itemId && weaponLink(weapon.itemId);
  if (link?.emoji_id) return emojis.find(e => e.id === link.emoji_id) || null;
  const names = [weapon.name, weapon.localizedName].map(compactName).filter(Boolean);
  const candidates = emojis.filter(e => {
    const name = compactName(e.name);
    if (weapon.itemId && /^T\d+_/i.test(e.name)) return e.name.toUpperCase().replace(/^T\d+_/, 'T4_') === weapon.itemId;
    return names.includes(name) || names.includes(name.replace(/^0/, ''));
  });
  if (candidates.length !== 1) return null;
  if (weapon.itemId && getDatabase().prepare('SELECT 1 FROM weapon_emoji_links WHERE emoji_id = ?').get(candidates[0].id)) return null;
  return candidates[0];
}

async function resolveWeaponEmoji(guild, weapon, { repair = true, emojis: providedEmojis = null } = {}) {
  const emojis = providedEmojis || await guildEmojis(guild);
  let emoji = weapon.emoji_id ? emojis.find((candidate) => candidate.id === weapon.emoji_id) : null;
  if (!emoji) {
    const candidates = weaponEmojiCandidates(emojis, weapon);
    if (candidates.length === 1) emoji = candidates[0];
  }
  if (emoji && repair && (emoji.id !== weapon.emoji_id || emoji.name !== weapon.emoji_name)) {
    updateWeapon(weapon.guild_id, weapon.id, { emojiId: emoji.id, emojiName: emoji.name });
  }
  return emoji || null;
}

function imageUrl(value) {
  const input = String(value || '').trim();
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
  const match = String(value || '').trim().match(/^(?:em\s+)?(\d{1,5})(?:\s*(min(?:utos?)?|m|h(?:oras?)?))?(?:\s*(\d{1,2})\s*(?:min(?:utos?)?|m))?$/iu);
  const isHours = match?.[2]?.toLowerCase().startsWith('h');
  const minutes = Number(match?.[1]) * (isHours ? 60 : 1) + Number(match?.[3] || 0);
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > 10080 || (match?.[3] && !isHours)) {
    throw new Error('Informe um tempo de saída de 1 minuto a 7 dias. Exemplos: 30, 45 min ou 1h 30m.');
  }
  const date = new Date(now + minutes * 60_000);
  const [day, time] = date.toISOString().split('T');
  return `${day.split('-').reverse().join('/')} ${time.slice(0, 8)} UTC`;
}

function escapeLabel(value) {
  return String(value).replace(/[\\`*_~|\[\]<>#]/g, '\\$&');
}

module.exports = {
  cachedGuildEmojis, catalogWeaponEmoji,
  weaponLink,
  MAX_SLOTS, compactName, deleteDraft, deleteTemplate, deleteWeapon, duplicateTemplate, escapeLabel,
  getDraft, getTemplate, getTemplateSlots, getTemplateWeapons, getWeapon, guildEmojis, imageUrl,
  listTemplates, listWeapons, nameKey, normalizeRole, resolveWeaponEmoji, roles, saveTemplate,
  saveDraft, saveWeapon, scheduledTime, templatesUsingWeapon, updateTemplate, updateWeapon,
  weaponEmojiCandidates
};
