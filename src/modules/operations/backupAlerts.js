const path = require('node:path');
const env = require('../../config/env');
const ids = require('../../config/ids');
const { archiveStatus, readWorkerStatus, WORKER_GRACE_MS } = require('../../database/backupArchive');

const REPEAT_MS = 30 * 60_000;
const formatMb = bytes => (bytes / 1_000_000).toFixed(1) + ' MB';

function createBackupAlert({ dir, enabled, now = Date.now, send }) {
  let previous;
  return async () => {
    const status = archiveStatus(dir);
    if (!status.warning) {
      previous = null;
      return;
    }
    const time = now();
    const heartbeat = readWorkerStatus(path.dirname(dir));
    let action;
    if (!status.candidates.length) {
      action = 'Revisar os pontos protegidos e os snapshots fora da retenção automática com a equipe de infraestrutura.';
    } else if (!enabled) {
      action = 'Ativar o arquivador homologado ou arquivar manualmente com duas cópias recuperáveis.';
    } else if (!heartbeat || time - heartbeat.at > WORKER_GRACE_MS) {
      action = 'Ligar o computador do arquivador, conectar o pendrive e conferir a tarefa agendada.';
    } else if (heartbeat.state === 'unavailable') {
      action = 'Reconectar os dois volumes de arquivo e conferir seus marcadores.';
    } else if (heartbeat.state === 'verification_failed') {
      action = 'Revisar o log do arquivador e validar as duas cópias antes de retirar qualquer original.';
    } else {
      action = 'Acompanhar o arquivador e confirmar que o espaço foi recuperado antes de aprovar um lote.';
    }
    const key = status.paymentsFit + ':' + action;
    if (previous?.key === key && time - previous.at < REPEAT_MS) return;
    await send({
      content: 'Backup SQLite perto do limite. Espaço livre: **' + formatMb(status.freeBytes)
        + '** de ' + formatMb(status.maxBytes) + '. Aprovações estimadas: **' + status.paymentsFit
        + '** (' + formatMb(status.estimatedBytes) + ' por snapshot). ' + action,
      allowedMentions: { parse: [] }
    });
    previous = { key, at: time };
  };
}

function backupSpaceAlert(client) {
  return createBackupAlert({
    dir: path.join(path.dirname(path.resolve(env.databasePath)), 'backups'),
    enabled: process.env.BACKUP_ARCHIVE_AUTOMATION === '1',
    send: async message => {
      const channel = await client.channels.fetch(ids.channels.finance);
      await channel.send(message);
    }
  });
}

module.exports = { backupSpaceAlert, createBackupAlert };
