module.exports = [
  {
    version: 90,
    name: 'guild_removal_campaigns',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS guild_removal_campaigns (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          guild_id TEXT NOT NULL,
          snapshot_id INTEGER NOT NULL,
          channel_id TEXT,
          message_ids_json TEXT NOT NULL DEFAULT '[]',
          created_by TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'publishing',
          execute_at TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          completed_at TEXT,
          attempts INTEGER NOT NULL DEFAULT 0,
          result_json TEXT,
          last_error TEXT
        );

        CREATE TABLE IF NOT EXISTS guild_removal_candidates (
          campaign_id INTEGER NOT NULL,
          discord_id TEXT NOT NULL,
          discord_name TEXT,
          albion_name TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'scheduled',
          appeal_albion_name TEXT,
          appeal_reason TEXT,
          appealed_at TEXT,
          result_detail TEXT,
          processed_at TEXT,
          PRIMARY KEY (campaign_id, discord_id),
          FOREIGN KEY (campaign_id) REFERENCES guild_removal_campaigns(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_guild_removal_campaigns_due
          ON guild_removal_campaigns (status, execute_at);

        CREATE UNIQUE INDEX IF NOT EXISTS idx_guild_removal_campaigns_one_active
          ON guild_removal_campaigns (guild_id)
          WHERE status IN ('publishing', 'scheduled', 'running');

        CREATE INDEX IF NOT EXISTS idx_guild_removal_candidates_status
          ON guild_removal_candidates (campaign_id, status);
      `);
    }
  },
  {
    version: 91,
    name: 'balance_issue_reports',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS balance_issue_reports (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id TEXT NOT NULL,
          issue_type TEXT NOT NULL CHECK (issue_type IN ('lost', 'gained')),
          reported_balance INTEGER NOT NULL,
          expected_balance INTEGER,
          details TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewing', 'resolved', 'dismissed')),
          reviewed_by TEXT,
          resolution_note TEXT,
          created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
          reviewed_at TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_balance_issue_reports_status
          ON balance_issue_reports (status, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_balance_issue_reports_user
          ON balance_issue_reports (user_id, created_at DESC);
      `);
    }
  },
  {
    version: 92,
    name: 'retire_900m_campaign_and_season_33_announcement',
    up(db) {
      db.prepare(`
        UPDATE campaigns
        SET status = 'closed',
            closed_at = COALESCE(closed_at, CURRENT_TIMESTAMP),
            updated_at = CURRENT_TIMESTAMP
        WHERE code = '900m'
      `).run();
    }
  },
  {
    version: 93,
    name: 'finance_ledger_idempotency',
    up(db) {
      db.exec(`
        ALTER TABLE balance_transactions ADD COLUMN idempotency_key TEXT;
        CREATE UNIQUE INDEX idx_balance_transactions_idempotency
          ON balance_transactions (idempotency_key) WHERE idempotency_key IS NOT NULL;
        CREATE TRIGGER require_balance_transaction_idempotency
          BEFORE INSERT ON balance_transactions
          WHEN NEW.idempotency_key IS NULL OR trim(NEW.idempotency_key) = ''
          BEGIN SELECT RAISE(ABORT, 'Lancamento financeiro sem chave de idempotencia'); END;
      `);
    }
  },
  {
    version: 94,
    name: 'quick_event_publication',
    up(db) {
      db.exec(`
        CREATE TABLE event_creation_requests (
          request_id TEXT PRIMARY KEY NOT NULL,
          event_id INTEGER NOT NULL UNIQUE REFERENCES events(id) ON DELETE CASCADE,
          guild_id TEXT NOT NULL
        );
      `);
    }
  },
  {
    version: 95,
    name: 'event_template_favorite_time',
    up(db) {
      db.exec('ALTER TABLE event_templates ADD COLUMN favorite_time_utc TEXT');
    }
  },
  {
    version: 96,
    name: 'event_and_template_edit_revisions',
    up(db) {
      db.exec(`
        ALTER TABLE event_templates ADD COLUMN edit_revision INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE events ADD COLUMN edit_revision INTEGER NOT NULL DEFAULT 1;
        CREATE TRIGGER increment_event_edit_revision AFTER UPDATE OF
          title, description, location, scheduled_time, tank_slots, healer_slots, support_slots, dps_slots, content_type, audience ON events
        WHEN OLD.title IS NOT NEW.title OR OLD.description IS NOT NEW.description OR OLD.location IS NOT NEW.location
          OR OLD.scheduled_time IS NOT NEW.scheduled_time OR OLD.tank_slots IS NOT NEW.tank_slots
          OR OLD.healer_slots IS NOT NEW.healer_slots OR OLD.support_slots IS NOT NEW.support_slots
          OR OLD.dps_slots IS NOT NEW.dps_slots OR OLD.content_type IS NOT NEW.content_type OR OLD.audience IS NOT NEW.audience
        BEGIN UPDATE events SET edit_revision = OLD.edit_revision + 1 WHERE id = NEW.id; END;
      `);
    }
  },
  {
    version: 97,
    name: 'recurring_event_series',
    up(db) {
      db.exec(`
        CREATE TABLE event_series (
          id INTEGER PRIMARY KEY,
          guild_id TEXT NOT NULL,
          creator_id TEXT NOT NULL,
          template_id INTEGER NOT NULL,
          template_name TEXT NOT NULL,
          snapshot_json TEXT NOT NULL,
          rule_json TEXT NOT NULL,
          request_key TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','suspended')),
          revision INTEGER NOT NULL DEFAULT 1,
          UNIQUE (guild_id, creator_id, request_key)
        );
        CREATE TABLE event_occurrences (
          id INTEGER PRIMARY KEY,
          series_id INTEGER NOT NULL REFERENCES event_series(id),
          original_at TEXT NOT NULL,
          scheduled_at TEXT NOT NULL,
          request_id TEXT NOT NULL,
          state TEXT NOT NULL DEFAULT 'planned' CHECK (state IN ('planned','excluded','cancelled')),
          is_exception INTEGER NOT NULL DEFAULT 0,
          needs_confirmation INTEGER NOT NULL DEFAULT 0,
          description TEXT,
          attempts INTEGER NOT NULL DEFAULT 0,
          next_attempt_at TEXT,
          last_failure TEXT,
          UNIQUE (series_id, original_at)
        );
        CREATE UNIQUE INDEX idx_event_occurrences_one_planned
          ON event_occurrences(request_id) WHERE state = 'planned';
        CREATE INDEX idx_event_occurrences_due ON event_occurrences(state, scheduled_at);
      `);
    }
  },
  {
    version: 98,
    name: 'custom_event_build_image',
    up(db) {
      db.exec('ALTER TABLE custom_events ADD COLUMN build_image_url TEXT');
    }
  },
  {
    version: 99,
    name: 'personalized_event_catalog',
    up(db) {
      db.exec(`
        CREATE TABLE personalized_weapons (
          id INTEGER PRIMARY KEY,
          guild_id TEXT NOT NULL,
          name TEXT NOT NULL,
          name_key TEXT NOT NULL,
          emoji_id TEXT,
          image_url TEXT,
          UNIQUE (guild_id, name_key)
        );
        CREATE TABLE personalized_templates (
          id INTEGER PRIMARY KEY,
          guild_id TEXT NOT NULL,
          name TEXT NOT NULL,
          name_key TEXT NOT NULL,
          weapons_json TEXT NOT NULL,
          UNIQUE (guild_id, name_key)
        );
      `);
    }
  },
  {
    version: 100,
    name: 'personalized_catalog_completion',
    up(db) {
      db.exec(`
        ALTER TABLE personalized_weapons ADD COLUMN emoji_name TEXT;
        ALTER TABLE personalized_templates ADD COLUMN edit_revision INTEGER NOT NULL DEFAULT 0;
        CREATE TABLE personalized_drafts (
          id TEXT PRIMARY KEY,
          owner_id TEXT NOT NULL,
          guild_id TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          expires_at TEXT NOT NULL
        );
        CREATE INDEX idx_personalized_drafts_expires ON personalized_drafts(expires_at);
      `);
    }
  },
  {
    version: 101,
    name: 'slot_based_events',
    up(db) {
      db.exec(`
        CREATE TABLE slot_based_events (
          event_id INTEGER PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
          wait_minutes INTEGER,
          deadline_at INTEGER,
          closed_reason TEXT,
          manually_reopened INTEGER NOT NULL DEFAULT 0,
          pending_refresh INTEGER NOT NULL DEFAULT 0
        );
      `);
    }
  },
  {
    version: 102,
    name: 'weapon_emoji_links',
    up(db) {
      db.exec(`
        CREATE TABLE weapon_emoji_links (
          item_id TEXT PRIMARY KEY,
          emoji_id TEXT UNIQUE,
          revision INTEGER NOT NULL,
          edited_by TEXT NOT NULL,
          edited_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
        CREATE TABLE weapon_emoji_panel (
          guild_id TEXT PRIMARY KEY,
          channel_id TEXT NOT NULL,
          message_id TEXT
        );
      `);
    }
  }
];
