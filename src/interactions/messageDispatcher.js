const roamingSpring = require('../commands/roamingSpring');
const quickVoiceEvent = require('../commands/quickVoiceEvent');
const ctaCommand = require('../commands/cta');
const eventTax = require('../commands/eventTax');
const ownerBackup = require('../commands/ownerBackup');
const guildTaxNotice = require('../modules/operations/guildTaxNotice.service');
const noGuildMemberCommand = require('../modules/members/noGuildMemberCommand.service');
const guildVerification = require('../modules/albion/guildVerification.service');
const missions = require('../modules/missions/missions.service');
const wtb = require('../modules/marketplace/wtb.service');
const mandatoryRules = require('../modules/operations/mandatoryRules.service');

const handlers = [
  [ownerBackup, 'handleMessage', 'Falha ao iniciar backup privado:'],
  [ctaCommand, 'handleMessage', 'Falha ao executar !cta:'],
  [eventTax, 'handleMessage', 'Falha ao consultar arrecadação dos eventos:'],
  [guildTaxNotice, 'handleMessage', 'Falha ao publicar o aviso de CTA e taxas:'],
  [roamingSpring, 'handleMessage', 'Falha ao executar !roamingspring:'],
  [quickVoiceEvent, 'handleMessage', 'Falha ao executar !quickevent:'],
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
