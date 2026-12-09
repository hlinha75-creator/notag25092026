const { getDatabase } = require('../../database/connection');
const { sizes, presetSlots, weapons } = require('./groupPreset');
const { findWeapon } = require('./weaponCatalog');

const roles = { tank: 'Tank', healer: 'Healer', support: 'Suporte', dps: 'DPS' };

function list(guildId) {
  const models = new Map(sizes.map(key => [key, {
    key, name: key + ' membros', revision: 0,
    slots: presetSlots(key).map(({ buildKey, value, role }) => ({ buildKey, value, role }))
  }]));
  for (const row of getDatabase().prepare('SELECT * FROM guild_group_presets WHERE guild_id = ? ORDER BY rowid').all(guildId)) {
    models.set(row.preset_key, { key: row.preset_key, name: row.name, revision: row.revision, slots: JSON.parse(row.slots_json) });
  }
  return [...models.values()];
}

function validate(name, slots) {
  if (!name.trim() || name.length > 60) throw Error('Informe um nome de até 60 caracteres.');
  if (!slots.length || slots.length > 25) throw Error('A composição deve ter entre 1 e 25 vagas.');
  const seen = new Map();
  for (const slot of slots) {
    if (!findWeapon(slot.buildKey) || !Object.hasOwn(roles, slot.role) || !slot.value.trim() || slot.value.length > 48) {
      throw Error('Confira a arma, o nome e a função de cada vaga.');
    }
    const prior = seen.get(slot.buildKey);
    if (prior && (prior.role !== slot.role || prior.value !== slot.value)) throw Error('Vagas da mesma arma precisam ter o mesmo nome e função.');
    seen.set(slot.buildKey, slot);
  }
}

function save(guildId, model) {
  validate(model.name, model.slots);
  const db = getDatabase();
  db.transaction(() => {
    const models = list(guildId);
    const previous = models.find(m => m.key === model.key);
    if ((previous?.revision ?? 0) !== model.revision) throw Error('A composição mudou. Abra novamente para editar.');
    if (!previous && models.length >= 25) throw Error('O seletor do Discord comporta até 25 composições.');
    if (models.some(m => m.key !== model.key && m.name.toLowerCase() === model.name.toLowerCase())) throw Error('Escolha um nome diferente.');
    db.prepare(`INSERT INTO guild_group_presets VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(guild_id,preset_key) DO UPDATE SET name=excluded.name,slots_json=excluded.slots_json,revision=excluded.revision`)
      .run(guildId, model.key, model.name, JSON.stringify(model.slots), model.revision + 1);
  })();
}

function slotsFor(guildId, key, resolve) {
  const model = list(guildId).find(m => m.key === key);
  if (!model) throw Error('Composição indisponível.');
  const icons = new Map(getDatabase().prepare('SELECT weapon_key,emoji_id FROM guild_weapon_icons WHERE guild_id=?').all(guildId)
    .map(row => [row.weapon_key, row.emoji_id]));
  const counts = { tank: 0, healer: 0, support: 0, dps: 0 };
  return model.slots.map(({ buildKey, value, role }) => {
    const legacy = Object.values(weapons).find(w => w[2] === buildKey)?.[3];
    const emoji = resolve(legacy, findWeapon(buildKey), value, icons.get(buildKey));
    return { buildKey, value, role, index: ++counts[role], emojiId: emoji?.id, emojiName: emoji?.name };
  });
}

function setIcon(guildId, key, emojiId) {
  if (!findWeapon(key)) throw Error('Arma inválida.');
  const db = getDatabase();
  if (emojiId) db.prepare('INSERT OR REPLACE INTO guild_weapon_icons VALUES (?,?,?)').run(guildId, key, emojiId);
  else db.prepare('DELETE FROM guild_weapon_icons WHERE guild_id=? AND weapon_key=?').run(guildId, key);
}

module.exports = { list, save, validate, roles, slotsFor, setIcon };
