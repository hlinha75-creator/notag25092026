module.exports = {
  version: 98,
  name: 'guild_group_presets',
  up(db) {
    db.exec(`
      CREATE TABLE guild_group_presets (
        guild_id TEXT NOT NULL, preset_key TEXT NOT NULL, name TEXT NOT NULL COLLATE NOCASE,
        slots_json TEXT NOT NULL, revision INTEGER NOT NULL,
        PRIMARY KEY(guild_id, preset_key), UNIQUE(guild_id, name)
      );
      CREATE TABLE guild_weapon_icons (
        guild_id TEXT NOT NULL, weapon_key TEXT NOT NULL, emoji_id TEXT NOT NULL,
        PRIMARY KEY(guild_id, weapon_key)
      );
    `);
  }
};
