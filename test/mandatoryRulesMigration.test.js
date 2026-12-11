const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'notag-mandatory-rules-migration-test-'));
const databasePath = path.join(tempRoot, 'mandatory-rules-migration.sqlite');

process.env.NODE_ENV = 'test';
process.env.DATABASE_PATH = databasePath;

const seed = new Database(databasePath);
seed.pragma('foreign_keys = ON');
seed.exec(`
  CREATE TABLE schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  -- campaigns predates schema version 80 and is used by the retirement migration.
  CREATE TABLE campaigns (
    code TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    closed_at TEXT,
    updated_at TEXT
  );

  -- Colunas editáveis de eventos já existiam na versão 80.
  CREATE TABLE events (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT,
    location TEXT,
    scheduled_time TEXT,
    tank_slots INTEGER NOT NULL DEFAULT 0,
    healer_slots INTEGER NOT NULL DEFAULT 0,
    support_slots INTEGER NOT NULL DEFAULT 0,
    dps_slots INTEGER NOT NULL DEFAULT 0,
    content_type TEXT NOT NULL DEFAULT 'other',
    audience TEXT NOT NULL DEFAULT 'public'
  );

  CREATE TABLE custom_events (
    event_id INTEGER PRIMARY KEY,
    event_day TEXT NOT NULL,
    time_range TEXT NOT NULL,
    loot_rules TEXT,
    consumables TEXT,
    mount_requirement TEXT,
    dps_policy TEXT NOT NULL DEFAULT 'caller'
  );

  -- Reproduz o esquema financeiro legado que já existia na versão 80.
  CREATE TABLE balance_transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL,
    user_id TEXT NOT NULL,
    amount INTEGER NOT NULL,
    before_balance INTEGER NOT NULL,
    after_balance INTEGER NOT NULL,
    reason TEXT NOT NULL,
    reference_type TEXT,
    reference_id TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE mandatory_rule_campaigns (
    rule_key TEXT PRIMARY KEY,
    guild_id TEXT NOT NULL,
    announcement_channel_id TEXT NOT NULL,
    announcement_message_id TEXT NOT NULL,
    help_voice_channel_id TEXT NOT NULL,
    member_role_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'waiting_voice',
    created_by TEXT NOT NULL,
    published_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    enforced_at TEXT,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (status IN ('waiting_voice', 'enforced'))
  );

  CREATE TABLE mandatory_rule_members (
    rule_key TEXT NOT NULL,
    user_id TEXT NOT NULL,
    had_member_role INTEGER NOT NULL DEFAULT 0,
    acknowledged_at TEXT,
    role_removed_at TEXT,
    role_restored_at TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (rule_key, user_id),
    FOREIGN KEY (rule_key) REFERENCES mandatory_rule_campaigns(rule_key) ON DELETE CASCADE
  );

  INSERT INTO mandatory_rule_campaigns (
    rule_key,
    guild_id,
    announcement_channel_id,
    announcement_message_id,
    help_voice_channel_id,
    member_role_id,
    created_by
  ) VALUES ('season-rules-v1', 'guild-1', 'channel-1', 'message-1', 'voice-1', 'role-1', 'staff-1');

  INSERT INTO mandatory_rule_members (rule_key, user_id, had_member_role)
  VALUES ('season-rules-v1', 'member-1', 1);
`);

const insertMigration = seed.prepare('INSERT INTO schema_migrations (version, name) VALUES (?, ?)');
for (let version = 1; version <= 80; version += 1) {
  insertMigration.run(version, `migration-${version}`);
}
seed.close();

const { getDatabase } = require('../src/database/connection');
const { migrate } = require('../src/database/migrate');

test.after(() => {
  getDatabase().close();
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

test('migração aceita confirmação informativa e preserva membros existentes', () => {
  migrate();
  const db = getDatabase();

  db.prepare(`
    UPDATE mandatory_rule_campaigns
    SET status = 'acknowledgement_only'
    WHERE rule_key = 'season-rules-v1'
  `).run();

  const campaign = db.prepare(`
    SELECT status FROM mandatory_rule_campaigns WHERE rule_key = 'season-rules-v1'
  `).get();
  const member = db.prepare(`
    SELECT user_id, had_member_role
    FROM mandatory_rule_members
    WHERE rule_key = 'season-rules-v1'
  `).get();

  assert.equal(campaign.status, 'acknowledgement_only');
  assert.deepEqual(member, { user_id: 'member-1', had_member_role: 1 });
  assert.deepEqual(db.pragma('foreign_key_check'), []);
  assert.equal(db.pragma('foreign_keys', { simple: true }), 1);
});
