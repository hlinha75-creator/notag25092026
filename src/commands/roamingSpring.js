const ids = require('../config/ids');
const { can } = require('../config/permissions');
const events = require('../modules/events/events.service');

const COMMAND = '!roamingspring';
const START_DELAY_MS = 15 * 60 * 1000;
const DPS_SLOTS = 14;
const namedRoles = {
  tank: ['Martelo', 'Maça'],
  healer: ['Sagrado', 'Nature'],
  support: ['Amaldiçoado', 'Arcano']
};

async function handleMessage(message) {
  if (message.author?.bot || message.guild?.id !== ids.guildId) return false;
  if (message.content?.trim().toLowerCase() !== COMMAND) return false;
  if (!message.member || !can(message.member, 'createEvent')) {
    await message.reply({ content: 'Você não tem permissão para criar eventos.', allowedMentions: { repliedUser: false } });
    return true;
  }

  const start = new Date(message.createdTimestamp + START_DELAY_MS);
  const [date, time] = start.toISOString().split('T');
  const eventDay = date.split('-').reverse().join('/');
  const timeRange = `${time.slice(0, 8)} UTC`;

  try {
    await events.createEventFromFields({ client: message.client, guild: message.guild, user: message.author }, {
      title: 'Roaming 5.2 Spring',
      description: '',
      location: 'Spring',
      scheduledTime: `${eventDay} ${timeRange}`,
      tankSlots: namedRoles.tank.length,
      healerSlots: namedRoles.healer.length,
      supportSlots: namedRoles.support.length,
      dpsSlots: DPS_SLOTS,
      contentType: 'roaming',
      postChannelId: message.channelId,
      messageContent: '',
      allowedMentions: { parse: [] },
      customEvent: {
        eventDay,
        timeRange,
        lootRules: '',
        consumables: '',
        mountRequirement: '',
        dpsPolicy: 'role_free',
        slots: [
          ...Object.entries(namedRoles).flatMap(([role, labels]) =>
            labels.map((value, index) => ({ role, index: index + 1, value }))),
          ...Array.from({ length: DPS_SLOTS }, (_, index) => ({ role: 'dps', index: index + 1 }))
        ]
      }
    });
  } catch (error) {
    console.error(`Falha ao criar o evento de ${COMMAND}:`, error);
    await message.reply({ content: 'Não consegui publicar o evento de Roaming 5.2 Spring.', allowedMentions: { repliedUser: false } });
  }
  return true;
}

module.exports = { handleMessage };
