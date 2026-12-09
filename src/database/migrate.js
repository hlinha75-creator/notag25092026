const { getDatabase, transaction } = require('./connection');
const { backupDatabase } = require('./backup');

const historical = require('./migrations/through88');
const recent = require('./migrations/from90');
const guildGroupPresets = require('./migrations/guildGroupPresets');
const migrations = [...historical, ...recent, guildGroupPresets];

function getAppliedVersions(db) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)');
  return new Set(db.prepare('SELECT version FROM schema_migrations').all().map((row) => row.version));
}

function migrate() {
  const db = getDatabase();
  const applied = getAppliedVersions(db);
  const pending = migrations.filter((migration) => !applied.has(migration.version));

  if (pending.length > 0) {
    backupDatabase('before_migration');
  }

  const runMigration = transaction((migration) => {
    migration.up(db);
    db.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)').run(migration.version, migration.name);
  });

  for (const migration of pending) {
    if (!migration.foreignKeysOff) {
      runMigration(migration);
      continue;
    }

    db.pragma('foreign_keys = OFF');
    try {
      runMigration(migration);
    } finally {
      db.pragma('foreign_keys = ON');
    }
  }
}

module.exports = {
  migrate
};
