const { EmbedBuilder } = require('discord.js');
const ids = require('../config/ids');
const { can } = require('../config/permissions');
const customEventWizard = require('../modules/events/customEventWizard.service');
const events = require('../modules/events/events.service');

const COMMAND = '!cta';
const INPUT_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_IMAGE_SIZE_BYTES = 10 * 1024 * 1024;
const activeCreators = new Set();
const slotOrder = [
  ...['tank', 'healer', 'support'].flatMap((role) => [1, 2].map((index) => ({ role, index }))),
  ...Array.from({ length: 14 }, (_, index) => ({ role: 'dps', index: index + 1 }))
];
const roleLabels = { tank: 'TANK', healer: 'HEALER', support: 'SUPORTE', dps: 'DPS' };
const emojiSegmenter = new Intl.Segmenter('pt-BR', { granularity: 'grapheme' });

class CtaFlowError extends Error {}

function parseCompositionLines(value) {
  const parsed = new Map();
  const lines = String(value || '')
    .replace(/^\s*```(?:text)?\s*/i, '')
    .replace(/\s*```\s*$/, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  for (const line of lines) {
    const match = line.match(/^(TANK|HEALER|SUPORTE|SUPPORT|DPS)\s*(\d{1,2})\s*:\s*(.+)$/i);
    if (!match) throw new Error(`Linha inválida: "${line}". Use o formato "TANK 1: 🛡️ Nome da arma".`);
    const roleLabel = match[1].toUpperCase();
    const role = roleLabel === 'SUPORTE' || roleLabel === 'SUPPORT' ? 'support' : roleLabel.toLowerCase();
    const index = Number(match[2]);
    if (!slotOrder.some((slot) => slot.role === role && slot.index === index)) {
      throw new Error(`Espaço desconhecido: ${roleLabels[role]} ${index}.`);
    }
    const key = `${role}:${index}`;
    if (parsed.has(key)) throw new Error(`A vaga ${roleLabels[role]} ${index} está duplicada.`);
    parsed.set(key, parseEmojiAndWeapon(match[3], roleLabels[role], index));
  }

  for (const slot of slotOrder) {
    if (!parsed.has(`${slot.role}:${slot.index}`)) {
      throw new Error(`Está faltando a vaga ${roleLabels[slot.role]} ${slot.index}.`);
    }
  }
  if (parsed.size !== slotOrder.length) throw new Error('Informe exatamente os 20 espaços da composição.');
  return slotOrder.map((slot) => ({ ...slot, ...parsed.get(`${slot.role}:${slot.index}`) }));
}

function parseEmojiAndWeapon(value, roleLabel, index) {
  const text = value.trim();
  const customEmoji = text.match(/^<:([A-Za-z0-9_]{2,32}):(\d+)>\s+(.+)$/);
  if (customEmoji) {
    const weaponName = customEmoji[3].trim();
    if (!weaponName) throw new Error(`Informe o nome da arma em ${roleLabel} ${index}.`);
    if (weaponName.length > 80) throw new Error(`O nome da arma em ${roleLabel} ${index} pode ter até 80 caracteres.`);
    return { value: weaponName, emojiName: customEmoji[1], emojiId: customEmoji[2] };
  }

  const emoji = [...emojiSegmenter.segment(text)][0]?.segment || '';
  if (!emoji || !/[\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(emoji)) {
    throw new Error(`Informe um emoji antes do nome da arma em ${roleLabel} ${index}.`);
  }
  const weaponName = text.slice(emoji.length).trim();
  if (!weaponName) throw new Error(`Informe o nome da arma em ${roleLabel} ${index}.`);
  if (weaponName.length > 80) throw new Error(`O nome da arma em ${roleLabel} ${index} pode ter até 80 caracteres.`);
  return { value: weaponName, emojiName: emoji, emojiId: null };
}

function resolveStartTime(value, now = new Date()) {
  const raw = String(value || '').trim();
  const relative = raw.match(/^(\d+)\s*(m|min(?:uto)?s?|h|horas?|d|dias?)$/i);
  if (relative) {
    const amount = Number(relative[1]);
    const unit = relative[2].toLowerCase();
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      throw new Error('O tempo para iniciar precisa ser maior que zero.');
    }
    const multiplier = unit.startsWith('m') ? 60_000 : unit.startsWith('h') ? 3_600_000 : 86_400_000;
    const start = new Date(Math.ceil((now.getTime() + amount * multiplier) / 60_000) * 60_000);
    if (!Number.isFinite(start.getTime())) throw new Error('O tempo informado está fora do intervalo permitido.');
    const [date, time] = start.toISOString().split('T');
    return `${date.split('-').reverse().join('/')} ${time.slice(0, 5)} UTC`;
  }

  const normalized = customEventWizard.normalizeCtaDateTime(raw, now);
  const match = normalized.match(/^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}) UTC$/);
  const start = match
    ? new Date(Date.UTC(Number(match[3]), Number(match[2]) - 1, Number(match[1]), Number(match[4]), Number(match[5])))
    : null;
  if (!start || start.getTime() <= now.getTime()) {
    throw new Error('O horário de início precisa estar no futuro. Informe `30m`, `2h` ou uma data/hora UTC futura.');
  }
  return normalized;
}

function buildCompositionTemplate() {
  return slotOrder.map(({ role, index }) => {
    const sampleEmoji = role === 'tank' ? '🛡️' : role === 'healer' ? '💚' : role === 'support' ? '✨' : '⚔️';
    return `${roleLabels[role]} ${index}: ${sampleEmoji} Nome da arma`;
  }).join('\n');
}

function imageAttachment(message) {
  const attachments = [...(message.attachments?.values?.() || [])];
  if (attachments.length !== 1) throw new Error('Envie exatamente uma imagem anexada.');
  const attachment = attachments[0];
  if (attachment.size > MAX_IMAGE_SIZE_BYTES) throw new Error('A imagem precisa ter no máximo 10 MB.');
  const url = String(attachment.url || '');
  const contentType = String(attachment.contentType || '').split(';')[0].toLowerCase();
  const supportedTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif']);
  const sourceName = String(attachment.name || url.split(/[?#]/)[0]);
  const isImage = supportedTypes.has(contentType) || /\.(?:png|jpe?g|gif|webp|avif)$/i.test(sourceName);
  if (!isImage || !/^https:\/\//i.test(url)) {
    throw new Error('O anexo precisa ser uma imagem válida (PNG, JPG, GIF, WEBP ou AVIF).');
  }
  const extension = sourceName.match(/\.(png|jpe?g|gif|webp|avif)$/i)?.[0]
    || ({ 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/avif': '.avif' }[contentType])
    || '.png';
  return { url, filename: `cta-build${extension.toLowerCase()}` };
}

async function ask(message, prompt, validate) {
  while (true) {
    await message.channel.send({ content: prompt });
    const responses = await message.channel.awaitMessages({
      filter: (response) => response.author?.id === message.author.id && !response.author?.bot,
      max: 1,
      time: INPUT_TIMEOUT_MS
    });
    const response = responses.first();
    if (!response) throw new CtaFlowError('O assistente expirou após 5 minutos sem resposta.');
    if (response.content?.trim().toLowerCase() === 'cancelar') {
      throw new CtaFlowError('Criação do CTA cancelada.');
    }
    try {
      return validate(response);
    } catch (error) {
      await message.channel.send({ content: error.message });
    }
  }
}

async function runWizard(message) {
  let title;
  let description;
  let scheduledTime;
  let composition;
  let buildImage;

  while (true) {
    title = await ask(message, 'Qual será o **título** do CTA?', (response) => {
      const value = response.content.trim();
      if (!value || value.length > 100) throw new Error('O título é obrigatório e pode ter até 100 caracteres.');
      return value;
    });
    description = await ask(message, 'Qual será a **descrição** do CTA?', (response) => {
      const value = response.content.trim();
      if (!value || value.length > 1000) throw new Error('A descrição é obrigatória e pode ter até 1.000 caracteres.');
      return value;
    });
    scheduledTime = await ask(
      message,
      'Em quanto tempo começa? Ex.: `30m`, `2h`, `1d`. Também aceita data/hora UTC, como `25/08/2027 22:00`.',
      (response) => resolveStartTime(response.content)
    );
    composition = await ask(
      message,
      `Preencha e envie os **20 espaços em uma única mensagem**. Use um emoji seguido do nome da arma em cada linha:\n\`\`\`text\n${buildCompositionTemplate()}\n\`\`\``,
      (response) => parseCompositionLines(response.content)
    );
    buildImage = await ask(
      message,
      'Anexe **uma imagem da build geral** à sua próxima mensagem. Responda `cancelar` para abortar.',
      imageAttachment
    );

    const roleNames = { tank: 'Tank', healer: 'Healer', support: 'Suporte', dps: 'DPS' };
    const slotLine = (slot) => {
      const emoji = slot.emojiId ? `<:${slot.emojiName}:${slot.emojiId}>` : slot.emojiName;
      return `**${roleNames[slot.role]} ${slot.index}** ${emoji} ${slot.value}`;
    };
    const preview = new EmbedBuilder()
      .setTitle(title)
      .setDescription(`${description}\n\n**Início:** ${scheduledTime}\nConfira a composição antes de publicar.`)
      .addFields(
        { name: 'Tank', value: composition.slice(0, 2).map(slotLine).join('\n'), inline: true },
        { name: 'Healer', value: composition.slice(2, 4).map(slotLine).join('\n'), inline: true },
        { name: 'Suporte', value: composition.slice(4, 6).map(slotLine).join('\n'), inline: true },
        ...[composition.slice(6, 13), composition.slice(13, 20)].map((slots, index) => ({
          name: `DPS ${index === 0 ? 1 : 8}-${index === 0 ? 7 : 14}`,
          value: slots.map(slotLine).join('\n'),
          inline: false
        }))
      )
      .setImage(buildImage.url)
      .setColor(0x3182ce);
    await message.channel.send({ embeds: [preview] });
    const action = await ask(
      message,
      'Responda **CONFIRMAR** para publicar, **EDITAR** para recomeçar ou **CANCELAR** para encerrar.',
      (response) => {
        const answer = response.content.trim().toLowerCase();
        if (answer === 'confirmar') return 'confirm';
        if (answer === 'editar') return 'edit';
        throw new Error('Responda `CONFIRMAR`, `EDITAR` ou `CANCELAR`.');
      }
    );
    if (action === 'confirm') break;
  }

  const creatorId = message.author.id;
  const draft = customEventWizard.createDraft({
    creatorId,
    title,
    description,
    scheduledTime,
    location: 'A combinar',
    composition: '2,2,2,14',
    template: { dpsPolicy: 'caller' }
  });
  try {
    customEventWizard.saveCompositionSlots({ id: draft.id, creatorId, slots: composition });
    customEventWizard.setBuildImageUrl({
      id: draft.id,
      creatorId,
      imageUrl: buildImage.url,
      imageFilename: buildImage.filename
    });
    const event = await events.createCustomEventFromDraft({
      client: message.client,
      guild: message.guild,
      user: message.author
    }, draft, { postChannelId: ids.channels.worldBoss });
    try {
      await message.channel.send({
        content: `CTA **${event.event_code}** publicado em <#${ids.channels.worldBoss}>.`,
        allowedMentions: { parse: [] }
      });
    } catch (error) {
      console.error(`CTA ${event.event_code} foi publicado, mas a confirmação não foi enviada:`, error);
    }
  } finally {
    customEventWizard.removeDraft(draft.id, creatorId);
  }
}

async function handleMessage(message) {
  if (message.author?.bot || message.guild?.id !== ids.guildId) return false;
  if (message.content?.trim().toLowerCase() !== COMMAND) return false;
  if (!message.member || !can(message.member, 'createEvent')) {
    await message.reply({
      content: 'Você não tem permissão para criar eventos.',
      allowedMentions: { repliedUser: false }
    });
    return true;
  }

  const creatorKey = `${message.guild.id}:${message.author.id}`;
  if (activeCreators.has(creatorKey)) {
    await message.reply({
      content: 'Você já tem um assistente de CTA em andamento. Termine ou cancele esse primeiro.',
      allowedMentions: { repliedUser: false }
    });
    return true;
  }

  activeCreators.add(creatorKey);
  try {
    await runWizard(message);
  } catch (error) {
    if (error instanceof CtaFlowError) {
      await message.channel.send({ content: error.message });
    } else {
      console.error('Falha ao criar evento pelo comando !cta:', error);
      await message.channel.send({
        content: `Não consegui concluir o CTA. Confira o canal <#${ids.channels.worldBoss}> antes de repetir para evitar uma publicação duplicada.`
      });
    }
  } finally {
    activeCreators.delete(creatorKey);
  }
  return true;
}

module.exports = {
  buildCompositionTemplate,
  handleMessage,
  parseCompositionLines,
  resolveStartTime
};
