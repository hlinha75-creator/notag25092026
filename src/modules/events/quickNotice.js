const ids = require('../../config/ids');
const { getDatabase } = require('../../database/connection');
const repo = require('./events.repository');
const ping = ids.channels.pingContent;
const prefix = 'quick-notice:';
const closed = new Set(['cancelled', 'review', 'pending_approval', 'approved', 'paid']);

function track(eventId, messageId) {
  repo.setPersistentMessage({ key: prefix + eventId, channelId: ping, messageId });
}

function finished(eventId) {
  const event = repo.getEvent(eventId);
  return event && closed.has(event.status) && getDatabase().prepare(
    "SELECT 1 FROM event_creation_requests WHERE event_id = ? AND guild_id = ? AND request_id GLOB 'voice-quick:*'"
  ).get(eventId, ids.guildId);
}

async function cleanup(client, eventId) {
  const key = prefix + eventId;
  const record = repo.getPersistentMessage(key);
  if (!record || record.channel_id !== ping || !finished(eventId)) return;
  const channel = await client.channels.fetch(ping);
  if (channel?.guild?.id !== ids.guildId || channel.id !== ping) return;
  try {
    const message = await channel.messages.fetch(record.message_id);
    if (message.author.id !== client.user.id || message.id === repo.getEvent(eventId).message_id ||
        message.id === repo.getPersistentMessage('ping-content:event-index')?.message_id) return;
    await message.delete();
  } catch (error) {
    if (error.code !== 10008) throw error;
  }
  getDatabase().prepare('DELETE FROM persistent_bot_messages WHERE message_key = ? AND message_id = ?').run(key, record.message_id);
}

function report(error) {
  console.error('Falha ao limpar aviso do evento rápido:', error);
}

async function retry(client) {
  const rows = getDatabase().prepare("SELECT message_key FROM persistent_bot_messages WHERE message_key GLOB 'quick-notice:*'").all();
  for (const row of rows) await cleanup(client, Number(row.message_key.slice(prefix.length))).catch(report);
}

async function scan(client) {
  await retry(client);
  const channel = await client.channels.fetch(ping);
  if (channel?.guild?.id !== ids.guildId || channel.id !== ping) return;
  const recent = await channel.messages.fetch({ limit: 100 });
  const pattern = /^⚡ \[Evento rápido iniciado\]\(https:\/\/discord\.com\/channels\/(\d+)\/(\d+)\/(\d+)\)\. Tank: <@!?(\d+)>\. DPS: (?:<@!?\d+>(?:, <@!?\d+>)*|ninguém confirmado)\. As outras vagas continuam abertas\.$/u;
  for (const message of recent.values()) {
    if (message.author.id !== client.user.id || message.webhookId) continue;
    const match = pattern.exec(message.content);
    if (!match || match[1] !== ids.guildId || match[2] !== ping) continue;
    const events = getDatabase().prepare('SELECT id FROM events WHERE message_channel_id = ? AND message_id = ? AND creator_id = ?')
      .all(ping, match[3], match[4]);
    if (events.length !== 1 || !finished(events[0].id)) continue;
    const known = repo.getPersistentMessage(prefix + events[0].id);
    if (known && known.message_id !== message.id) continue;
    track(events[0].id, message.id);
    await cleanup(client, events[0].id).catch(report);
  }
}

module.exports = { track, cleanup, retry, scan, report };
