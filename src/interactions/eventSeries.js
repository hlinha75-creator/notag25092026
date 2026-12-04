const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, ModalBuilder,
  StringSelectMenuBuilder, TextInputBuilder, TextInputStyle
} = require('discord.js');
const series = require('../modules/events/eventSeries.service');

const days = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
const state = {
  draft: 'Rascunho', active: 'Programada', suspended: 'Suspensa', published: 'Publicada',
  verifying: 'Envio em verificação', cancelled: 'Cancelada', missed: 'Horário expirado', retry: 'Nova tentativa agendada'
};
const row = (...components) => new ActionRowBuilder().addComponents(components);
const button = (id, label, style = ButtonStyle.Secondary) => new ButtonBuilder()
  .setCustomId(`event_series:${id}`).setLabel(label).setStyle(style);
const menu = (id, placeholder, options) => new StringSelectMenuBuilder()
  .setCustomId(`event_series:${id}`).setPlaceholder(placeholder).addOptions(options);

function menuPage(items, requestedPage, scope) {
  const maxPage = Math.max(0, Math.ceil(items.length / 25) - 1);
  const page = Math.min(Math.max(0, Number(requestedPage) || 0), maxPage);
  return {
    items: items.slice(page * 25, page * 25 + 25),
    navigation: maxPage ? [row(
      button(`${scope}:${page - 1}`, 'Anterior').setDisabled(page === 0),
      button(`${scope}:${page + 1}`, 'Próxima').setDisabled(page === maxPage)
    )] : []
  };
}

function listPayload(ctx, page = 0) {
  const data = series.list(ctx);
  const current = menuPage(data.series, page, 'slist');
  const options = current.items.map((item) => ({
    label: `#${item.id} · ${item.title}`.slice(0, 100), value: String(item.id), description: state[item.status]
  }));
  return {
    content: '**Séries de eventos**\nOs anúncios saem nas 24 horas anteriores ao evento, após a confirmação da programação.',
    embeds: [],
    components: [
      row(button('new', 'Nova série', ButtonStyle.Primary).setDisabled(!data.templates.length)),
      ...(options.length ? [row(menu('select', 'Abrir programação', options))] : []),
      ...current.navigation
    ],
    allowedMentions: { parse: [] }
  };
}

function pagePayload(data, requestedPage = 0) {
  const maxPage = Math.ceil(data.occurrences.length / 8) - 1;
  const page = Math.min(Math.max(0, requestedPage || 0), Math.max(0, maxPage));
  const items = data.occurrences.slice(page * 8, page * 8 + 8);
  const key = `${data.id}:${data.revision}`;
  const line = (item) => {
    const stamp = Math.floor(Date.parse(item.at) / 1000);
    return `**${item.utc}** · <t:${stamp}:f> · ${item.url ? `[${item.code}](${item.url})` : state[item.state]}`;
  };
  const components = [row(
    button(`confirm:${key}`, data.status === 'suspended' ? 'Retomar e confirmar' : 'Confirmar programação', ButtonStyle.Success)
      .setDisabled(!data.occurrences.some((item) => data.status === 'active' ? item.requiresConfirmation : item.editable)),
    button(`edit:${key}`, 'Editar série'),
    button(`suspend:${key}`, 'Suspender futuras', ButtonStyle.Danger).setDisabled(data.status === 'suspended'),
    button('back', 'Minhas séries')
  )];
  if (maxPage > 0) components.push(row(
    button(`page:${data.id}:${page - 1}`, 'Anterior').setDisabled(page === 0),
    button(`page:${data.id}:${page + 1}`, 'Próxima').setDisabled(page === maxPage)
  ));
  const editable = items.filter((item) => item.editable);
  if (editable.length) components.push(row(menu(`occ:${key}`, 'Editar ou cancelar uma ocorrência', editable.map((item) => ({
    label: item.utc, value: String(item.id)
  })))));
  return {
    content: data.status === 'draft' ? 'Confira a programação inteira antes de confirmar. Os rascunhos ainda não serão anunciados.' : '',
    embeds: [new EmbedBuilder().setTitle(`Série #${data.id} · ${data.templateName}`).setDescription([
      `**${data.title}** · ${data.location}`,
      `${state[data.status]} · ${data.rule.start} a ${data.rule.end} (UTC)`,
      `${data.rule.days.map((day) => days[day]).join(', ')} · ${data.rule.times.join(', ')} UTC`,
      data.description || 'Sem requisitos adicionais.',
      '',
      ...items.map(line)
    ].join('\n')).setFooter({ text: `${data.occurrences.length} ocorrências · página ${page + 1}/${Math.max(1, maxPage + 1)}` })],
    components,
    allowedMentions: { parse: [] }
  };
}

function daysPayload(target, id, revision, selected = []) {
  return {
    content: 'Selecione todos os dias da semana pelo calendário UTC.',
    embeds: [],
    components: [row(menu(`${target}:${id}:${revision}`, 'Dias da semana (UTC)', days.map((label, day) => ({
      label, value: String(day), default: selected.includes(day)
    }))).setMinValues(1).setMaxValues(7)), row(button('back', 'Minhas séries'))]
  };
}

function field(id, label, maxLength, value = '', required = true) {
  const input = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(TextInputStyle.Short)
    .setMaxLength(maxLength).setRequired(required);
  if (value) input.setValue(value);
  return row(input);
}

function ruleModal(action, id, revision, selectedDays, rule) {
  return new ModalBuilder().setCustomId(`event_series:${action}:${id}:${revision}:${selectedDays.join('')}`)
    .setTitle('Período e horários (UTC)').addComponents(
      field('start', 'Início (DD/MM/AAAA)', 10, rule?.start.split('-').reverse().join('/')),
      field('end', 'Fim (DD/MM/AAAA)', 10, rule?.end.split('-').reverse().join('/')),
      field('times', 'Horários HH:mm separados por vírgula', 35, rule?.times.join(', '))
    );
}

async function handle(interaction) {
  const ctx = { guildId: interaction.guildId, actorId: interaction.user.id, member: interaction.member };
  const [, action, id, revision, extra] = interaction.customId.split(':');
  if (action === 'open') return interaction.reply({ ...listPayload(ctx), flags: MessageFlags.Ephemeral });
  if (action === 'back') return interaction.update(listPayload(ctx));
  if (action === 'slist') return interaction.update(listPayload(ctx, id));
  if (action === 'new') {
    const current = menuPage(series.list(ctx).templates, id, 'new');
    const options = current.items.map((template) => ({
      label: template.name, value: `${template.id}:${template.revision}`
    }));
    const components = options.length ? [row(menu('model', 'Modelo da série', options)), ...current.navigation] : [];
    return interaction.update({ content: options.length ? 'Escolha o modelo compartilhado com o site.' : 'Salve um modelo compatível primeiro.', embeds: [], components });
  }
  if (action === 'model') {
    const [templateId, templateRevision] = interaction.values[0].split(':');
    const template = series.list(ctx).templates.find((item) => String(item.id) === templateId);
    if (!template || String(template.revision) !== templateRevision) throw new Error('Reabra a lista para escolher a versão atual do modelo.');
    return interaction.update(daysPayload('new_days', templateId, templateRevision));
  }
  if (action === 'new_days') {
    const template = series.list(ctx).templates.find((item) => String(item.id) === id);
    if (!template || String(template.revision) !== revision) throw new Error('Reabra a lista para escolher a versão atual do modelo.');
    const today = new Date();
    const end = new Date(today.getTime() + 6 * 86_400_000);
    return interaction.showModal(ruleModal('create', id, revision, interaction.values, {
      start: today.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10), times: [template.favoriteTime || '22:00']
    }));
  }
  if (action === 'create' || action === 'save_rule') {
    const input = Object.fromEntries(['start', 'end', 'times'].map((name) => [name, interaction.fields.getTextInputValue(name)]));
    input.days = [...extra];
    const data = action === 'create' ? series.create(ctx, { ...input, templateId: id, templateRevision: revision })
      : series.editRule(ctx, id, revision, input);
    return interaction.update(pagePayload(data));
  }
  const data = series.get(ctx, action === 'select' ? interaction.values[0] : id);
  if (action === 'select' || action === 'page') return interaction.update(pagePayload(data, action === 'page' ? Number(revision) : 0));
  if (action === 'confirm' || action === 'suspend') {
    return interaction.update(pagePayload(series.setState(ctx, id, revision ?? null, action === 'confirm' ? 'active' : 'suspended')));
  }
  if (String(data.revision) !== revision) throw new Error('A série foi editada no Discord ou no site. Reabra a programação.');
  if (action === 'edit') return interaction.update(daysPayload('edit_days', id, revision, data.rule.days));
  if (action === 'edit_days') return interaction.showModal(ruleModal('save_rule', id, revision, interaction.values, data.rule));
  const found = data.occurrences.find((item) => String(item.id) === (action === 'occ' ? interaction.values[0] : extra));
  if (!found?.editable) throw new Error('Esta ocorrência já não pode ser alterada pela série.');
  if (action === 'occ') {
    const key = `${id}:${revision}:${found.id}`;
    return interaction.update({
      content: `**Ocorrência de ${found.utc}**\nAs outras datas da série serão preservadas.`, embeds: [],
      components: [row(button(`move:${key}`, 'Editar ocorrência'), button(`cancel:${key}`, 'Cancelar ocorrência', ButtonStyle.Danger),
        button(`page:${id}:0`, 'Voltar à série'))]
    });
  }
  if (action === 'move') return interaction.showModal(new ModalBuilder()
    .setCustomId(`event_series:save_occ:${id}:${revision}:${found.id}`).setTitle('Editar ocorrência').addComponents(
      field('date', 'Data UTC (DD/MM/AAAA)', 10, found.at.slice(0, 10).split('-').reverse().join('/')),
      field('time', 'Hora UTC (HH:mm)', 5, found.at.slice(11, 16)),
      field('description', 'Requisitos da ocorrência', 1000, found.description ?? data.description, false)
    ));
  if (action === 'save_occ' || action === 'cancel') {
    const input = action === 'cancel' ? { cancel: true }
      : Object.fromEntries(['date', 'time', 'description'].map((name) => [name, interaction.fields.getTextInputValue(name)]));
    return interaction.update(pagePayload(series.editOccurrence(ctx, id, revision, found.id, input)));
  }
}

module.exports = { handle };
