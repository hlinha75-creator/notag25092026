const roamingSpring = require('../commands/roamingSpring');
const noGuildMemberCommand = require('../modules/members/noGuildMemberCommand.service');
const guildVerification = require('../modules/albion/guildVerification.service');
const missions = require('../modules/missions/missions.service');
const wtb = require('../modules/marketplace/wtb.service');
const mandatoryRules = require('../modules/operations/mandatoryRules.service');

const handlers = [
  [roamingSpring, 'handleMessage', 'Falha ao executar !roamingspring:'],
  [noGuildMemberCommand, 'handleMessage', 'Falha ao executar !noguildmember:'],
  [guildVerification, 'handleDirectNickReply', 'Falha ao tratar resposta de nick por DM:'],
  [missions, 'handleMissionMessage', 'Falha ao transformar mensagem em missao:'],
  [wtb, 'handleOrderMessage', 'Falha ao transformar mensagem em anuncio do marketplace:'],
  [mandatoryRules, 'handleStaffMessage', 'Falha ao publicar aviso obrigatório:']
];

function handleMessageCreate(message) {
  for (const [service, method, errorMessage] of handlers) {
    service[method](message).catch((error) => console.error(errorMessage, error));
  }
}

module.exports = { handleMessageCreate };
