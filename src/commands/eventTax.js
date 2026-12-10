const ids = require('../config/ids');
const events = require('../modules/events/events.repository');

const commands = new Set(['!arrecadação', '!arrecadacao', '!arredação']);
const weekMs = 7 * 24 * 60 * 60 * 1000;
const silverFormatter = new Intl.NumberFormat('pt-BR');

async function handleMessage(message) {
  if (message.author?.bot || message.guild?.id !== ids.guildId) return false;
  if (!commands.has(message.content?.trim().toLowerCase())) return false;

  const end = message.createdTimestamp;
  const total = events.sumApprovedEventTax(new Date(end - weekMs), new Date(end));
  await message.reply({
    content: `**Taxas dos loots aprovados nos últimos 7 dias:** ${silverFormatter.format(total)} de prata.`,
    allowedMentions: { repliedUser: false }
  });
  return true;
}

module.exports = { handleMessage };
