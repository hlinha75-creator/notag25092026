const { createHash } = require('node:crypto');
const ids = require('../../config/ids');
const { hasAnyRole, hasRole } = require('../../config/permissions');
const { getDatabase } = require('../../database/connection');
const { getPersistentMessage, setPersistentMessage } = require('../events/events.repository');
const { TAX_NOTICE_KEY, acknowledgementComponents, listAcknowledgements } = require('./announcementAcknowledgement.service');

const dayMs = 24 * 60 * 60 * 1000;
const reminderPrefix = `${TAX_NOTICE_KEY}:reminder:`;
const completedKey = `${TAX_NOTICE_KEY}:completed`;
const pausedKey = `${TAX_NOTICE_KEY}:paused`;
const noMentions = { parse: [], repliedUser: false };
const notice = [
  '**Atualização sobre CTA e taxas da guilda**',
  'Valeu a todo mundo que deu opinião. **Não vamos cobrar 1M de prata por semana nem exigir presença na defesa do território.**',
  'O **CTA das 20h às 21h UTC** é um horário para quem quiser se juntar e disputar **Vórtices de Cristal** para o território. A participação é opcional.',
  'Para cobrir os **70M de aluguel por semana**, vamos ajustar duas taxas temporariamente:',
  '• **Prata do chão:** taxa de **30%**.\n• **Loot dos eventos:** pedimos a quem puxar conteúdo que aplique **30%**, seja no Royal, em Brecilien ou em qualquer outra região.',
  'Quando a **arrecadação da semana passar de 70M**, voltamos a **1% na prata do chão** e às taxas habituais dos eventos, como **10% no Royal**.',
  'Consulte a prata do chão no painel da guilda no jogo, em **Cobranças de taxa**. No Discord, `!arrecadação` mostra as taxas dos loots aprovados nos últimos 7 dias.',
  'Clique em **Li e estou ciente** para confirmar a leitura. Dúvidas ou sugestões? Mandem no tópico do aviso.'
].join('\n\n');

let publishing = false;
let checking = false;

function save(key, message) {
  setPersistentMessage({ key, channelId: message.channelId, messageId: message.id });
}

async function ensureThread(channel, messageId) {
  const message = await channel.messages.fetch(messageId);
  if (message.thread) return message.thread;
  try {
    const existing = await channel.guild.channels.fetch(messageId);
    if (existing?.isThread()) return existing;
  } catch (error) {
    if (Number(error.code) !== 10003) throw error;
  }
  return message.startThread({ name: 'CTA e taxas · dúvidas e lembretes', autoArchiveDuration: 1440 });
}

async function handleMessage(message) {
  if (message.author?.bot || message.guild?.id !== ids.guildId) return false;
  const command = message.content?.trim().toLowerCase();
  if (!['!avisotaxas', '!pausaravisotaxas'].includes(command)) return false;
  if (!message.member || !hasAnyRole(message.member, ['staff', 'adm'])) return false;
  if (publishing) return true;

  publishing = true;
  try {
    const previous = getPersistentMessage(TAX_NOTICE_KEY);
    if (command === '!pausaravisotaxas') {
      if (previous) save(pausedKey, { channelId: previous.channel_id, id: previous.message_id });
      await message.reply({ content: previous ? 'Lembretes pausados.' : 'O aviso ainda não foi publicado.', allowedMentions: noMentions });
      return true;
    }
    const channel = await message.guild.channels.fetch(ids.channels.announcements);
    if (!channel?.isTextBased() || !channel.send) throw new Error('Canal de avisos indisponível.');
    let postId = previous?.message_id;
    if (!postId) {
      const post = await channel.send({ content: notice, components: acknowledgementComponents(TAX_NOTICE_KEY), allowedMentions: noMentions });
      save(TAX_NOTICE_KEY, post);
      postId = post.id;
    }
    await ensureThread(channel, postId);
    getDatabase().prepare('DELETE FROM persistent_bot_messages WHERE message_key = ?').run(pausedKey);
    await message.reply({ content: `Aviso em https://discord.com/channels/${ids.guildId}/${channel.id}/${postId}`, allowedMentions: noMentions });
    return true;
  } finally {
    publishing = false;
  }
}

function savedAt(row) {
  return Date.parse(`${row.updated_at.replace(' ', 'T')}Z`);
}

async function removeReminder(thread, row) {
  try {
    await thread.messages.delete(row.message_id);
  } catch (error) {
    if (Number(error.code) !== 10008) throw error;
  }
  getDatabase().prepare('DELETE FROM persistent_bot_messages WHERE message_key = ?').run(row.message_key);
}

async function processReminders(client, now = Date.now()) {
  if (checking || getPersistentMessage(pausedKey)) return;
  const noticeRow = getPersistentMessage(TAX_NOTICE_KEY);
  if (!noticeRow) return;
  const lastWave = getPersistentMessage(completedKey) || noticeRow;
  if (now - savedAt(lastWave) < dayMs) return;

  checking = true;
  try {
    const channel = await client.channels.fetch(noticeRow.channel_id);
    const thread = await ensureThread(channel, noticeRow.message_id);
    const members = await channel.guild.members.fetch();
    const memberIds = [...members.values()].filter((member) => !member.user.bot && hasRole(member, 'member')).map((member) => member.id).sort();
    const savedReminders = getDatabase().prepare('SELECT * FROM persistent_bot_messages WHERE substr(message_key, 1, ?) = ?')
      .all(reminderPrefix.length, reminderPrefix);
    const cutoff = savedAt(lastWave) + dayMs;
    for (const row of savedReminders) {
      if (savedAt(row) < cutoff) await removeReminder(thread, row);
    }
    const sent = new Set(savedReminders.filter((row) => savedAt(row) >= cutoff).map((row) => row.message_key));
    // Fixed-size batches fit Discord's message and allowed-mentions limits.
    for (let offset = 0; offset < memberIds.length; offset += 70) {
      if (getPersistentMessage(pausedKey)) return;
      const batch = memberIds.slice(offset, offset + 70);
      const key = `${reminderPrefix}${offset}`;
      if (sent.has(key)) continue;
      const confirmed = new Set(listAcknowledgements(TAX_NOTICE_KEY).map((row) => row.user_id));
      const pending = batch.filter((id) => !confirmed.has(id));
      if (!pending.length) continue;
      if (thread.archived) await thread.setArchived(false);
      const nonce = createHash('sha256').update(`${noticeRow.message_id}:${lastWave.updated_at}:${offset}`).digest('hex').slice(0, 24);
      const reminder = await thread.send({
        content: `Ainda falta confirmar a leitura do aviso de CTA e taxas. Clique em **Li e estou ciente** no aviso acima.\n${pending.map((id) => `<@${id}>`).join(' ')}`,
        allowedMentions: { parse: [], users: pending }, nonce, enforceNonce: true
      });
      save(key, reminder);
    }
    if (!getPersistentMessage(pausedKey)) save(completedKey, { channelId: noticeRow.channel_id, id: noticeRow.message_id });
  } finally {
    checking = false;
  }
}

module.exports = { handleMessage, processReminders };
