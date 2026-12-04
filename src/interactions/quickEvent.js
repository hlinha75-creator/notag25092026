const { createHash, randomUUID } = require('node:crypto');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags,
  ModalBuilder, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle
} = require('discord.js');
const { can } = require('../config/permissions');
const env = require('../config/env');
const { createExpiringStore } = require('../runtime/expiringStore');
const events = require('../modules/events/events.service');
const repo = require('../modules/events/events.repository');
const eventTypes = require('../modules/events/eventTypes');
const wizard = require('../modules/events/customEventWizard.service');
const groupWizard = require('../modules/events/groupDungeonWizard.service');
const compositionRules = require('../modules/events/compositionRules');
const { roles, compatible, canUseExpress } = require('../modules/events/eventTemplates.service');
const { parseAlbionEventTime } = require('../modules/events/eventReminders.service');
const { saveConfigurationComponents } = require('../modules/events/eventTemplates.components');

const sessions = createExpiringStore({ ttlMs: 30 * 60 * 1000 });
const row = (...components) => new ActionRowBuilder().addComponents(components);
const controlId = (action, session) => `event_fast:${action}:${session.id}:${session.revision}`
  + (action === 'confirm' && session.requestId ? `:${session.requestId}` : '');

function button(action, session, label, style = ButtonStyle.Secondary) {
  return new ButtonBuilder().setCustomId(controlId(action, session)).setLabel(label).setStyle(style);
}

function typeMenuPayload() {
  return {
    content: '**Qual tipo de evento?**',
    embeds: [],
    components: [
      row(new StringSelectMenuBuilder().setCustomId('event_create_type:select')
        .setPlaceholder('Selecione o tipo do evento').addOptions(eventTypes.discordOptions())),
      row(
        managementButton(),
        new ButtonBuilder().setLabel('Abrir criador visual no site').setURL(`${env.dashboardPublicBaseUrl}/pingcontent`).setStyle(ButtonStyle.Link),
        new ButtonBuilder().setLabel('Planilha de composições').setURL(compositionRules.COMPOSITION_SHEET_URL).setStyle(ButtonStyle.Link)
      )
    ]
  };
}

function managementButton() {
  return new ButtonBuilder().setCustomId('event_model:list').setLabel('Meus modelos').setStyle(ButtonStyle.Secondary);
}

async function openPanel(interaction) {
  if (!interaction.guildId || !can(interaction.member, 'createEvent')) {
    return reply(interaction, 'Você não tem permissão para criar eventos.');
  }
  const favorites = repo.listFavoriteEventTemplates(interaction.user.id)
    .filter((template) => canUseExpress(template)).slice(0, 3);
  if (!favorites.length) return interaction.reply({ ...typeMenuPayload(), flags: MessageFlags.Ephemeral });
  const session = {
    id: randomUUID(), creatorId: interaction.user.id, guildId: interaction.guildId,
    favoriteIds: favorites.map(({ id }) => id), revision: 0
  };
  sessions.set(session.id, session);
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  return showFavorite(interaction, session, favorites[0].id);
}

function startPayload(interaction, contentType, savedRows) {
  if (!interaction.guildId || eventTypes.creationKindFor(contentType) !== 'common'
    || !eventTypes.usesVisualComposition(contentType)) return null;
  const saved = savedRows
    .filter(({ id }) => compatible(repo.getSavedEventConfiguration(interaction.user.id, id), contentType));
  const recent = firstCompatible(repo.recentVisualConfigurations(interaction.user.id, contentType), contentType);
  if (!saved.length && !recent) return null;
  const session = {
    id: randomUUID(), creatorId: interaction.user.id, guildId: interaction.guildId,
    contentType, recentId: recent?.id, revision: 0
  };
  sessions.set(session.id, session);
  const actions = [];
  if (recent) actions.push(button('repeat', session, 'Repetir último evento', ButtonStyle.Primary));
  actions.push(button('advanced', session, 'Configurações avançadas'));
  return {
    content: [
      `**Criar ${eventTypes.eventTypeLabel(contentType)}**`,
      recent ? `Último compatível: **${recent.title}** (${recent.event_code})` : null,
      'Escolha uma configuração. Você poderá revisar tudo antes de publicar.'
    ].filter(Boolean).join('\n'),
    embeds: [],
    components: [
      row(...actions),
      ...(saved.length ? [row(new StringSelectMenuBuilder().setCustomId(controlId('saved', session))
        .setPlaceholder('Usar configuração salva')
        .addOptions(saved.map(({ id, name }) => ({ label: name.slice(0, 100), value: String(id) }))))] : [])
    ],
    allowedMentions: { parse: [] }
  };
}

function firstCompatible(configurations, contentType) {
  for (const config of configurations) {
    if (compatible(config, contentType)) return config;
  }
}

function utcDate(date) {
  return new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', day: '2-digit', month: '2-digit', year: 'numeric' }).format(date);
}

function utcTime(date) {
  return date.toISOString().slice(11, 16);
}

function calendarDates(now) {
  const tomorrow = new Date(now);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  return { today: utcDate(now), tomorrow: utcDate(tomorrow) };
}

function dayPayload(session, now = new Date()) {
  session.dates = calendarDates(now);
  return {
    content: `**${session.draft.title}**\nEscolha a data pelo calendário UTC. A prévia mostrará também o horário local do seu Discord.`,
    embeds: [],
    components: [row(
      button('today', session, `Hoje · ${session.dates.today.slice(0, 5)} UTC`, ButtonStyle.Primary),
      button('tomorrow', session, `Amanhã · ${session.dates.tomorrow.slice(0, 5)} UTC`, ButtonStyle.Primary),
      button('other', session, 'Outra data'),
      button('advanced', session, 'Configurações avançadas')
    )],
    allowedMentions: { parse: [] }
  };
}

function timeModal(session, action, now = new Date()) {
  const date = session.dates[action];
  const nextQuarter = new Date((Math.floor(now.getTime() / 900_000) + 1) * 900_000);
  const preferred = parseAlbionEventTime(session.draft.scheduledTime) || session.previousTime || nextQuarter;
  const suggested = utcTime(preferred);
  const scheduled = date && parseAlbionEventTime(`${date} ${suggested} UTC`);
  const time = new TextInputBuilder().setCustomId('time').setLabel(date ? `${date} · Hora UTC` : 'Hora UTC')
    .setStyle(TextInputStyle.Short).setPlaceholder('HH:mm').setMaxLength(5).setRequired(true);
  if (!date || scheduled > now) time.setValue(suggested);
  else if (utcDate(nextQuarter) === date) time.setValue(utcTime(nextQuarter));
  const modal = new ModalBuilder().setCustomId(controlId(`time_${action}`, session)).setTitle('Data e horário do evento');
  if (!date) {
    const input = new TextInputBuilder().setCustomId('date').setLabel('Data no calendário UTC')
      .setStyle(TextInputStyle.Short).setPlaceholder('DD/MM/AAAA').setMaxLength(10).setRequired(true);
    if (session.draft.scheduledTime) input.setValue(session.draft.scheduledTime.slice(0, 10));
    modal.addComponents(row(input));
  }
  return modal.addComponents(row(time));
}

function normalizeSchedule(date, time, now = new Date()) {
  if (!/^\d{2}\/\d{2}\/\d{4}$/.test(date) || !/^\d{1,2}:\d{2}$/.test(time)) {
    throw new Error('Use DD/MM/AAAA para a data e HH:mm para o horário UTC.');
  }
  const scheduledTime = wizard.normalizeCtaDateTime(`${date} ${time} UTC`, now);
  if (parseAlbionEventTime(scheduledTime) <= now) throw new Error('Escolha um horário UTC futuro.');
  return scheduledTime;
}

function previewPayload(session) {
  const draft = session.draft;
  const unix = Math.floor(parseAlbionEventTime(draft.scheduledTime).getTime() / 1000);
  const embed = groupWizard.reviewEmbed(draft, {
    schedule: `**${draft.scheduledTime}**\n🕒 **No seu fuso:** <t:${unix}:F>`,
    linkBuilds: false
  }).addFields(
    { name: 'Descrição / requisitos', value: draft.description || 'Sem descrição.' },
    { name: 'Vagas', value: String(draft.slotDefinitions.length), inline: true }
  );
  const payload = {
    content: '**Prévia privada** · Confira os dados e confirme para publicar.',
    embeds: [embed],
    components: [row(
      button('confirm', session, 'Confirmar publicação', ButtonStyle.Success),
      button('date', session, 'Alterar data ou horário'),
      button('advanced', session, 'Configurações avançadas')
    )],
    allowedMentions: { parse: [] }
  };
  if (session.favorite) {
    const now = new Date();
    session.expressDates = calendarDates(now);
    const { favorite_time_utc: favoriteTime, name } = session.favorite;
    const today = `${session.expressDates.today} ${favoriteTime} UTC`;
    const tomorrow = `${session.expressDates.tomorrow} ${favoriteTime} UTC`;
    payload.content = `**Prévia privada · ${name}**\nConfira os dados. O evento só será publicado após confirmar.`;
    payload.components = [
      row(
        button('confirm', session, 'Confirmar publicação', ButtonStyle.Success),
        button('shortcut_today', session, `Hoje · ${favoriteTime} UTC`)
          .setDisabled(draft.scheduledTime === today || parseAlbionEventTime(today) <= now),
        button('shortcut_tomorrow', session, `Amanhã · ${favoriteTime} UTC`)
          .setDisabled(draft.scheduledTime === tomorrow),
        button('date', session, 'Outra data ou hora')
      ),
      ...favoriteRows(session)
    ];
  }
  return payload;
}

function reply(interaction, content) {
  return interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
}

async function selectConfiguration(interaction, session, action) {
  const template = action === 'saved' ? repo.getSavedEventTemplate(session.creatorId, interaction.values[0]) : null;
  const config = action === 'repeat' ? repo.getEventConfiguration(session.creatorId, 'common', session.recentId)
    : repo.parseSavedEventTemplate(template);
  if (!compatible(config, session.contentType)) return reply(interaction, 'Essa configuração não está mais disponível para uso rápido.');
  session.revision += 1;
  await interaction.deferUpdate();
  try {
    await prepareConfiguration(interaction, session, config);
    if (template?.favorite_time_utc) session.approvedTemplate = template;
    return interaction.editReply(dayPayload(session));
  } catch (error) {
    if (error.code || error.name !== 'Error') console.error('[EVENTO] Configuração rápida não disponível:', error);
    return interaction.editReply({
      content: 'Não foi possível utilizar essa configuração. Confira o fórum e a composição nas configurações avançadas.',
      embeds: [],
      components: [row(button('advanced', session, 'Configurações avançadas'))]
    });
  }
}

async function prepareConfiguration(interaction, session, config) {
  const draft = wizard.createDraft({
    creatorId: session.creatorId, contentType: config.content_type, title: config.title,
    location: config.location, description: config.description,
    composition: roles.map((role) => config[`${role}_slots`]).join(','),
    template: config
  }, { scheduleLater: true });
  const forum = await interaction.guild.channels.fetch(draft.buildsChannelId);
  if (!groupWizard.isBuildForum(forum) || forum.guildId !== session.guildId) {
    throw new Error('O fórum da configuração não está disponível neste servidor.');
  }
  draft.rulesSnapshot = await compositionRules.loadSnapshot(draft.contentType);
  if (draft.compositionMode === 'predefined' && compositionRules.validateSlots(draft.slotDefinitions, draft.rulesSnapshot).length) {
    throw new Error('A composição salva precisa ser revisada para atender às regras atuais.');
  }
  session.draft = draft;
  session.contentType = config.content_type;
  session.previousTime = parseAlbionEventTime(config.scheduled_time);
}

function favoriteRows(session) {
  const favorites = session.favoriteIds.map((id) => repo.getSavedEventTemplate(session.creatorId, id))
    .filter((template) => template?.favorite_time_utc);
  return [
    ...(favorites.length > 1 || (favorites.length && !session.favorite) ? [row(...favorites.map((favorite) => (
      button(`favorite_${favorite.id}`, session, favorite.name).setDisabled(favorite.id === session.favorite?.id)
    )))] : []),
    row(button('type_menu', session, 'Fluxo completo'), managementButton())
  ];
}

async function showFavorite(interaction, session, templateId) {
  session.previewed = false;
  session.favorite = null;
  session.approvedTemplate = null;
  session.requestId = null;
  const template = repo.getSavedEventTemplate(session.creatorId, templateId);
  const config = repo.parseSavedEventTemplate(template);
  if (template?.favorite_time_utc && canUseExpress(template, config)) {
    try {
      await prepareConfiguration(interaction, session, config);
      const now = new Date();
      const { today, tomorrow } = calendarDates(now);
      const time = template.favorite_time_utc;
      const date = parseAlbionEventTime(`${today} ${time} UTC`) > now ? today : tomorrow;
      session.favorite = template;
      session.approvedTemplate = template;
      setSchedule(session, date, time, now);
      return interaction.editReply(previewPayload(session));
    } catch (error) {
      if (error.code || error.name !== 'Error') console.error('[EVENTO] Modelo favorito indisponível:', error);
    }
  }
  session.favorite = null;
  return interaction.editReply({
    content: 'O modelo favorito precisa ser revisado. Escolha outro favorito ou abra o fluxo completo.',
    embeds: [],
    components: favoriteRows(session)
  });
}

function setSchedule(session, date, time, now) {
  const scheduledTime = normalizeSchedule(date, time, now);
  session.draft.scheduledTime = scheduledTime;
  if (session.approvedTemplate) {
    const key = JSON.stringify([session.guildId, session.creatorId, session.approvedTemplate.id, scheduledTime]);
    session.requestId = `fav-${createHash('sha256').update(key).digest('hex').slice(0, 24)}`;
  }
  session.previewed = true;
}

async function confirm(interaction, session, existing, requestId) {
  if (!existing && parseAlbionEventTime(session.draft.scheduledTime) <= new Date()) {
    return reply(interaction, 'O horário escolhido já passou. Altere a data ou o horário na prévia.');
  }
  if (!existing && session.approvedTemplate) {
    const approved = session.approvedTemplate;
    const latest = repo.getSavedEventTemplate(session.creatorId, approved.id);
    if (!latest || latest.config_json !== approved.config_json || latest.name !== approved.name
      || latest.favorite_time_utc !== approved.favorite_time_utc) {
      return reply(interaction, 'O modelo favorito mudou. Abra novamente o painel para revisar a configuração atual.');
    }
  }
  if (!existing) session.publishing = true;
  try {
    await interaction.deferUpdate();
    const event = existing
      ? await events.recoverQuickEventPublication(interaction, existing)
      : await events.createVisualEventFromDraft(interaction, session.draft, requestId);
    if (session) sessions.delete(session.id);
    if (!event.message_id) {
      return interaction.editReply({
        content: `A publicação de **${event.event_code}** ainda não foi confirmada pelo Discord. Verifique o status antes de criar outro evento.`,
        embeds: [],
        components: [row(button('confirm', { id: requestId, revision: 0 }, 'Verificar publicação'))]
      });
    }
    return interaction.editReply({
      content: `**${event.event_code} publicado.** [Abrir evento](https://discord.com/channels/${interaction.guildId}/${event.message_channel_id}/${event.message_id})`,
      embeds: [],
      components: saveConfigurationComponents(event.id, 'common', event.content_type)
    });
  } finally {
    if (session) session.publishing = false;
  }
}

async function handle(interaction, openAdvancedEventType) {
  if (!interaction.guildId || !can(interaction.member, 'createEvent')) {
    return reply(interaction, 'Você não tem permissão para criar eventos.');
  }
  const [, action, id, revision, expressRequestId] = interaction.customId.split(':');
  const requestId = expressRequestId || id;
  if (action === 'confirm') {
    const existing = repo.getEventCreationRequest(requestId, interaction.user.id, interaction.guildId);
    if (existing) return confirm(interaction, null, existing, requestId);
  }
  const session = sessions.get(id);
  if (!session || session.creatorId !== interaction.user.id || session.guildId !== interaction.guildId) {
    return reply(interaction, 'Este rascunho expirou ou não está disponível para você. Abra o painel de eventos.');
  }
  if (session.publishing) return reply(interaction, 'Aguarde a confirmação do Discord.');
  if (String(session.revision) !== revision) return reply(interaction, 'Use a versão mais recente da prévia.');
  if (action === 'type_menu' && session.favoriteIds) {
    sessions.delete(id);
    return interaction.update(typeMenuPayload());
  }
  if (action.startsWith('favorite_') && session.favoriteIds?.includes(Number(action.slice(9)))) {
    session.revision += 1;
    await interaction.deferUpdate();
    return showFavorite(interaction, session, Number(action.slice(9)));
  }
  if (action === 'advanced') {
    sessions.delete(id);
    return openAdvancedEventType(interaction, session.contentType);
  }
  if (action === 'repeat' || action === 'saved') return selectConfiguration(interaction, session, action);
  if (!session.draft) return reply(interaction, 'Escolha uma configuração de evento primeiro.');
  if (session.favorite && ['shortcut_today', 'shortcut_tomorrow'].includes(action)) {
    try {
      setSchedule(session, session.expressDates[action.slice(9)], session.favorite.favorite_time_utc);
    } catch (error) {
      return reply(interaction, error.message);
    }
    session.revision += 1;
    return interaction.update(previewPayload(session));
  }
  if (['today', 'tomorrow', 'other'].includes(action)) return interaction.showModal(timeModal(session, action));
  if (action === 'date') {
    session.previewed = false;
    session.revision += 1;
    return interaction.update(dayPayload(session));
  }
  if (['time_today', 'time_tomorrow', 'time_other'].includes(action)) {
    const date = session.dates[action.slice(5)] ?? interaction.fields.getTextInputValue('date');
    const time = interaction.fields.getTextInputValue('time').trim();
    try {
      setSchedule(session, date.trim(), time);
    } catch (error) {
      return reply(interaction, error.message);
    }
    session.revision += 1;
    return interaction.update(previewPayload(session));
  }
  if (action === 'confirm' && session.previewed && requestId === (session.requestId || id)) {
    return confirm(interaction, session, null, requestId);
  }
}

module.exports = { startPayload, openPanel, handle, normalizeSchedule };
