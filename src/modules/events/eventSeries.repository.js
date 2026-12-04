const { getDatabase } = require('../../database/connection');

function series(id, guildId, creatorId) {
  return getDatabase().prepare('SELECT * FROM event_series WHERE id = ? AND guild_id = ? AND creator_id = ?')
    .get(Number(id), guildId, creatorId);
}

function list(guildId, creatorId) {
  return getDatabase().prepare(`
    SELECT id, template_name, status, revision FROM event_series
    WHERE guild_id = ? AND creator_id = ? ORDER BY id DESC
  `).all(guildId, creatorId);
}

function findRequest(guildId, creatorId, requestKey) {
  return getDatabase().prepare('SELECT * FROM event_series WHERE guild_id = ? AND creator_id = ? AND request_key = ?')
    .get(guildId, creatorId, requestKey);
}

function insertSeries(data) {
  return getDatabase().prepare(`
    INSERT INTO event_series (guild_id, creator_id, template_id, template_name, snapshot_json, rule_json, request_key)
    VALUES (@guildId, @creatorId, @templateId, @templateName, @snapshot, @rule, @key)
  `).run(data).lastInsertRowid;
}

const joinedOccurrence = `
  SELECT o.*, s.guild_id, s.creator_id, s.template_id, s.snapshot_json, s.status AS series_status,
         s.revision AS series_revision, e.id AS event_id, e.status AS event_status,
         e.event_code, e.message_id, e.message_channel_id, e.scheduled_time
  FROM event_occurrences o JOIN event_series s ON s.id = o.series_id
  LEFT JOIN event_creation_requests r ON r.request_id = o.request_id AND r.guild_id = s.guild_id
  LEFT JOIN events e ON e.id = r.event_id AND e.creator_id = s.creator_id
`;

function occurrences(seriesId) {
  return getDatabase().prepare(`${joinedOccurrence} WHERE o.series_id = ? ORDER BY o.scheduled_at, o.id`).all(seriesId);
}

function occurrence(id) {
  return getDatabase().prepare(`${joinedOccurrence} WHERE o.id = ?`).get(id);
}

function insertOccurrence(seriesId, iso, requestId) {
  getDatabase().prepare(`INSERT INTO event_occurrences (series_id, original_at, scheduled_at, request_id)
    VALUES (?, ?, ?, ?)`).run(seriesId, iso, iso, requestId);
}

function updateSeries(row, status, rule = row.rule_json) {
  getDatabase().prepare('UPDATE event_series SET status = ?, rule_json = ?, revision = revision + 1 WHERE id = ?')
    .run(status, rule, row.id);
}

function updateOccurrence(row) {
  getDatabase().prepare(`
    UPDATE event_occurrences SET state = @state, scheduled_at = @scheduled_at, request_id = @request_id,
      is_exception = @is_exception, needs_confirmation = @needs_confirmation,
      description = @description, attempts = 0, last_failure = NULL, next_attempt_at = NULL
    WHERE id = @id
  `).run(row);
}

function confirmOccurrences(seriesId) {
  return getDatabase().prepare("UPDATE event_occurrences SET needs_confirmation = 0 WHERE series_id = ? AND state = 'planned' AND needs_confirmation = 1")
    .run(seriesId).changes;
}

function due(now, horizon, recoveryCutoff) {
  return getDatabase().prepare(`
    ${joinedOccurrence}
    WHERE o.state = 'planned' AND (o.next_attempt_at IS NULL OR o.next_attempt_at <= ?) AND e.message_id IS NULL
      AND ((e.id IS NULL AND s.status = 'active' AND o.needs_confirmation = 0 AND o.scheduled_at > ? AND o.scheduled_at <= ?)
        OR (e.status = 'publishing' AND o.scheduled_at > ?))
    ORDER BY o.scheduled_at, o.id LIMIT 6
  `).all(now, now, horizon, recoveryCutoff);
}

function retry(id, now, next, reason) {
  getDatabase().prepare(`
    UPDATE event_occurrences SET attempts = attempts + 1, next_attempt_at = ?, last_failure = ?
    WHERE id = ? AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
  `).run(next, reason, id, now);
}

module.exports = {
  series, list, findRequest, insertSeries, occurrences, occurrence, insertOccurrence, updateSeries, updateOccurrence,
  confirmOccurrences, due, retry
};
