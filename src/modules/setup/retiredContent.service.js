const { getDatabase } = require('../../database/connection');
const ids = require('../../config/ids');

const retiredSeasonAnnouncementChannelIds = [
  ids.channels.campaignAnnouncements,
  ids.channels.notagChat
].filter((channelId, index, channelIds) => channelId && channelIds.indexOf(channelId) === index);

async function deleteDiscordMessage(client, channelId, messageId) {
  if (!channelId || !messageId) return { removed: false, missing: true };
  const channel = await client.channels.fetch(channelId);
  if (!channel?.messages) throw new Error(`Canal ${channelId} não permite localizar mensagens.`);

  let message;
  try {
    message = await channel.messages.fetch(messageId);
  } catch (error) {
    if (error?.code === 10008) return { removed: false, missing: true };
    throw error;
  }
  if (!message) return { removed: false, missing: true };
  await message.delete();
  return { removed: true, missing: false };
}

function isCampaign900mMessage(message, botUserId) {
  if (botUserId && message?.author?.id && message.author.id !== botUserId) return false;
  const title = message?.embeds?.[0]?.title || '';
  if (/meta\s*@?900m/i.test(title)) return true;
  return (message?.components || []).some((row) =>
    (row.components || []).some((component) => String(component.customId || component.custom_id || '').startsWith('campaign:'))
  );
}

function isSeason33AnnouncementMessage(message, botUserId) {
  if (botUserId && message?.author?.id && message.author.id !== botUserId) return false;
  const title = message?.embeds?.[0]?.title || '';
  return /A NOTAG [ÉE] OURO!?.*Temporada\s*33/i.test(title);
}

async function deleteRecentMatchingMessages(client, channelId, predicate, removedIds = new Set()) {
  const channel = await client.channels.fetch(channelId);
  if (!channel?.messages) throw new Error(`Canal ${channelId} não permite localizar mensagens.`);
  const recent = await channel.messages.fetch({ limit: 100 });
  const messages = typeof recent?.values === 'function' ? [...recent.values()] : [...(recent || [])];
  for (const message of messages) {
    if (removedIds.has(message.id) || !predicate(message, client.user?.id)) continue;
    await message.delete();
    removedIds.add(message.id);
  }
  return removedIds;
}

async function deleteCampaign900mMessages(client, campaign) {
  const channelId = campaign?.progress_channel_id || ids.channels.campaignAnnouncements;
  const removedIds = new Set();
  const saved = await deleteDiscordMessage(client, channelId, campaign?.progress_message_id);
  if (saved.removed && campaign?.progress_message_id) removedIds.add(campaign.progress_message_id);

  await deleteRecentMatchingMessages(client, channelId, isCampaign900mMessage, removedIds);
  return { removed: removedIds.size, missing: removedIds.size === 0 };
}

async function deleteSeason33Announcements(client, savedMessages) {
  const removedIds = new Set();
  for (const saved of savedMessages) {
    const removal = await deleteDiscordMessage(client, saved.channel_id, saved.message_id);
    if (removal.removed) removedIds.add(saved.message_id);
  }
  for (const channelId of retiredSeasonAnnouncementChannelIds) {
    await deleteRecentMatchingMessages(client, channelId, isSeason33AnnouncementMessage, removedIds);
  }
  return { removed: removedIds.size, missing: removedIds.size === 0 };
}

async function removeRetiredOneTimeContent(client) {
  const db = getDatabase();
  const result = { campaign900m: null, seasonAnnouncements: [] };

  const campaign = db.prepare("SELECT * FROM campaigns WHERE code = '900m'").get();
  if (campaign) {
    db.prepare(`
      UPDATE campaigns
      SET status = 'closed', closed_at = COALESCE(closed_at, CURRENT_TIMESTAMP), updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(campaign.id);
    result.campaign900m = await deleteCampaign900mMessages(client, campaign);
    db.prepare('UPDATE campaigns SET progress_channel_id = NULL, progress_message_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
      .run(campaign.id);
  }

  const seasonMessages = db.prepare(`
    SELECT * FROM persistent_bot_messages
    WHERE message_key LIKE 'season:%:gold:%'
  `).all();
  result.seasonAnnouncements = seasonMessages.map((saved) => ({ key: saved.message_key }));
  const seasonRemoval = await deleteSeason33Announcements(client, seasonMessages);
  for (const saved of seasonMessages) {
    db.prepare('DELETE FROM persistent_bot_messages WHERE message_key = ?').run(saved.message_key);
  }
  if (result.seasonAnnouncements.length > 0) {
    result.seasonAnnouncements[result.seasonAnnouncements.length - 1] = {
      ...result.seasonAnnouncements[result.seasonAnnouncements.length - 1],
      ...seasonRemoval
    };
  } else {
    result.seasonAnnouncements.push({ key: 'season:33:gold:scan', ...seasonRemoval });
  }

  return result;
}

module.exports = {
  deleteCampaign900mMessages,
  deleteDiscordMessage,
  deleteSeason33Announcements,
  isCampaign900mMessage,
  isSeason33AnnouncementMessage,
  retiredSeasonAnnouncementChannelIds,
  removeRetiredOneTimeContent
};
