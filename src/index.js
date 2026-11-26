const { Client } = require('discord.js');
const env = require('./config/env');
const { publicBuildInfo } = require('./runtime/buildInfo');
const { configurationProblems } = require('./config/validate');
if (env.nodeEnv === 'production') {
  const problems = configurationProblems(process.env);
  if (problems.length) throw new Error('Configuração inválida: ' + problems.join(', '));
}
const ids = require('./config/ids');
const { createDiscordClientOptions } = require('./config/discordClientOptions');
const commandDefinitions = require('./commands/definitions');
const roamingSpring = require('./commands/roamingSpring');
const { migrate } = require('./database/migrate');
const { backupDatabase } = require('./database/backup');
const registration = require('./modules/registration/registration.service');
const voice = require('./modules/voice/voice.service');
const temporaryVoice = require('./modules/voice/temporaryVoice.service');
const events = require('./modules/events/events.service');
const { cleanupExpiredEventTempRoles } = require('./modules/events/eventReminders.service');
const guildVerification = require('./modules/albion/guildVerification.service');
const dailyPveRanking = require('./modules/albion/dailyPveRanking.service');
const killFeed = require('./modules/albion/killFeed.service');
const guildKillboard = require('./modules/albion/guildKillboard.service');
const balanceBackup = require('./modules/csv/balanceBackup.service');
const balanceIssueReport = require('./modules/finance/balanceIssueReport.service');
const operations = require('./modules/operations/operations.service');
const mandatoryRules = require('./modules/operations/mandatoryRules.service');
const { startResourceMonitor } = require('./modules/operations/resourceMonitor');
const campaigns = require('./modules/campaigns/campaigns.service');
const guildReverification = require('./modules/members/guildReverification.service');
const activityRoles = require('./modules/members/activityRoles.service');
const guildRemovalCampaign = require('./modules/members/guildRemovalCampaign.service');
const noGuildMemberCommand = require('./modules/members/noGuildMemberCommand.service');
const memberOnboarding = require('./modules/tutorials/memberOnboarding.service');
const springHideout = require('./modules/community/springHideout.service');
const giveaways = require('./modules/giveaways/giveaways.service');
const constantPlayersRaffle = require('./modules/giveaways/constantPlayersRaffle.service');
const missions = require('./modules/missions/missions.service');
const wtb = require('./modules/marketplace/wtb.service');
const contentPreview = require('./modules/events/contentPreview.service');
const retiredContent = require('./modules/setup/retiredContent.service');
const { syncGuestChannelPermissions } = require('./modules/setup/guestChannelPermissions');
const { startWebServer } = require('./web/server');
const { handleInteraction } = require('./interactions/router');
const { isExpiredOrDuplicateInteraction } = require('./utils/interactions');
const { runTasks, scheduleTaskGroups } = require('./runtime/taskScheduler');

function backgroundTask(run, errorMessage) {
  return { run, errorMessage };
}

async function cleanupEventTempRoles(client) {
  const guild = await client.guilds.fetch(ids.guildId);
  await cleanupExpiredEventTempRoles(guild);
}

console.log(JSON.stringify({ event: 'runtime.start', build: publicBuildInfo() }));
migrate();
backupDatabase('startup');

const recovered = voice.markRunningEventsForReview();
if (recovered > 0) {
  console.log(`${recovered} evento(s) em andamento marcados como precisam de revisao apos reinicio.`);
}
const closedVoiceSessions = voice.closeOpenVoiceSessionsOnStartup();
if (closedVoiceSessions > 0) {
  console.log(`${closedVoiceSessions} sessao(oes) de voz fechada(s) apos reinicio do bot.`);
}

const client = new Client(createDiscordClientOptions());
startResourceMonitor({ client });

client.on('shardReady', (shardId) => {
  console.log(`[DISCORD] Gateway conectado; shard ${shardId} pronto.`);
});

client.on('shardDisconnect', (closeEvent, shardId) => {
  console.error(
    `[DISCORD] Gateway desconectou shard ${shardId}: codigo ${closeEvent.code}, motivo ${closeEvent.reason || 'sem motivo'}.`
  );
});

client.on('shardError', (error, shardId) => {
  console.error(`[DISCORD] Erro no Gateway do shard ${shardId}:`, error);
});

client.on('shardReconnecting', (shardId) => {
  console.warn(`[DISCORD] Reconectando ao Gateway no shard ${shardId}.`);
});

client.on('shardResume', (shardId, replayedEvents) => {
  console.log(`[DISCORD] Gateway retomado no shard ${shardId}; ${replayedEvents} evento(s) recuperado(s).`);
});

client.once('clientReady', () => {
  console.log(`Notag bot online como ${client.user.tag}`);
  client.application.commands.set(commandDefinitions, ids.guildId)
    .then(() => console.log(`Comandos slash sincronizados na guild ${ids.guildId}.`))
    .catch((error) => console.error('Falha ao sincronizar comandos slash:', error));
  const resumedVoiceSessions = voice.resumeCurrentVoiceSessions(client);
  if (resumedVoiceSessions > 0) {
    console.log(`${resumedVoiceSessions} sessao(oes) de voz retomada(s) apos reinicio do bot.`);
  }
  for (const guild of client.guilds.cache.values()) {
    const botVoice = guild.members.me?.voice;
    if (botVoice?.channelId) {
      botVoice.disconnect('O bot nao deve permanecer em canais de voz').catch((error) => {
        console.error(`Falha ao retirar o bot da call no servidor ${guild.id}:`, error);
      });
    }
    if (guild.id === ids.guildId) {
      syncGuestChannelPermissions(guild, { apply: true })
        .then((results) => {
          const changed = results.filter((item) => item.changed).length;
          console.log(`[CONVIDADO] Permissoes sincronizadas: ${changed}/${results.length} canal(is) atualizado(s).`);
        })
        .catch((error) => console.error(`[CONVIDADO] Falha ao sincronizar permissoes no servidor ${guild.id}:`, error));
      temporaryVoice.initializeGuild(guild)
        .then(({ trigger, deleted }) => {
          console.log(`[VOZ TEMPORARIA] Gatilho pronto: ${trigger.name} (${trigger.id}); ${deleted} sala(s) vazia(s) removida(s).`);
        })
        .catch((error) => console.error(`[VOZ TEMPORARIA] Falha ao preparar o servidor ${guild.id}:`, error));
    }
  }
  events.cleanupExpiredReviewChannels(client).catch((error) => console.error('Falha ao limpar canais de revisao:', error));
  events.cleanupInactiveEventVoiceChannels(client)
    .then((result) => {
      if (result.deleted > 0 || result.failed > 0) {
        console.log(`[EVENTOS] Salas de voz antigas: ${result.deleted} excluida(s), ${result.occupied} ocupada(s), ${result.failed} falha(s).`);
      }
    })
    .catch((error) => console.error('Falha ao limpar salas de voz antigas:', error));
  events.recoverRunningEventsOnStartup(client)
    .then(async (result) => {
      if (result.checked > 0) {
        console.log(`[EVENTOS] Em andamento recuperados: ${result.restored}/${result.checked}; ${result.sessions} sessao(oes) retomada(s); ${result.failed} falha(s).`);
      }
      const eventIds = await events.repairMisroutedEventPublications(client);
      if (eventIds.length > 0) console.log(`[EVENTOS] Publicacoes movidas para ping-content: ${eventIds.length}.`);
    })
    .catch((error) => console.error('Falha ao recuperar eventos em andamento:', error));
  events.recoverInterruptedEventReviews(client)
    .then((result) => {
      if (result.checked > 0) {
        console.log(`[EVENTOS] Revisoes verificadas no inicio: ${result.recovered}/${result.checked}; ${result.failed} falha(s).`);
      }
      return events.reconcileEventWorkflowMessages(client);
    })
    .then((result) => {
      if (result.checked > 0) {
        console.log(`[EVENTOS] Mensagens sincronizadas no inicio: ${result.review} revisao, ${result.finance} financeiro, ${result.failed} falha(s).`);
      }
    })
    .catch((error) => console.error('Falha ao reconciliar mensagens de eventos:', error));
  void runTasks([
    backgroundTask(() => retiredContent.removeRetiredOneTimeContent(client), 'Falha ao remover campanha e anúncio de temporada antigos:'),
    backgroundTask(() => balanceIssueReport.upsertQuestionPanel(client), 'Falha ao publicar pergunta sobre erros de saldo:'),
    backgroundTask(() => balanceBackup.postDailyBackupIfNeeded(client), 'Falha ao postar backup diario de saldos:'),
    backgroundTask(() => campaigns.refreshActiveCampaignProgress(client), 'Falha ao atualizar progresso da campanha:'),
    backgroundTask(() => campaigns.processExpiredEventPayouts(client), 'Falha ao processar escolhas vencidas da campanha:'),
    backgroundTask(() => guildVerification.processIdentificationNoticeQueue(client), 'Falha ao processar avisos de regularizacao:'),
    backgroundTask(() => guildRemovalCampaign.processDueCampaigns(client), 'Falha ao processar campanhas de remocao da guild:'),
    backgroundTask(() => guildReverification.postReminderIfNeeded(client), 'Falha ao processar verificacao da guilda:'),
    backgroundTask(() => activityRoles.reconcileActivityRoles(client), 'Falha ao sincronizar cargos NOVO e CORE:'),
    backgroundTask(() => killFeed.pollKillFeed(client), 'Falha ao consultar killfeed:'),
    backgroundTask(() => missions.processDueReminders(client), 'Falha ao processar lembretes de missoes:'),
    backgroundTask(() => wtb.reconcileOrderMessages(client), 'Falha ao sincronizar anuncios do marketplace:'),
    backgroundTask(async () => {
      await missions.repairMissingMissionImages(client);
      await missions.reconcileMissionMessages(client);
    }, 'Falha ao recuperar mensagens de missoes:'),
    backgroundTask(() => contentPreview.disableOpenPreviews(client), 'Falha ao remover previa de conteudos desativada:'),
    backgroundTask(() => cleanupEventTempRoles(client), 'Falha ao limpar cargos temporarios de eventos:'),
    backgroundTask(() => mandatoryRules.enforceIfVoiceQuiet(client), 'Falha ao aplicar confirmação das novas regras:'),
    backgroundTask(() => mandatoryRules.updateAnnouncementMessage(client), 'Falha ao atualizar o aviso das novas regras:')
  ]);

  scheduleTaskGroups([
    {
      intervalMs: 60000,
      tasks: [
        backgroundTask(() => events.refreshRunningEventMessages(client), 'Falha ao atualizar eventos em andamento:'),
        backgroundTask(() => events.cleanupInactiveEventVoiceChannels(client), 'Falha ao limpar salas de voz antigas:'),
        backgroundTask(() => mandatoryRules.enforceIfVoiceQuiet(client), 'Falha ao aplicar confirmação das novas regras:')
      ]
    },
    { intervalMs: 30000, tasks: [backgroundTask(() => events.checkEventStartWarnings(client), 'Falha ao verificar avisos de eventos:')] },
    { intervalMs: 30000, tasks: [backgroundTask(() => giveaways.processDueGiveaways(client), 'Falha ao processar sorteios:')] },
    { intervalMs: 10000, tasks: [backgroundTask(() => constantPlayersRaffle.process(client), 'Falha ao processar o sorteio de jogadores constantes:')] },
    { intervalMs: 60000, tasks: [backgroundTask(() => missions.processDueReminders(client), 'Falha ao processar lembretes de missoes:')] },
    { intervalMs: 60000, tasks: [backgroundTask(() => killFeed.pollKillFeed(client), 'Falha ao consultar killfeed:')] },
    { intervalMs: 10 * 60 * 1000, tasks: [backgroundTask(() => campaigns.processExpiredEventPayouts(client), 'Falha ao processar escolhas vencidas da campanha:')] },
    { intervalMs: 10 * 60 * 1000, tasks: [backgroundTask(() => campaigns.refreshActiveCampaignProgress(client), 'Falha ao atualizar progresso da campanha:')] },
    { intervalMs: 10 * 60 * 1000, tasks: [backgroundTask(() => guildVerification.processIdentificationNoticeQueue(client), 'Falha ao processar avisos de regularizacao:')] },
    { intervalMs: 60 * 1000, tasks: [backgroundTask(() => guildRemovalCampaign.processDueCampaigns(client), 'Falha ao processar campanhas de remocao da guild:')] },
    { intervalMs: 60 * 60 * 1000, tasks: [backgroundTask(() => events.cleanupExpiredReviewChannels(client), 'Falha ao limpar canais de revisao:')] },
    {
      intervalMs: 60 * 60 * 1000,
      tasks: [
        backgroundTask(() => cleanupEventTempRoles(client), 'Falha ao limpar cargos temporarios de eventos:'),
        backgroundTask(() => balanceBackup.postDailyBackupIfNeeded(client), 'Falha ao postar backup diario de saldos:'),
        backgroundTask(() => operations.postDailyAdminReportIfNeeded(client), 'Falha ao enviar relatorio diario ADM:'),
        backgroundTask(() => dailyPveRanking.postDailyPveRankingIfNeeded(client), 'Falha ao publicar Top 5 PvE:'),
        backgroundTask(() => dailyPveRanking.postWeeklyRankingIfNeeded(client), 'Falha ao publicar ranking semanal de fama:')
      ]
    },
    {
      intervalMs: 60 * 60 * 1000,
      tasks: [
        backgroundTask(() => guildReverification.postReminderIfNeeded(client), 'Falha ao processar verificacao da guilda:'),
        backgroundTask(() => activityRoles.reconcileActivityRoles(client), 'Falha ao sincronizar cargos NOVO e CORE:'),
        backgroundTask(() => operations.postWeeklyAlbionReminderIfNeeded(client), 'Falha ao postar lembrete semanal Albion:'),
        backgroundTask(() => operations.postMonthlyInactivityPreviewIfNeeded(client), 'Falha ao postar previa mensal de inatividade:'),
        backgroundTask(() => voice.postWeeklyCoreAwardsIfNeeded(client), 'Falha ao publicar jogadores constantes:')
      ]
    }
  ]);
});

client.on('error', (error) => {
  if (isExpiredOrDuplicateInteraction(error)) return;
  console.error('Erro no client Discord:', error);
});

const webServer = startWebServer(client);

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
client.on('voiceStateUpdate', (_oldState, newState) => {
  mandatoryRules.enforceIfVoiceQuiet(newState.client).catch((error) => console.error('Falha ao verificar calls para as novas regras:', error));
});
client.on('voiceStateUpdate', (_oldState, newState) => {
  if (newState.id !== client.user.id || !newState.channelId) return;
  newState.disconnect('O bot nao deve permanecer em canais de voz').catch((error) => {
    console.error(`Falha ao retirar o bot da call no servidor ${newState.guild.id}:`, error);
  });
});
client.on('interactionCreate', handleInteraction);
client.on('channelDelete', temporaryVoice.handleChannelDelete);
client.on('messageCreate', (message) => {
  roamingSpring.handleMessage(message).catch((error) => console.error('Falha ao executar !roamingspring:', error));
  noGuildMemberCommand.handleMessage(message).catch((error) => console.error('Falha ao executar !noguildmember:', error));
  guildVerification.handleDirectNickReply(message).catch((error) => console.error('Falha ao tratar resposta de nick por DM:', error));
  missions.handleMissionMessage(message).catch((error) => console.error('Falha ao transformar mensagem em missao:', error));
  wtb.handleOrderMessage(message).catch((error) => console.error('Falha ao transformar mensagem em anuncio do marketplace:', error));
  mandatoryRules.handleStaffMessage(message).catch((error) => console.error('Falha ao publicar aviso obrigatório:', error));
});

process.on('unhandledRejection', (error) => {
  console.error('Unhandled rejection:', error);
});

process.on('uncaughtException', (error) => {
  console.error('Uncaught exception:', error);
  if (error?.code === 'ENFILE' || error?.cause?.code === 'ENFILE'
    || error?.code === 'EMFILE' || error?.cause?.code === 'EMFILE') {
    console.error('[PROCESSO] Limite temporario de descritores de arquivo atingido; mantendo o servidor em execucao.');
    return;
  }
  process.exit(1);
});

process.on('exit', (code) => {
  console.log(`[PROCESSO] Encerrando com codigo ${code}.`);
});

let shuttingDown = false;
function handleShutdownSignal(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.warn(`[PROCESSO] Sinal ${signal} recebido; encerrando conexao com o Discord.`);
  const forceExit = setTimeout(() => process.exit(0), 1500);
  webServer.close();
  Promise.resolve(client.destroy())
    .catch((error) => console.error('[PROCESSO] Falha no encerramento do client Discord:', error))
    .finally(() => {
      clearTimeout(forceExit);
      process.exit(0);
    });
}

process.once('SIGTERM', () => handleShutdownSignal('SIGTERM'));
process.once('SIGINT', () => handleShutdownSignal('SIGINT'));

console.log('[DISCORD] Iniciando conexao com o Gateway do Discord.');
client.login(env.requireEnv('DISCORD_TOKEN')).catch((error) => {
  console.error('Falha ao conectar o bot ao Discord:', error);
  webServer.close();
  process.exit(1);
});
