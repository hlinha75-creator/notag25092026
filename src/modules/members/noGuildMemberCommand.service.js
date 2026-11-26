const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType, MessageFlags, PermissionFlagsBits } = require('discord.js');
const ids = require('../../config/ids');
const { can } = require('../../config/permissions');
const { getDatabase } = require('../../database/connection');
const accountLinks = require('../accounts/accountLinks.service');
const memberSnapshots = require('./memberSnapshot.service');

const COMMAND = '!noguildmember';
const INPUT_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024;
const activeSessions = new Set();
const activeRemovals = new Set();
const ignoredAliasParts = new Set(['notag', 'guild', 'membro', 'member']);
const REMOVAL_REASON = 'Conta sem correspondência na lista atual da guild no Albion.';
const REMOVAL_NOTICE = [
  'Sua conta foi selecionada para remoção do servidor Discord da Notag porque não encontramos seu personagem na lista atual da guild no Albion.',
  'Se você foi removido indevidamente, fale com a staff da Notag, informe o nome do seu personagem no Albion e peça para voltar.'
].join('\n\n');

function normalizeName(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('en-US')
    .replace(/[^a-z0-9]+/g, '');
}

function memberNameKeys(member) {
  const aliases = [
    member?.displayName,
    member?.nickname,
    member?.user?.globalName,
    member?.user?.username
  ].filter(Boolean);
  const keys = new Set();
  for (const alias of aliases) {
    const text = String(alias)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLocaleLowerCase('en-US');
    const candidates = [text, ...text.split(/[^a-z0-9]+/g)
      .filter((part) => part.length >= 4 && !ignoredAliasParts.has(part))];
    for (const candidate of candidates) {
      const key = normalizeName(candidate);
      if (key) keys.add(key);
    }
  }
  return keys;
}

function compareRosterToDiscord(rosterRows, members, registeredNamesByDiscord = new Map()) {
  const rosterNames = new Set(rosterRows
    .map((row) => normalizeName(row.characterName || row.character_name || row.member_key))
    .filter(Boolean));
  const humans = [...members]
    .filter((member) => member?.id && !member.user?.bot);
  const outside = humans.filter((member) => {
    const aliases = memberNameKeys(member);
    const registeredNames = registeredNamesByDiscord.get(String(member.id)) || [];
    for (const name of registeredNames) aliases.add(normalizeName(name));
    return ![...aliases].some((key) => rosterNames.has(key));
  });
  return {
    rosterCount: rosterNames.size,
    discordCount: humans.length,
    outside: outside.sort((left, right) => memberLabel(left).localeCompare(memberLabel(right), 'pt-BR', { sensitivity: 'base' }))
  };
}

function registeredNamesForMembers(members) {
  const rows = getDatabase().prepare(`
    SELECT discord_id, albion_name
    FROM users
    WHERE albion_name IS NOT NULL AND trim(albion_name) <> ''
  `).all();
  const namesById = new Map();
  for (const row of rows) namesById.set(String(row.discord_id), row.albion_name);

  const result = new Map();
  for (const member of members) {
    const linkedIds = accountLinks.linkedUserIds(member.id);
    const names = linkedIds.map((id) => namesById.get(String(id))).filter(Boolean);
    result.set(String(member.id), names);
  }
  return result;
}

function buildMentionPayloads(members, maxLength = 1850, maxUsers = 50) {
  const payloads = [];
  let lines = [];
  let userIds = [];
  for (const member of members) {
    const line = `${payloads.reduce((total, payload) => total + payload.userCount, 0) + lines.length + 1}. <@${member.id}> — ${memberLabel(member)}`;
    const candidate = [...lines, line].join('\n');
    if (lines.length && (candidate.length > maxLength || userIds.length >= maxUsers)) {
      payloads.push(mentionPayload(lines, userIds));
      lines = [];
      userIds = [];
    }
    lines.push(line);
    userIds.push(String(member.id));
  }
  if (lines.length) payloads.push(mentionPayload(lines, userIds));
  return payloads;
}

function mentionPayload(lines, userIds) {
  return {
    content: lines.join('\n'),
    allowedMentions: { parse: [], users: userIds },
    userCount: userIds.length
  };
}

async function listCurrentMembers(guild) {
  const limit = 1000;
  const members = new Map();
  let after;
  while (true) {
    // A listagem REST evita o limite de pedidos de membros pelo Gateway.
    const page = await guild.members.list({ limit, after, cache: false });
    for (const [id, member] of page) members.set(id, member);
    if (page.size < limit) return members;
    const next = page.lastKey();
    if (!next || (after && BigInt(next) <= BigInt(after))) {
      throw new Error('A paginação de membros do Discord não avançou.');
    }
    after = next;
  }
}

async function handleMessage(message) {
  if (message.author?.bot || !message.guild || String(message.content || '').trim().toLowerCase() !== COMMAND) return false;
  if (String(message.guild.id) !== String(ids.guildId)) return false;
  if (!can(message.member, 'approveRegistration') && !can(message.member, 'importCsv')) {
    await message.reply({
      content: 'Você não tem permissão para comparar os membros com a guild.',
      allowedMentions: { repliedUser: false }
    });
    return true;
  }

  const sessionKey = `${message.guild.id}:${message.channel.id}:${message.author.id}`;
  if (activeSessions.has(sessionKey)) {
    await message.reply({
      content: 'Já existe uma comparação em andamento para você neste canal.',
      allowedMentions: { repliedUser: false }
    });
    return true;
  }

  activeSessions.add(sessionKey);
  try {
    await message.reply({
      content: [
        'Envie agora a lista atual de membros da guild.',
        'Aceito um arquivo **CSV, TSV ou TXT** com a coluna **Character Name**, ou a tabela colada na mensagem.',
        'Você tem 5 minutos. Digite `cancelar` para encerrar.'
      ].join('\n'),
      allowedMentions: { repliedUser: false }
    });
    let collected;
    try {
      collected = await message.channel.awaitMessages({
        filter: (candidate) => candidate.author?.id === message.author.id
          && !candidate.author?.bot
          && String(candidate.content || '').trim().toLowerCase() !== COMMAND,
        max: 1,
        time: INPUT_TIMEOUT_MS,
        errors: ['time']
      });
    } catch (_error) {
      await message.channel.send({
        content: 'Tempo esgotado. Envie `!noguildmember` novamente quando estiver com a lista.',
        allowedMentions: { parse: [] }
      });
      return true;
    }
    const inputMessage = collected.first();
    if (!inputMessage) throw new Error('Tempo esgotado. Envie o comando novamente.');
    if (String(inputMessage.content || '').trim().toLowerCase() === 'cancelar') {
      await inputMessage.reply({ content: 'Comparação cancelada.', allowedMentions: { repliedUser: false } });
      return true;
    }

    await inputMessage.reply({ content: 'Lista recebida. Fazendo a comparação...', allowedMentions: { repliedUser: false } });
    const text = await rosterText(inputMessage);
    const { rows } = memberSnapshots.parseSnapshotRows(text);
    const fetched = await listCurrentMembers(message.guild);
    const members = [...fetched.values()];
    const comparison = compareRosterToDiscord(rows, members, registeredNamesForMembers(members));
    const publication = await publishComparison(message, comparison);
    await offerRemoval(inputMessage, message.member, rows, comparison.outside, publication.url);
    return true;
  } catch (error) {
    const content = `Não consegui concluir a comparação: ${String(error?.message || error).slice(0, 1500)}`;
    await message.channel.send({ content, allowedMentions: { parse: [] } }).catch(() => {});
    return true;
  } finally {
    activeSessions.delete(sessionKey);
  }
}

function canRemove(actor, target) {
  if (!actor?.permissions?.has(PermissionFlagsBits.KickMembers)) return false;
  if (target.id === actor.id || target.user?.bot || !target.kickable) return false;
  return actor.id === actor.guild.ownerId || actor.roles.highest.comparePositionTo(target.roles.highest) > 0;
}

async function removeMembers(members, actor) {
  const result = { removed: 0, dmFailed: 0, failed: 0, skipped: 0 };
  for (const member of members) {
    if (!canRemove(actor, member)) {
      result.skipped += 1;
      continue;
    }
    let notified = false;
    try {
      await member.send({ content: REMOVAL_NOTICE, allowedMentions: { parse: [] } });
      notified = true;
    } catch {
      // DMs podem estar fechadas. A decisão de expulsar já foi confirmada.
    }
    try {
      await member.kick(REMOVAL_REASON);
      result.removed += 1;
      if (!notified) result.dmFailed += 1;
    } catch (error) {
      result.failed += 1;
      console.error(`[NOGUILDMEMBER] Falha ao expulsar ${member.id}:`, error?.code || error?.message);
    }
  }
  return result;
}

async function offerRemoval(source, actor, rosterRows, outside, publicationUrl) {
  const mentions = { parse: [], repliedUser: false };
  const summary = `Comparação concluída. **${outside.length}** pessoa(s) mencionada(s) em ${publicationUrl}.`;
  const eligible = outside.filter((member) => canRemove(actor, member));
  if (!eligible.length) {
    const detail = outside.length ? '\nNenhuma dessas contas pode ser expulsa com as permissões e a hierarquia atuais.' : '';
    await source.reply({ content: summary + detail, allowedMentions: mentions });
    return;
  }

  const confirmId = 'noguildmember:kick';
  const cancelId = 'noguildmember:cancel';
  const prompt = await source.reply({
    content: `${summary}\nVocê quer expulsar **${eligible.length}** dessas contas do servidor? O bot tentará avisar cada pessoa por DM antes da expulsão. A confirmação expira em 5 minutos.`,
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(confirmId).setLabel('Expulsar do servidor').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(cancelId).setLabel('Cancelar').setStyle(ButtonStyle.Secondary)
    )],
    allowedMentions: mentions
  });
  const decision = await prompt.awaitMessageComponent({
    componentType: ComponentType.Button,
    time: INPUT_TIMEOUT_MS,
    filter: (interaction) => {
      if (interaction.customId !== confirmId && interaction.customId !== cancelId) return false;
      if (interaction.user.id === actor.id) return true;
      void interaction.reply({ content: 'Somente quem executou o comando pode decidir.', flags: MessageFlags.Ephemeral }).catch(() => {});
      return false;
    }
  }).catch(() => null);
  const update = (content) => prompt.edit({ content, components: [], allowedMentions: mentions });
  if (!decision) return update(`${summary}\nA confirmação expirou.`);
  await decision.deferUpdate();
  if (decision.customId !== confirmId) return update(`${summary}\nExpulsão cancelada.`);

  const guild = source.guild;
  if (activeRemovals.has(guild.id)) return update(`${summary}\nJá existe uma expulsão em andamento neste servidor.`);
  activeRemovals.add(guild.id);
  let startedRemoving = false;
  try {
    await update(`${summary}\nConferindo permissões e processando as expulsões…`);
    const eligibleIds = new Set(eligible.map((member) => member.id));
    const fetched = await listCurrentMembers(guild);
    const currentActor = fetched.get(actor.id);
    if (!currentActor?.permissions.has(PermissionFlagsBits.KickMembers)
      || (!can(currentActor, 'approveRegistration') && !can(currentActor, 'importCsv'))) {
      return await update(`${summary}\nExpulsão interrompida. Sua conta perdeu a permissão necessária.`);
    }
    const candidates = [...fetched.values()].filter((member) => eligibleIds.has(member.id));
    const { outside: stillOutside } = compareRosterToDiscord(rosterRows, candidates, registeredNamesForMembers(candidates));
    startedRemoving = true;
    const result = await removeMembers(stillOutside, currentActor);
    const skipped = eligible.length - stillOutside.length + result.skipped;
    await update(`${summary}\n**${result.removed}** expulsa(s), **${skipped}** ignorada(s) após a conferência e **${result.failed}** falha(s) na expulsão. DMs não entregues entre as contas expulsas: **${result.dmFailed}**.`);
  } catch (error) {
    console.error('[NOGUILDMEMBER] Falha no processamento das expulsões:', error);
    const detail = startedRemoving
      ? 'Não consegui concluir o relatório. Confira o registro de auditoria do Discord para ver as expulsões efetuadas.'
      : 'Não consegui concluir a conferência de membros. Nenhuma conta foi expulsa nesta tentativa.';
    await update(`${summary}\n${detail}`).catch(() => {});
  } finally {
    activeRemovals.delete(guild.id);
  }
}

async function rosterText(message) {
  const attachment = message.attachments?.first?.();
  if (!attachment) {
    const content = String(message.content || '').trim();
    if (!content) throw new Error('Envie um arquivo ou cole a tabela na mensagem.');
    return content;
  }
  if (Number(attachment.size || 0) > MAX_ATTACHMENT_BYTES) {
    throw new Error('O arquivo ultrapassa o limite de 2 MB.');
  }
  const response = await fetch(attachment.url);
  if (!response.ok) throw new Error(`Não consegui baixar o arquivo ${attachment.name || 'enviado'}.`);
  const text = await response.text();
  if (Buffer.byteLength(text, 'utf8') > MAX_ATTACHMENT_BYTES) throw new Error('O arquivo ultrapassa o limite de 2 MB.');
  return text;
}

async function publishComparison(sourceMessage, comparison) {
  const channel = await sourceMessage.client.channels.fetch(ids.channels.inactivityNotice);
  if (!channel?.isTextBased()) throw new Error('O canal configurado para o resultado não aceita mensagens.');
  const header = await channel.send({
    content: [
      '**Membros do Discord que não foram encontrados na lista atual da guild**',
      `Lista da guild: **${comparison.rosterCount}** nome(s).`,
      `Pessoas no Discord: **${comparison.discordCount}**.`,
      `Não encontradas na guild: **${comparison.outside.length}**.`,
      comparison.outside.length ? 'Menções:' : 'Nenhuma pessoa encontrada fora da guild.'
    ].join('\n'),
    allowedMentions: { parse: [] }
  });
  for (const payload of buildMentionPayloads(comparison.outside)) {
    const { userCount: _userCount, ...discordPayload } = payload;
    await channel.send(discordPayload);
  }
  return header;
}

function memberLabel(member) {
  return member?.displayName || member?.nickname || member?.user?.globalName || member?.user?.username || String(member?.id || 'Sem nome');
}

module.exports = {
  buildMentionPayloads,
  compareRosterToDiscord,
  handleMessage,
  listCurrentMembers,
  memberNameKeys,
  normalizeName,
  removeMembers
};
