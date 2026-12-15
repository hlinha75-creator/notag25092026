const { createHash } = require('node:crypto');
const ids = require('../../config/ids');
const { getDatabase } = require('../../database/connection');
const { parseAlbionEventTime } = require('./eventReminders.service');
const { escapeLabel } = require('./personalizedCatalog');
const repo = require('./events.repository');

const messagePrefix = 'event-agenda:';

function agendaPages(now = new Date()) {
  const events = getDatabase().prepare(`
    SELECT e.*, (SELECT COUNT(*) FROM event_participants p
      WHERE p.event_id = e.id AND NOT p.is_spectator AND NOT p.is_paused) AS enrolled
    FROM events e WHERE status IN ('created', 'running') AND audience <> 'staff'
  `).all().map((event) => ({ ...event, startsAt: parseAlbionEventTime(event.scheduled_time, now) }));
  events.sort((left, right) => Number(right.status === 'running') - Number(left.status === 'running')
    || (left.startsAt?.getTime() ?? Infinity) - (right.startsAt?.getTime() ?? Infinity)
    || left.id - right.id);
  const pages = [''];
  for (const event of events) {
    const total = event.tank_slots + event.healer_slots + event.support_slots + event.dps_slots;
    const time = event.startsAt ? ` · <t:${Math.floor(event.startsAt.getTime() / 1000)}:R>` : '';
    const title = escapeLabel(event.title.slice(0, 100).replace(/\s+/g, ' '));
    const status = event.status === 'running' ? 'Em andamento' : 'Aguardando';
    const link = event.message_id && event.message_channel_id
      ? ` · [Abrir evento](https://discord.com/channels/${ids.guildId}/${event.message_channel_id}/${event.message_id})` : '';
    const line = `**${title}** · ${status}${time} · ${event.enrolled}/${total}${link}`;
    const last = pages.length - 1;
    if (pages[last].length + line.length + 1 > 3900) pages.push(line);
    else pages[last] += (pages[last] ? '\n' : '') + line;
  }
  if (!pages[0]) pages[0] = 'Nenhum evento aguardando ou em andamento.';
  return pages;
}

async function existingMessage(channel, client, stored, marker) {
  if (stored?.channel_id === channel.id) {
    try {
      const message = await channel.messages.fetch(stored.message_id);
      if (message.author?.id === client.user.id && message.embeds?.[0]?.footer?.text === marker) return message;
    } catch (error) {
      if (error.code !== 10008) throw error;
    }
  }
  const recent = await channel.messages.fetch({ limit: 100 });
  return [...recent.values()].find((message) => message.author?.id === client.user.id && message.embeds?.[0]?.footer?.text === marker);
}

async function synchronize(client) {
  if (!client.guilds.cache.has(ids.guildId)) return;
  const channel = await client.channels.fetch(ids.channels.agenda);
  if (!channel?.messages || typeof channel.send !== 'function' || channel.guildId !== ids.guildId) {
    throw new Error('Canal Agenda indisponível no servidor NOTAG.');
  }
  const db = getDatabase();
  const stored = db.prepare('SELECT * FROM persistent_bot_messages WHERE message_key GLOB ?').all(`${messagePrefix}*`);
  const byKey = new Map(stored.map((entry) => [entry.message_key, entry]));
  const pages = agendaPages();
  for (const [index, description] of pages.entries()) {
    const key = `${messagePrefix}${index + 1}`;
    const marker = `NOTAG · Agenda · ${index + 1}`;
    const title = pages.length === 1 ? 'Agenda de eventos' : `Agenda de eventos · ${index + 1}/${pages.length}`;
    const payload = { embeds: [{ title, description, footer: { text: marker }, color: 0x3182ce }], allowedMentions: { parse: [] } };
    let message = await existingMessage(channel, client, byKey.get(key), marker);
    if (!message) {
      const nonce = createHash('sha256').update(`${key}:${byKey.get(key)?.message_id || 'first'}`).digest('hex').slice(0, 24);
      message = await channel.send({ ...payload, nonce, enforceNonce: true });
    } else if (message.embeds[0].description !== description || message.embeds[0].title !== title) {
      await message.edit(payload);
    }
    repo.setPersistentMessage({ key, channelId: channel.id, messageId: message.id });
    byKey.delete(key);
  }
  for (const [key, entry] of byKey) {
    if (entry.channel_id !== channel.id) continue;
    const marker = `NOTAG · Agenda · ${key.slice(messagePrefix.length)}`;
    const message = await existingMessage(channel, client, entry, marker);
    if (message) await message.delete();
    db.prepare('DELETE FROM persistent_bot_messages WHERE message_key = ?').run(key);
  }
}

let pending;
function syncAgenda(client) {
  if (!pending) pending = synchronize(client).finally(() => { pending = null; });
  return pending;
}

module.exports = { agendaPages, syncAgenda };
