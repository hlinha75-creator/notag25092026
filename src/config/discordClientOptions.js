const {
  GatewayIntentBits,
  Options,
  Partials
} = require('discord.js');

const MEMBER_CACHE_MAX = 250;
const USER_CACHE_MAX = 500;
const MESSAGE_CACHE_MAX = 25;

function keepClientUser(item) {
  return item?.id === item?.client?.user?.id;
}

function createDiscordClientOptions() {
  return {
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildExpressions,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildVoiceStates,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.GuildMessageReactions,
      GatewayIntentBits.DirectMessages,
      GatewayIntentBits.MessageContent
    ],
    // Full member fetches still return every requested member to the caller, but
    // only the most recently used entries remain cached after the task finishes.
    makeCache: Options.cacheWithLimits({
      ...Options.DefaultMakeCacheSettings,
      GuildMemberManager: {
        maxSize: MEMBER_CACHE_MAX,
        keepOverLimit: keepClientUser
      },
      MessageManager: MESSAGE_CACHE_MAX,
      PresenceManager: 0,
      ReactionManager: 0,
      UserManager: {
        maxSize: USER_CACHE_MAX,
        keepOverLimit: keepClientUser
      }
    }),
    partials: [Partials.Channel, Partials.Message, Partials.Reaction, Partials.User],
    sweepers: {
      ...Options.DefaultSweeperSettings,
      messages: {
        interval: 5 * 60,
        lifetime: 10 * 60
      }
    }
  };
}

module.exports = {
  MEMBER_CACHE_MAX,
  MESSAGE_CACHE_MAX,
  USER_CACHE_MAX,
  createDiscordClientOptions
};
