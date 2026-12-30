const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, MessageFlags, UserSelectMenuBuilder } = require('discord.js');
const { setTimeout: delay } = require('node:timers/promises');
const ids = require('../config/ids');
const { can } = require('../config/permissions');
const { createExpiringStore } = require('../runtime/expiringStore');
const { resolvePrimaryUserId } = require('../modules/accounts/accountLinks.service');
const events = require('../modules/events/events.service');
const eventsRepo = require('../modules/events/events.repository');

const COMMAND = '!quickevent';
const COUNTDOWN_MS = 5_000;
const SELECTION_MS = 2 * 60_000;
const MAX_DPS = 14;
const silentMentions = { parse: [], repliedUser: false };

function requestKey(message) {
  return `voice-quick:${message.guild.id}:${message.id}`;
}

function eligibleDps(voice, callerId) {
  const seen = new Set([resolvePrimaryUserId(callerId)]);
  return [...voice.members.values()].filter((member) => {
    if (member.user?.bot || member.id === callerId) return false;
    const primary = resolvePrimaryUserId(member.id);
    if (seen.has(primary)) return false;
    seen.add(primary);
    return true;
  }).map((member) => member.id);
}

function eventFields(request, voice, dps, startsAt) {
  const [isoDate, isoTime] = new Date(startsAt).toISOString().split('T');
  const day = isoDate.split('-').reverse().join('/');
  const time = `${isoTime.slice(0, 8)} UTC`;
  const roleCount = request.large ? 2 : 1;
  const counts = { tank: roleCount, healer: roleCount, support: roleCount, dps: request.large ? MAX_DPS : 7 };
  const assignments = { tank: [request.message.author.id], dps };
  const slots = Object.entries(counts).flatMap(([role, count]) => Array.from({ length: count }, (_, index) => ({
    role, index: index + 1, memberId: assignments[role]?.[index]
  })));
  return {
    requestId: requestKey(request.message),
    title: 'Evento rápido',
    description: 'Inscritos automaticamente pela sala de voz. Clique no botão da sua função para escolher a arma.',
    location: voice.name,
    scheduledTime: `${day} ${time}`,
    tankSlots: counts.tank,
    healerSlots: counts.healer,
    supportSlots: counts.support,
    dpsSlots: counts.dps,
    contentType: 'other',
    postChannelId: ids.channels.pingContent,
    messageContent: '',
    allowedMentions: silentMentions,
    slotBased: { waitMinutes: null, slots },
    customEvent: {
      eventDay: day, timeRange: time, lootRules: '', consumables: '', mountRequirement: '',
      dpsPolicy: 'role_free',
      slots: slots.map(({ role, index }) => ({ role, index, value: 'Membro escolhe a arma' }))
    }
  };
}

function createHandler({ service = events, wait = delay, getEvent = eventsRepo.getEvent } = {}) {
  const rooms = createExpiringStore({ ttlMs: SELECTION_MS });
  const handled = createExpiringStore({ ttlMs: 15 * 60_000 });
  const launching = new Set();

  async function run(request, chosen) {
    const { message, voiceId } = request;
    const callerId = message.author.id;
    let announcement;
    let event;
    launching.add(voiceId);
    try {
      const channel = await message.client.channels.fetch(ids.channels.pingContent);
      announcement = await channel.send({
        content: `⚡ Um evento rápido vai começar em **5 segundos**. ${request.requiresSelection
          ? `Os 14 DPS escolhidos por <@${callerId}> entram se ainda estiverem com ele na call.`
          : `Quem já está na call com <@${callerId}> vai participar se continuar na sala.`}`,
        allowedMentions: silentMentions,
        nonce: `qv-${message.id}`,
        enforceNonce: true
      });
      const startsAt = Date.now() + COUNTDOWN_MS;
      await wait(COUNTDOWN_MS);
      const voice = message.member.voice.channel;
      if (voice?.id !== voiceId || !voice.members.has(callerId) || !can(message.member, 'createEvent')) {
        await announcement.edit({ content: 'Evento rápido cancelado. O caller precisa continuar na sala de voz com permissão para criar eventos.', allowedMentions: silentMentions });
        return;
      }
      const active = new Set(eligibleDps(voice, callerId));
      const confirmed = chosen.filter((id) => active.has(id));
      event = await service.createEventFromFields({
        client: message.client, guild: message.guild, guildId: message.guild.id, user: message.author
      }, eventFields(request, voice, confirmed, startsAt));
      require('../modules/events/quickNotice').track(event.id, announcement.id);
      if (!event.message_id) {
        await announcement.edit({
          content: 'O Discord ainda não confirmou a publicação. Se o evento aparecer, use **Iniciar** na publicação.',
          allowedMentions: silentMentions
        });
        return;
      }
      if (event.status === 'created') {
        await service.startEventWithGuild({
          client: message.client, guild: message.guild, eventId: event.id, actorId: callerId, sourceVoiceId: voiceId
        });
      }
      const link = `https://discord.com/channels/${message.guild.id}/${event.message_channel_id}/${event.message_id}`;
      await announcement.edit({
        content: `⚡ [Evento rápido iniciado](${link}). Tank: <@${callerId}>. DPS: ${confirmed.map((id) => `<@${id}>`).join(', ') || 'ninguém confirmado'}. As outras vagas continuam abertas.`,
        allowedMentions: silentMentions
      });
    } catch (error) {
      console.error('Falha no lançamento de !quickevent:', error);
      const saved = event && getEvent(event.id);
      const content = saved?.status === 'running'
        ? 'O evento começou. Confira a publicação para ver os inscritos.'
        : event?.message_id
          ? 'O evento foi publicado. Use **Iniciar** na publicação para abrir a sala de voz.'
          : 'Não consegui concluir o evento rápido. Confira o #ping-content antes de tentar novamente.';
      if (announcement) await announcement.edit({ content, allowedMentions: silentMentions });
      else await message.reply({ content, allowedMentions: silentMentions });
    } finally {
      launching.delete(voiceId);
      rooms.delete(voiceId);
    }
  }

  async function handleMessage(message) {
    if (message.author?.bot || message.guild?.id !== ids.guildId || message.content?.trim().toLowerCase() !== COMMAND) return false;
    if (handled.get(message.id)) return true;
    handled.set(message.id, true);
    if (eventsRepo.getEventCreationRequest(requestKey(message), message.author.id, message.guild.id)) return true;
    if (!can(message.member, 'createEvent')) {
      await message.reply({ content: 'Você não tem permissão para criar eventos.', allowedMentions: silentMentions });
      return true;
    }
    const voice = message.member.voice.channel;
    if (voice?.type !== ChannelType.GuildVoice) {
      await message.reply({ content: 'Entre em uma sala de voz para usar !quickevent.', allowedMentions: silentMentions });
      return true;
    }
    if (rooms.get(voice.id) || launching.has(voice.id)) {
      await message.reply({ content: 'Já existe um evento rápido em preparação nesta sala.', allowedMentions: silentMentions });
      return true;
    }
    const candidates = eligibleDps(voice, message.author.id);
    const request = { message, voiceId: voice.id, large: candidates.length > 7, requiresSelection: candidates.length > MAX_DPS };
    rooms.set(voice.id, request);
    if (!request.requiresSelection) {
      await run(request, candidates);
      return true;
    }
    const menu = new UserSelectMenuBuilder()
      .setCustomId(`voice_quick:pick:${voice.id}:${message.id}`)
      .setPlaceholder('Escolha 14 jogadores da sua call')
      .setMinValues(MAX_DPS)
      .setMaxValues(MAX_DPS);
    const cancel = new ButtonBuilder().setCustomId(`voice_quick:cancel:${voice.id}:${message.id}`)
      .setLabel('Cancelar seleção').setStyle(ButtonStyle.Secondary);
    try {
      const prompt = await message.reply({
        content: 'Há mais de 14 jogadores além de você. Escolha 14 DPS da sua call em até 2 minutos para começar a contagem.',
        components: [new ActionRowBuilder().addComponents(menu), new ActionRowBuilder().addComponents(cancel)],
        allowedMentions: silentMentions
      });
      request.promptId = prompt.id;
    } catch (error) {
      rooms.delete(voice.id);
      throw error;
    }
    return true;
  }

  async function handleInteraction(interaction) {
    const [, action, voiceId, messageId] = interaction.customId.split(':');
    if (interaction.guildId !== ids.guildId) return;
    const picking = action === 'pick' && interaction.isUserSelectMenu();
    const cancelling = action === 'cancel' && interaction.isButton();
    if (!picking && !cancelling) return;
    const request = rooms.get(voiceId);
    const reject = (content) => interaction.reply({ content, flags: MessageFlags.Ephemeral });
    if (!request || request.message.id !== messageId || request.promptId !== interaction.message?.id || launching.has(voiceId)) {
      return reject('Esta seleção expirou ou já foi confirmada. Use !quickevent para começar outra.');
    }
    if (interaction.user.id !== request.message.author.id || !can(interaction.member, 'createEvent')) {
      return reject('Somente o caller que usou o comando pode escolher os DPS.');
    }
    if (cancelling) {
      rooms.delete(voiceId);
      return interaction.update({ content: 'Seleção do evento rápido cancelada.', components: [] });
    }
    const voice = interaction.member.voice.channel;
    if (voice?.id !== voiceId) return reject('Volte à call em que usou !quickevent.');
    const current = new Set(eligibleDps(voice, interaction.user.id));
    const chosen = [...new Set(interaction.values)];
    if (chosen.length !== MAX_DPS || chosen.some((id) => !current.has(id))) {
      return reject('Escolha 14 jogadores que estejam na sua call. Se houver menos de 14 agora, cancele a seleção e use !quickevent de novo.');
    }
    launching.add(voiceId);
    try {
      await interaction.update({ content: 'DPS confirmados. A contagem será publicada no #ping-content.', components: [] });
    } catch (error) {
      launching.delete(voiceId);
      throw error;
    }
    await run(request, chosen);
  }

  return { handleMessage, handleInteraction };
}

module.exports = { ...createHandler(), createHandler };
