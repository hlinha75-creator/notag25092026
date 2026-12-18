const { getDatabase } = require('../../database/connection');

function get(eventId) {
  return getDatabase().prepare('SELECT * FROM slot_based_events WHERE event_id = ?').get(eventId);
}

function create(eventId, waitMinutes) {
  getDatabase().prepare('INSERT INTO slot_based_events (event_id, wait_minutes) VALUES (?, ?)').run(eventId, waitMinutes);
}

function dueReason({ deadline_at: deadline, wait_minutes: wait, closed_reason: closed, manually_reopened: reopened }, occupied, capacity, now) {
  if (!wait || closed || reopened) return null;
  if (occupied >= capacity) return 'full';
  return deadline !== null && deadline <= now ? 'timeout' : null;
}

function evaluate(eventId, now = Date.now()) {
  const db = getDatabase();
  const event = db.prepare(`
    SELECT s.*, e.tank_slots + e.healer_slots + e.support_slots + e.dps_slots AS capacity,
      (SELECT COUNT(*) FROM event_participants p
       WHERE p.event_id = e.id AND p.is_spectator = 0 AND p.is_paused = 0 AND p.custom_slot_index IS NOT NULL) AS occupied
    FROM slot_based_events s JOIN events e ON e.id = s.event_id
    WHERE e.id = ? AND e.status IN ('created', 'running') AND e.message_id IS NOT NULL
  `).get(eventId);
  if (!event) return;
  if (event.wait_minutes && event.deadline_at === null && !event.closed_reason) {
    event.deadline_at = now + event.wait_minutes * 60_000;
    db.prepare('UPDATE slot_based_events SET deadline_at = ?, pending_refresh = 1 WHERE event_id = ?').run(event.deadline_at, eventId);
  }
  const reason = dueReason(event, event.occupied, event.capacity, now);
  if (reason) {
    db.prepare('UPDATE slot_based_events SET closed_reason = ?, pending_refresh = 1 WHERE event_id = ?').run(reason, eventId);
  }
}

function reopen(eventId) {
  return getDatabase().prepare(`
    UPDATE slot_based_events SET manually_reopened = 1, closed_reason = NULL, pending_refresh = 1
    WHERE event_id = ? AND closed_reason IS NOT NULL
      AND EXISTS (SELECT 1 FROM events WHERE id = ? AND status IN ('created', 'running'))
  `).run(eventId, eventId).changes > 0;
}

function pollIds(now = Date.now()) {
  return getDatabase().prepare(`
    SELECT s.event_id FROM slot_based_events s JOIN events e ON e.id = s.event_id
    WHERE e.message_id IS NOT NULL AND (s.pending_refresh = 1 OR
      (e.status IN ('created', 'running') AND s.manually_reopened = 0 AND s.closed_reason IS NULL AND s.wait_minutes IS NOT NULL
        AND (s.deadline_at IS NULL OR s.deadline_at <= ?)))
  `).all(now).map((row) => row.event_id);
}

function refreshed(eventId, observed) {
  getDatabase().prepare(`
    UPDATE slot_based_events SET pending_refresh = 0 WHERE event_id = ?
      AND deadline_at IS ? AND closed_reason IS ?
  `).run(eventId, observed.deadline_at, observed.closed_reason);
}

function markRefresh(eventId) {
  getDatabase().prepare('UPDATE slot_based_events SET pending_refresh = 1 WHERE event_id = ?').run(eventId);
}

module.exports = { get, create, evaluate, reopen, pollIds, refreshed, markRefresh };
