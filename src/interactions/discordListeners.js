const registration = require('../modules/registration/registration.service');
const events = require('../modules/events/events.service');
const temporaryVoice = require('../modules/voice/temporaryVoice.service');
const voice = require('../modules/voice/voice.service');
const activityRoles = require('../modules/members/activityRoles.service');
const memberOnboarding = require('../modules/tutorials/memberOnboarding.service');
const mandatoryRules = require('../modules/operations/mandatoryRules.service');
const { handleInteraction } = require('./router');
const { handleMessageCreate } = require('./messageDispatcher');
const { runTask } = require('../runtime/taskScheduler');

function registerDiscordListeners(client, { mandatoryVoiceTask }) {
  client.on('guildMemberAdd', registration.handleGuildMemberAdd);
  client.on('guildMemberAdd', (member) => {
    activityRoles.handleGuildMemberAdd(member).catch((error) => console.error('Falha ao aplicar cargo NOVO:', error));
    memberOnboarding.sendWelcomeGuide(member).catch((error) => console.error('Falha ao enviar guia inicial:', error));
  });
  client.on('guildMemberRemove', registration.handleGuildMemberRemove);
  client.on('messageDelete', (message) => {
    events.handleEventPublicationDeleted(message).catch((error) => {
      console.error('Falha ao registrar exclusao de publicacao de evento:', error);
    });
  });
  client.on('guildMemberUpdate', (oldMember, newMember) => {
    mandatoryRules.handleMemberUpdate(oldMember, newMember).catch((error) => console.error('Falha ao proteger o cargo Membro pelas regras:', error));
  });
  client.on('voiceStateUpdate', voice.handleVoiceStateUpdate);
  client.on('voiceStateUpdate', (oldState, newState) => {
    temporaryVoice.handleVoiceStateUpdate(oldState, newState)
      .catch((error) => console.error('[VOZ TEMPORARIA] Falha ao processar entrada/saida:', error));
  });
  client.on('voiceStateUpdate', () => {
    void runTask(mandatoryVoiceTask);
  });
  client.on('voiceStateUpdate', (_oldState, newState) => {
    if (newState.id !== client.user.id || !newState.channelId) return;
    newState.disconnect('O bot nao deve permanecer em canais de voz').catch((error) => {
      console.error(`Falha ao retirar o bot da call no servidor ${newState.guild.id}:`, error);
    });
  });
  client.on('interactionCreate', handleInteraction);
  client.on('messageReactionAdd', (reaction, user) => {
    require('../modules/events/emojiPanel').react(reaction, user)
      .catch(error => console.error('Falha ao vincular emoji por reação:', error));
  });
  client.on('channelDelete', temporaryVoice.handleChannelDelete);
  client.on('messageCreate', handleMessageCreate);
}

module.exports = { registerDiscordListeners };
