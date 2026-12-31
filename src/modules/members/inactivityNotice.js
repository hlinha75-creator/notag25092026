const ids = require('../../config/ids');

function publicNoticePayload(total, { fromRole, toRole }) {
  return {
    content: [
      'ℹ️ **ATUALIZAÇÃO DE CARGOS**',
      '',
      `**${total} ${total === 1 ? 'conta teve' : 'contas tiveram'}** o cargo ajustado de **${fromRole}** para **${toRole}**, conforme as regras de participação da comunidade.`,
      '',
      'Essa atualização não é punição. Os detalhes são enviados por mensagem privada quando o Discord permite o contato.',
      `Para recuperar o cargo, acesse <#${ids.channels.register}>, atualize seu registro e volte a participar de eventos ou calls da guilda.`,
      '',
      'Se você acredita que houve algum engano, procure a staff.'
    ].join('\n'),
    allowedMentions: { parse: [] }
  };
}

module.exports = { publicNoticePayload };
