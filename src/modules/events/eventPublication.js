const ids = require('../../config/ids');

async function findEventPublication(channel, eventId, botId = null) {
  if (typeof channel?.messages?.fetch !== 'function') return null;
  const recent = await channel.messages.fetch({ limit: 100 }).catch(() => null);
  if (!recent || typeof recent.values !== 'function') return null;
  const eventIdText = String(eventId);
  for (const message of recent.values()) {
    if (botId && message.author?.id !== botId) continue;
    const components = message.components || message.payload?.components;
    const matches = components?.some((row) => (row.components || row.data?.components)?.some((component) => {
      const parts = String(component.customId || component.custom_id || component.data?.custom_id || '').split(':');
      return botId ? parts[0] === 'event' && ['edit', 'start'].includes(parts[1]) && parts[2] === eventIdText
        : parts.includes(eventIdText);
    }));
    if (matches) return message;
  }
  return null;
}

async function fetchEventMessageChannel(client, event) {
  const channelIds = [event.message_channel_id, ids.channels.worldBoss, ids.channels.participate, ids.channels.pingContent].filter(Boolean);
  for (const channelId of [...new Set(channelIds)]) {
    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (channel) return channel;
  }
  return null;
}

async function findStoredEventPublication(client, event) {
  if (!client || !event) return null;
  const channelIds = [
    event.message_channel_id,
    ids.channels.worldBoss,
    ids.channels.participate,
    ids.channels.pingContent
  ].filter(Boolean);
  const channels = [];
  for (const channelId of [...new Set(channelIds.map(String))]) {
    const channel = await client.channels?.fetch?.(channelId).catch(() => null);
    if (!channel) continue;
    channels.push(channel);
    if (event.message_id && typeof channel.messages?.fetch === 'function') {
      const message = await channel.messages.fetch(event.message_id).catch(() => null);
      if (message) return { channel, message };
    }
  }
  for (const channel of channels) {
    const message = await findEventPublication(channel, event.id).catch(() => null);
    if (message) return { channel, message };
  }
  return null;
}

module.exports = { fetchEventMessageChannel, findEventPublication, findStoredEventPublication };
