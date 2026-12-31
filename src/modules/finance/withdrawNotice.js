const { formatSilver } = require('../../utils/silver');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');

function staffRequestComponents(request) {
  if (!['requested', 'approved'].includes(request.status)) return [];
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`finance:pay_withdraw:${request.id}:${request.amount}`).setLabel('Pagar saque').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`finance:refuse_withdraw:${request.id}`).setLabel('Recusar saque').setStyle(ButtonStyle.Danger)
    )
  ];
}

function exactAmount(amount) {
  const exact = Number(amount).toLocaleString('pt-BR') + ' prata';
  return amount >= 1000 ? `${exact} (≈ ${formatSilver(amount)})` : exact;
}

module.exports = { staffRequestComponents, exactAmount };
