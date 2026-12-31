const http = require('node:http');
const ids = require('../config/ids');
const env = require('../config/env');
const { json, redirect, send, serveFile, streamFile } = require('./httpResponse');
const { publicBuildInfo } = require('../runtime/buildInfo');
const fame = require('../modules/albion/fame.service');
const operationalData = require('../modules/albion/operationalData.service');
const { baseEmbed, safeSend } = require('../utils/discord');
const { getDashboardData, publicFameRankings } = require('./dashboard.repository');
const { getPortalData } = require('./portal.repository');
const { changePortalParticipation } = require('./portal-events.service');
const { cancelPortalWithdraw, editPortalWithdraw, requestPortalWithdraw } = require('./portal-finance.service');
const { manageStaffEvent } = require('./staff-events.service');
const {
  canAccessPingContent, createStaffVisualEvent, deletePublishedConfiguration, pingContentBootstrap, savePublishedConfiguration, updatePublishedConfiguration,
  publishExpressEvent, manageEventSeries
} = require('./pingcontent.service');
const { debitStaffBalance, manageStaffWithdraw } = require('./staff-finance.service');
const { can } = require('../config/permissions');
const { getRegistrationQueue, manageStaffRegistration } = require('./staff-registration.service');
const { getMemberRosterData, manageMemberRoster } = require('./staff-member-roster.service');
const { getCommandIntelligenceData, getMemberIntelligenceData } = require('./command-intelligence.service');
const { getPrimeTimeData } = require('./primetime.service');
const { getRegearData, setRegearStatus } = require('./regear.service');
const constantPlayersRaffle = require('../modules/giveaways/constantPlayersRaffle.service');
const audit = require('../modules/audit/audit.repository');
const { getDatabase } = require('../database/connection');
const { completeOnboarding, ensureGuestMember, handleOnboardingIssue, onboardingConfigured } = require('./onboarding');
const { notFoundPage, renderBattleReportPage } = require('./battle-report.service');
const { getGuildRankings, PERIODS } = require('../modules/albion/guildKillboard.service');
const { createTotalBackup } = require('./totalBackup.service');
const {
  JOIN_OAUTH_STATE_COOKIE,
  JOIN_SESSION_COOKIE,
  JOIN_SESSION_MAX_AGE_SECONDS,
  OAUTH_STATE_COOKIE,
  OAUTH_STATE_MAX_AGE_SECONDS,
  PORTAL_MEMBER_MAX_AGE_SECONDS,
  PORTAL_PRIVILEGED_MAX_AGE_SECONDS,
  PORTAL_SESSION_COOKIE,
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
  clearCookie,
  cookie,
  createJoinSession,
  createOAuthState,
  createPortalSession,
  createSession,
  parseCookies,
  readJoinSession,
  readPortalSession,
  readSession,
  validateOAuthState
} = require('./auth');

const PORTAL_RETURN_COOKIE = 'notag_portal_return';
const STAFF_RETURN_COOKIE = 'notag_staff_return';
const ALLOWED_STAFF_ROLES = new Set([ids.roles.adm, ids.roles.staff, ids.roles.treasurer].filter(Boolean));
const REGISTRATION_REVIEW_ROLES = new Set([
  ids.roles.adm,
  ids.roles.staff,
  ids.roles.recruiter,
  ids.roles.caller
].filter(Boolean));
const PRIVILEGED_PORTAL_ROLES = new Set([
  ids.roles.adm,
  ids.roles.staff,
  ids.roles.treasurer,
  ids.roles.caller,
  ids.roles.recruiter
].filter(Boolean));
function avatarUrl(user) {
  if (!user.avatar) return null;
  return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=96`;
}

function runtimeHealth(client) {
  const discordReady = Boolean(client?.isReady?.());
  let databaseReady = false;
  try {
    databaseReady = getDatabase().prepare('SELECT 1 AS ok').get()?.ok === 1;
  } catch {
    databaseReady = false;
  }
  return {
    ok: discordReady && databaseReady,
    discord: discordReady ? 'ready' : 'not_ready',
    database: databaseReady ? 'ready' : 'not_ready'
  };
}

async function exchangeDiscordCode(code, redirectUri, fetchImpl = fetch) {
  const body = new URLSearchParams({
    client_id: env.discordClientId,
    client_secret: env.discordClientSecret,
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri
  });
  const tokenResponse = await fetchImpl('https://discord.com/api/v10/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body
  });
  if (!tokenResponse.ok) throw new Error(`Discord recusou o código OAuth (${tokenResponse.status}).`);
  const token = await tokenResponse.json();
  const userResponse = await fetchImpl('https://discord.com/api/v10/users/@me', {
    headers: { Authorization: `Bearer ${token.access_token}` }
  });
  if (!userResponse.ok) throw new Error(`Discord não retornou o usuário (${userResponse.status}).`);
  return { token, user: await userResponse.json() };
}

function readFormBody(req, limit = 4096) {
  return new Promise((resolve, reject) => {
    let body = '';
    let tooLarge = false;
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      if (tooLarge) return;
      body += chunk;
      if (Buffer.byteLength(body, 'utf8') > limit) {
        tooLarge = true;
        reject(new Error('Formulário muito grande.'));
      }
    });
    req.on('end', () => { if (!tooLarge) resolve(new URLSearchParams(body)); });
    req.on('error', reject);
  });
}

async function dashboardAccess(client, session) {
  if (!session || !client?.guilds) return { allowed: false, full: false, canReviewRegistrations: false, roles: [] };
  const guild = client.guilds.cache?.get(ids.guildId) || await client.guilds.fetch(ids.guildId);
  const member = guild.members.cache?.get(session.id) || await guild.members.fetch(session.id).catch(() => null);
  if (!member) return { allowed: false, full: false, canReviewRegistrations: false, roles: [] };
  const roles = [...member.roles.cache.keys()];
  const full = member.id === guild.ownerId || roles.some((roleId) => ALLOWED_STAFF_ROLES.has(roleId));
  const canReviewRegistrations = full || roles.some((roleId) => REGISTRATION_REVIEW_ROLES.has(roleId));
  return { allowed: canReviewRegistrations, full, canReviewRegistrations, roles, canDebit: full && can(member, 'withdrawBalance') };
}

async function sessionStillAuthorized(client, session) {
  return (await dashboardAccess(client, session)).full;
}

async function sessionIsGuildOwner(client, session) {
  if (!session?.id || !client?.guilds) return false;
  const guild = client.guilds.cache?.get(ids.guildId) || await client.guilds.fetch(ids.guildId).catch(() => null);
  return Boolean(guild && guild.ownerId === session.id);
}

async function sessionCanAccessPingContent(client, session) {
  if (!session || !client?.guilds) return false;
  const guild = client.guilds.cache?.get(ids.guildId) || await client.guilds.fetch(ids.guildId);
  const member = guild.members.cache?.get(session.id) || await guild.members.fetch(session.id).catch(() => null);
  return canAccessPingContent(guild, member);
}

async function commandAccess(client, session) {
  if (!session) return false;
  return env.commandAllowedUserIds.includes(String(session.id));
}

async function sessionCanAccessDashboard(client, session) {
  return (await dashboardAccess(client, session)).allowed;
}

async function portalAccess(client, discordId) {
  if (!discordId || !client?.guilds) return null;
  const guild = client.guilds.cache?.get(ids.guildId) || await client.guilds.fetch(ids.guildId);
  const member = guild.members.cache?.get(discordId) || await guild.members.fetch(discordId).catch(() => null);
  if (!member) return null;
  const roles = [...member.roles.cache.keys()];
  const full = member.id === guild.ownerId || roles.some((roleId) => ALLOWED_STAFF_ROLES.has(roleId));
  const staffAllowed = full || roles.some((roleId) => REGISTRATION_REVIEW_ROLES.has(roleId));
  const privileged = member.id === guild.ownerId || roles.some((roleId) => PRIVILEGED_PORTAL_ROLES.has(roleId));
  const accessLevel = member.roles.cache.has(ids.roles.member) || privileged ? 'member' : 'guest';
  return { accessLevel, privileged, roles, staffAllowed, full };
}

async function staffDashboardPayload(client, access) {
  const registrations = await getRegistrationQueue(client);
  const memberRoster = getMemberRosterData();
  if (access.full) return { ...getDashboardData(), registrations, memberRoster };
  return {
    generatedAt: new Date().toISOString(),
    freshness: registrations.map((row) => row.updated_at).filter(Boolean).sort().at(-1) || null,
    registrations,
    memberRoster,
    operations: { registrationsPending: registrations.filter((row) => ['pending', 'link_review', 'overdue', 'unregistered'].includes(row.queue_status)).length }
  };
}

// A refresh failure must not invalidate a committed staff action.
async function completedStaffAction(client, result) {
  try {
    return { result, dashboard: await staffDashboardPayload(client, { full: true }) };
  } catch (error) {
    console.warn('[painel] Consulta após operação concluída falhou', { code: error.code || error.name });
    return {
      result: { ...result, message: result.message + ' Atualize o painel. Não repita a operação.' },
      dashboard: null
    };
  }
}

function configuredForOAuth() {
  return Boolean(env.discordClientId && env.discordClientSecret && env.dashboardSessionSecret && env.dashboardBaseUrl);
}

function staffReturnDestination(value) {
  if (value === 'pingcontent') return '/pingcontent';
  if (value === 'bktotal') return '/bktotal';
  return '/dashboard';
}

function allowedStaffReturn(value) {
  return ['pingcontent', 'bktotal'].includes(value) ? value : null;
}

function renderTotalBackupPage(session) {
  const csrf = String(session?.csrf || '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
  return `<!doctype html>
<html lang="pt-BR">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Backup total NOTAG</title></head>
<body><main>
  <h1>Backup total NOTAG</h1>
  <p>Gera um snapshot consistente com SQLite, todos os CSVs, relatórios HTML por membro, reconciliação financeira, manifesto e hashes SHA-256.</p>
  <p><strong>Dados restritos:</strong> o pacote contém informações pessoais e financeiras. Guarde-o fora de pastas públicas.</p>
  <form method="post" action="/api/bktotal">
    <input type="hidden" name="csrf" value="${csrf}">
    <button type="submit">Gerar e baixar backup total</button>
  </form>
  <p>A geração pode levar algum tempo conforme o tamanho do banco. O arquivo temporário é removido do servidor ao concluir.</p>
</main></body></html>`;
}

async function notifyFameImport(client, session, result) {
  const summary = result.summary;
  const embed = baseEmbed(`Ranking de ${result.categoryLabel} atualizado`)
    .setColor(0x5865f2)
    .setDescription([
      `**${summary.players}** jogadores processados`,
      `**${summary.withPoints}** com pontuação`,
      `**${summary.unmatched}** aguardando vínculo`,
      `**${summary.missing}** ausentes nesta importação`,
      `**${summary.reductions}** reduções confirmadas`,
      '',
      `Importado por <@${session.id}>`
    ].join('\n'));
  return safeSend(client, ids.channels.notifications, {
    embeds: [embed],
    allowedMentions: { parse: [], users: [session.id], roles: [] }
  });
}

function createRequestHandler(client, options = {}) {
  const isProduction = env.nodeEnv === 'production';
  const secureCookie = isProduction || env.dashboardBaseUrl.startsWith('https://');
  const fetchImpl = options.fetchImpl || fetch;
  let totalBackupRunning = false;

  return async function handleRequest(req, res) {
    const url = new URL(req.url, env.dashboardBaseUrl);
    const cookies = parseCookies(req.headers.cookie);
    const session = readSession(cookies[SESSION_COOKIE], env.dashboardSessionSecret);
    const joinSession = readJoinSession(cookies[JOIN_SESSION_COOKIE], env.dashboardSessionSecret);
    const portalSession = readPortalSession(cookies[PORTAL_SESSION_COOKIE], env.dashboardSessionSecret);

    try {
      if (req.method === 'POST' && url.pathname === '/api/bktotal') {
        if (!session) return json(res, 401, { error: 'Sessão do dono necessária.' }, isProduction);
        if (!await sessionIsGuildOwner(client, session)) return json(res, 403, { error: 'Somente o dono da guilda pode gerar o backup total.' }, isProduction);
        const expectedOrigin = new URL(env.dashboardBaseUrl).origin;
        if (req.headers.origin !== expectedOrigin) return json(res, 403, { error: 'Origem inválida.' }, isProduction);
        if (!String(req.headers['content-type'] || '').startsWith('application/x-www-form-urlencoded')) {
          return json(res, 415, { error: 'Formato de formulário inválido.' }, isProduction);
        }
        const form = await readFormBody(req);
        if (!session.csrf || form.get('csrf') !== session.csrf) {
          return json(res, 403, { error: 'Sua sessão precisa ser renovada. Atualize a página e tente novamente.' }, isProduction);
        }
        if (totalBackupRunning) return json(res, 409, { error: 'Outro backup total já está em geração.' }, isProduction);

        totalBackupRunning = true;
        let backup;
        try {
          audit.createAuditLog({ type: 'total_backup_requested', actorId: session.id, reason: 'Geração manual pelo /bktotal' });
          backup = await createTotalBackup({ db: options.db || getDatabase(), actorId: session.id });
          audit.createAuditLog({
            type: 'total_backup_generated', actorId: session.id, reason: 'Backup total gerado com sucesso',
            metadata: {
              members: backup.manifest.members,
              tables: backup.manifest.tables.length,
              inconsistencies: backup.manifest.reconciliation.inconsistent,
              sqliteSha256: backup.manifest.sqliteSha256
            }
          });
          return await streamFile(res, 200, backup.filePath, {
            'Cache-Control': 'private, no-store, max-age=0',
            'Content-Disposition': `attachment; filename="${backup.fileName}"`,
            'Content-Length': String(backup.size),
            'Content-Type': 'application/zip',
            'Pragma': 'no-cache'
          }, isProduction, backup.cleanup);
        } finally {
          backup?.cleanup();
          totalBackupRunning = false;
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/join/complete') {
        if (!joinSession) return json(res, 401, { error: 'Sua sessão de entrada expirou. Comece novamente.' }, isProduction);
        const expectedOrigin = new URL(env.dashboardBaseUrl).origin;
        if (req.headers.origin !== expectedOrigin) return json(res, 403, { error: 'Origem inválida.' }, isProduction);
        if (!String(req.headers['content-type'] || '').startsWith('application/x-www-form-urlencoded')) {
          return json(res, 415, { error: 'Formato de formulário inválido.' }, isProduction);
        }
        const form = await readFormBody(req);
        if (form.get('csrf') !== joinSession.csrf) return json(res, 403, { error: 'Validação de segurança inválida.' }, isProduction);
        try {
          const result = await completeOnboarding(client, joinSession, form.get('albionName'), { fetchImpl });
          return json(res, 200, result, isProduction);
        } catch (error) {
          console.error('[ONBOARDING] Falha ao concluir cadastro:', error);
          const fallback = await handleOnboardingIssue(client, joinSession, form.get('albionName'), error);
          return json(res, 202, fallback, isProduction);
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/portal/events/participation') {
        if (!portalSession) return json(res, 401, { error: 'Entre com o Discord para acessar seu portal.' }, isProduction);
        const access = await portalAccess(client, portalSession.id);
        if (!access) return json(res, 403, { error: 'Você precisa estar no Discord da Notag.' }, isProduction);
        const expectedOrigin = new URL(env.dashboardBaseUrl).origin;
        if (req.headers.origin !== expectedOrigin) return json(res, 403, { error: 'Origem inválida.' }, isProduction);
        if (!String(req.headers['content-type'] || '').startsWith('application/x-www-form-urlencoded')) {
          return json(res, 415, { error: 'Formato de formulário inválido.' }, isProduction);
        }
        const form = await readFormBody(req);
        if (!portalSession.csrf || form.get('csrf') !== portalSession.csrf) {
          return json(res, 403, { error: 'Sua sessão precisa ser renovada. Saia e entre novamente.' }, isProduction);
        }
        try {
          const result = await changePortalParticipation(client, {
            discordId: portalSession.id,
            accessLevel: access.accessLevel,
            privileged: access.privileged,
            eventId: form.get('eventId'),
            action: form.get('action'),
            role: form.get('role'),
            slotIndex: form.get('slotIndex'),
            weaponKey: form.get('weaponKey')
          });
          const renewedPortal = createPortalSession(portalSession, env.dashboardSessionSecret, access);
          const renewedMaxAge = access.privileged ? PORTAL_PRIVILEGED_MAX_AGE_SECONDS : PORTAL_MEMBER_MAX_AGE_SECONDS;
          return json(res, 200, {
            result,
            portal: getPortalData(portalSession.id, access.accessLevel, access.privileged)
          }, isProduction, {
            'Set-Cookie': cookie(PORTAL_SESSION_COOKIE, renewedPortal, { maxAge: renewedMaxAge, secure: secureCookie })
          });
        } catch (error) {
          return json(res, Number(error.statusCode || 400), { error: error.message || 'Não foi possível atualizar sua participação.' }, isProduction);
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/portal/withdrawals') {
        if (!portalSession) return json(res, 401, { error: 'Entre com o Discord para acessar seu portal.' }, isProduction);
        const access = await portalAccess(client, portalSession.id);
        if (!access) return json(res, 403, { error: 'Você precisa estar no Discord da Notag.' }, isProduction);
        const expectedOrigin = new URL(env.dashboardBaseUrl).origin;
        if (req.headers.origin !== expectedOrigin) return json(res, 403, { error: 'Origem inválida.' }, isProduction);
        if (!String(req.headers['content-type'] || '').startsWith('application/x-www-form-urlencoded')) {
          return json(res, 415, { error: 'Formato de formulário inválido.' }, isProduction);
        }
        const form = await readFormBody(req);
        if (!portalSession.csrf || form.get('csrf') !== portalSession.csrf) {
          return json(res, 403, { error: 'Sua sessão precisa ser renovada. Saia e entre novamente.' }, isProduction);
        }
        try {
          const result = await requestPortalWithdraw(client, {
            discordId: portalSession.id,
            rawAmount: form.get('amount'),
            note: form.get('note')
          });
          const renewedPortal = createPortalSession(portalSession, env.dashboardSessionSecret, access);
          const renewedMaxAge = access.privileged ? PORTAL_PRIVILEGED_MAX_AGE_SECONDS : PORTAL_MEMBER_MAX_AGE_SECONDS;
          return json(res, 200, {
            result,
            portal: getPortalData(portalSession.id, access.accessLevel, access.privileged)
          }, isProduction, {
            'Set-Cookie': cookie(PORTAL_SESSION_COOKIE, renewedPortal, { maxAge: renewedMaxAge, secure: secureCookie })
          });
        } catch (error) {
          return json(res, Number(error.statusCode || 400), { error: error.message || 'Não foi possível solicitar o saque.' }, isProduction);
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/portal/withdrawals/manage') {
        if (!portalSession) return json(res, 401, { error: 'Entre com o Discord para acessar seu portal.' }, isProduction);
        const access = await portalAccess(client, portalSession.id);
        if (!access) return json(res, 403, { error: 'Você precisa estar no Discord da Notag.' }, isProduction);
        const expectedOrigin = new URL(env.dashboardBaseUrl).origin;
        if (req.headers.origin !== expectedOrigin) return json(res, 403, { error: 'Origem inválida.' }, isProduction);
        if (!String(req.headers['content-type'] || '').startsWith('application/x-www-form-urlencoded')) {
          return json(res, 415, { error: 'Formato de formulário inválido.' }, isProduction);
        }
        const form = await readFormBody(req);
        if (!portalSession.csrf || form.get('csrf') !== portalSession.csrf) {
          return json(res, 403, { error: 'Sua sessão precisa ser renovada. Atualize a página e tente novamente.' }, isProduction);
        }
        try {
          const action = form.get('action');
          const input = {
            discordId: portalSession.id,
            requestId: form.get('requestId'),
            rawAmount: form.get('amount'),
            note: form.get('note')
          };
          let result;
          if (action === 'edit') result = await editPortalWithdraw(client, input);
          else if (action === 'cancel') result = await cancelPortalWithdraw(client, input);
          else {
            const error = new Error('Ação de saque inválida.');
            error.statusCode = 400;
            throw error;
          }
          const renewedPortal = createPortalSession(portalSession, env.dashboardSessionSecret, access);
          const renewedMaxAge = access.privileged ? PORTAL_PRIVILEGED_MAX_AGE_SECONDS : PORTAL_MEMBER_MAX_AGE_SECONDS;
          return json(res, 200, {
            result,
            portal: getPortalData(portalSession.id, access.accessLevel, access.privileged)
          }, isProduction, {
            'Set-Cookie': cookie(PORTAL_SESSION_COOKIE, renewedPortal, { maxAge: renewedMaxAge, secure: secureCookie })
          });
        } catch (error) {
          return json(res, Number(error.statusCode || 400), { error: error.message || 'Não foi possível alterar o saque.' }, isProduction);
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/staff/balance-debits') {
        if (!session) return json(res, 401, { error: 'Sessão da staff necessária.' }, isProduction);
        if (!(await dashboardAccess(client, session)).canDebit) {
          return json(res, 403, { error: 'Sem permissão para debitar saldos.' }, isProduction);
        }
        if (req.headers.origin !== new URL(env.dashboardBaseUrl).origin) {
          return json(res, 403, { error: 'Origem inválida.' }, isProduction);
        }
        if (!String(req.headers['content-type'] || '').startsWith('application/x-www-form-urlencoded')) {
          return json(res, 415, { error: 'Formato de formulário inválido.' }, isProduction);
        }
        const form = await readFormBody(req);
        if (!session.csrf || form.get('csrf') !== session.csrf) {
          return json(res, 403, { error: 'Validação de segurança inválida.' }, isProduction);
        }
        try {
          const result = await debitStaffBalance(client, {
            actorId: session.id, userId: form.get('userId'), amount: form.get('amount'),
            reason: form.get('reason'), confirmation: form.get('confirmation'), requestId: form.get('requestId')
          });
          return json(res, 200, { result }, isProduction);
        } catch (error) {
          const statusCode = error.code === 'FINANCE_ALREADY_APPLIED' ? 409 : error.statusCode || 400;
          return json(res, statusCode, { error: error.message, code: error.code }, isProduction);
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/staff/withdrawals') {
        if (!session) return json(res, 401, { error: 'Sessão da staff necessária.' }, isProduction);
        if (!await sessionStillAuthorized(client, session)) return json(res, 403, { error: 'Acesso de staff necessário.' }, isProduction);
        const expectedOrigin = new URL(env.dashboardBaseUrl).origin;
        if (req.headers.origin !== expectedOrigin) return json(res, 403, { error: 'Origem inválida.' }, isProduction);
        if (!String(req.headers['content-type'] || '').startsWith('application/x-www-form-urlencoded')) {
          return json(res, 415, { error: 'Formato de formulário inválido.' }, isProduction);
        }
        const form = await readFormBody(req);
        if (!session.csrf || form.get('csrf') !== session.csrf) {
          return json(res, 403, { error: 'Sua sessão precisa ser renovada. Atualize a página e tente novamente.' }, isProduction);
        }
        try {
          const result = await manageStaffWithdraw(client, {
            expectedAmount: form.get('expectedAmount'),
            actorId: session.id,
            requestId: form.get('requestId'),
            action: form.get('action')
          });
          const renewedSession = createSession(session, env.dashboardSessionSecret);
          return json(res, 200, await completedStaffAction(client, result), isProduction, {
            'Set-Cookie': cookie(SESSION_COOKIE, renewedSession, { maxAge: SESSION_MAX_AGE_SECONDS, secure: secureCookie })
          });
        } catch (error) {
          return json(res, Number(error.statusCode || 400), { error: error.message || 'Não foi possível atualizar o saque.' }, isProduction);
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/staff/events') {
        if (!session) return json(res, 401, { error: 'Sessao da staff necessaria.' }, isProduction);
        if (!await sessionStillAuthorized(client, session)) return json(res, 403, { error: 'Acesso de staff necessario.' }, isProduction);
        const expectedOrigin = new URL(env.dashboardBaseUrl).origin;
        if (req.headers.origin !== expectedOrigin) return json(res, 403, { error: 'Origem invalida.' }, isProduction);
        if (!String(req.headers['content-type'] || '').startsWith('application/x-www-form-urlencoded')) {
          return json(res, 415, { error: 'Formato de formulario invalido.' }, isProduction);
        }
        const form = await readFormBody(req, 16 * 1024);
        if (!session.csrf || form.get('csrf') !== session.csrf) {
          return json(res, 403, { error: 'Sua sessao precisa ser renovada. Atualize a pagina e tente novamente.' }, isProduction);
        }
        try {
          const result = await manageStaffEvent(client, {
            actorId: session.id,
            action: form.get('action'),
            eventId: form.get('eventId'),
            revision: form.get('revision'),
            contentType: form.get('contentType'),
            title: form.get('title'),
            description: form.get('description'),
            location: form.get('location'),
            scheduledTime: form.get('scheduledTime'),
            audience: form.get('audience'),
            tankSlots: form.get('tankSlots'),
            healerSlots: form.get('healerSlots'),
            supportSlots: form.get('supportSlots'),
            dpsSlots: form.get('dpsSlots'),
            lootTotal: form.get('lootTotal'),
            repair: form.get('repair'),
            silverBags: form.get('silverBags'),
            taxPercent: form.get('taxPercent'),
            evidenceNotes: form.get('evidenceNotes'),
            reason: form.get('reason')
          });
          const renewedSession = createSession(session, env.dashboardSessionSecret);
          return json(res, 200, await completedStaffAction(client, result), isProduction, {
            'Set-Cookie': cookie(SESSION_COOKIE, renewedSession, { maxAge: SESSION_MAX_AGE_SECONDS, secure: secureCookie })
          });
        } catch (error) {
          return json(res, Number(error.statusCode || 400), { error: error.message || 'Nao foi possivel atualizar o evento.' }, isProduction);
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/staff/registrations') {
        if (!session) return json(res, 401, { error: 'Sessão da staff necessária.' }, isProduction);
        const access = await dashboardAccess(client, session);
        if (!access.canReviewRegistrations) return json(res, 403, { error: 'Acesso de cadastro necessário.' }, isProduction);
        const expectedOrigin = new URL(env.dashboardBaseUrl).origin;
        if (req.headers.origin !== expectedOrigin) return json(res, 403, { error: 'Origem inválida.' }, isProduction);
        if (!String(req.headers['content-type'] || '').startsWith('application/x-www-form-urlencoded')) {
          return json(res, 415, { error: 'Formato de formulário inválido.' }, isProduction);
        }
        const form = await readFormBody(req, 16 * 1024);
        if (!session.csrf || form.get('csrf') !== session.csrf) {
          return json(res, 403, { error: 'Sua sessão precisa ser renovada. Atualize a página e tente novamente.' }, isProduction);
        }
        try {
          const result = await manageStaffRegistration(client, {
            actorId: session.id,
            action: form.get('action'),
            discordId: form.get('discordId'),
            albionName: form.get('albionName'),
            reason: form.get('reason'),
            note: form.get('note')
          }, { fetchImpl });
          const renewedSession = createSession(session, env.dashboardSessionSecret);
          return json(res, 200, {
            result,
            dashboard: form.get('action') === 'preview' ? null : await staffDashboardPayload(client, access)
          }, isProduction, {
            'Set-Cookie': cookie(SESSION_COOKIE, renewedSession, { maxAge: SESSION_MAX_AGE_SECONDS, secure: secureCookie })
          });
        } catch (error) {
          return json(res, Number(error.statusCode || 400), { error: error.message || 'Não foi possível atualizar o cadastro.' }, isProduction);
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/staff/member-roster') {
        if (!session) return json(res, 401, { error: 'Sessão da staff necessária.' }, isProduction);
        const access = await dashboardAccess(client, session);
        if (!access.canReviewRegistrations) return json(res, 403, { error: 'Acesso de cadastro necessário.' }, isProduction);
        const expectedOrigin = new URL(env.dashboardBaseUrl).origin;
        if (req.headers.origin !== expectedOrigin) return json(res, 403, { error: 'Origem inválida.' }, isProduction);
        if (!String(req.headers['content-type'] || '').startsWith('application/x-www-form-urlencoded')) {
          return json(res, 415, { error: 'Formato de formulário inválido.' }, isProduction);
        }
        const form = await readFormBody(req, 640 * 1024);
        if (!session.csrf || form.get('csrf') !== session.csrf) {
          return json(res, 403, { error: 'Sua sessão precisa ser renovada. Atualize a página e tente novamente.' }, isProduction);
        }
        try {
          const result = await manageMemberRoster({
            actorId: session.id,
            action: form.get('action'),
            sourceName: form.get('sourceName'),
            rosterText: form.get('rosterText')
          }, { client });
          const renewedSession = createSession(session, env.dashboardSessionSecret);
          return json(res, 200, {
            result,
            dashboard: form.get('action') === 'preview' ? null : await staffDashboardPayload(client, access)
          }, isProduction, {
            'Set-Cookie': cookie(SESSION_COOKIE, renewedSession, { maxAge: SESSION_MAX_AGE_SECONDS, secure: secureCookie })
          });
        } catch (error) {
          return json(res, Number(error.statusCode || 400), { error: error.message || 'Não foi possível atualizar a lista de membros.' }, isProduction);
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/sorteio240926/confirm') {
        const identity = portalSession || session;
        if (!identity) return json(res, 401, { error: 'Entre com o Discord para confirmar seu prêmio.' }, isProduction);
        const access = await portalAccess(client, identity.id);
        if (!access) return json(res, 403, { error: 'Entre no servidor da NoTag com sua conta vencedora.' }, isProduction);
        const expectedOrigin = new URL(env.dashboardBaseUrl).origin;
        if (req.headers.origin !== expectedOrigin) return json(res, 403, { error: 'Origem inválida.' }, isProduction);
        if (!String(req.headers['content-type'] || '').startsWith('application/x-www-form-urlencoded')) {
          return json(res, 415, { error: 'Formato de formulário inválido.' }, isProduction);
        }
        const form = await readFormBody(req);
        if (!identity.csrf || form.get('csrf') !== identity.csrf) return json(res, 403, { error: 'Sua sessão precisa ser renovada.' }, isProduction);
        try {
          const state = constantPlayersRaffle.confirmPrize({ discordId: identity.id, slotNumber: form.get('slot') });
          return json(res, 200, { state }, isProduction);
        } catch (error) {
          return json(res, Number(error.statusCode || 400), { error: error.message || 'Não foi possível confirmar o prêmio.' }, isProduction);
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/staff/albion-data') {
        if (!session) return json(res, 401, { error: 'Sessão da staff necessária.' }, isProduction);
        const access = await dashboardAccess(client, session);
        if (!access.full) return json(res, 403, { error: 'Acesso completo da staff necessário.' }, isProduction);
        const expectedOrigin = new URL(env.dashboardBaseUrl).origin;
        if (req.headers.origin !== expectedOrigin) return json(res, 403, { error: 'Origem inválida.' }, isProduction);
        if (!String(req.headers['content-type'] || '').startsWith('application/x-www-form-urlencoded')) {
          return json(res, 415, { error: 'Formato de formulário inválido.' }, isProduction);
        }
        const form = await readFormBody(req, 640 * 1024);
        if (!session.csrf || form.get('csrf') !== session.csrf) {
          return json(res, 403, { error: 'Sua sessão precisa ser renovada. Atualize a página e tente novamente.' }, isProduction);
        }
        try {
          if (form.get('action') === 'preview') {
            const preview = operationalData.previewOperationalData(form.get('text'), {
              kind: form.get('kind'), sourceName: form.get('sourceName'), actorId: session.id
            });
            const previewId = operationalData.savePreview(preview);
            return json(res, 200, {
              previewId, kind: preview.kind, kindLabel: preview.kindLabel,
              previousImport: preview.previousImport, summary: preview.summary,
              errors: preview.errors.slice(0, 30), rows: preview.rows.slice(0, 250)
            }, isProduction);
          }
          if (form.get('action') === 'confirm') {
            const result = operationalData.confirmPreview(form.get('previewId'), session.id);
            return json(res, 200, { result, dashboard: await staffDashboardPayload(client, access) }, isProduction);
          }
          return json(res, 400, { error: 'Ação de importação inválida.' }, isProduction);
        } catch (error) {
          return json(res, Number(error.statusCode || 400), { error: error.message || 'Não foi possível importar os dados.' }, isProduction);
        }
      }
      if (req.method === 'POST' && url.pathname.startsWith('/api/fame/')) {
        if (!session) return json(res, 401, { error: 'Sessão da staff necessária.' }, isProduction);
        if (!await sessionStillAuthorized(client, session)) return json(res, 403, { error: 'Acesso de staff necessário.' }, isProduction);
        const expectedOrigin = new URL(env.dashboardBaseUrl).origin;
        if (req.headers.origin !== expectedOrigin) return json(res, 403, { error: 'Origem inválida.' }, isProduction);
        if (!String(req.headers['content-type'] || '').startsWith('application/x-www-form-urlencoded')) {
          return json(res, 415, { error: 'Formato de formulário inválido.' }, isProduction);
        }
        const form = await readFormBody(req, 512 * 1024);
        if (!session.csrf || form.get('csrf') !== session.csrf) {
          return json(res, 403, { error: 'Sua sessão precisa ser renovada. Saia e entre novamente.' }, isProduction);
        }

        if (url.pathname === '/api/fame/import/preview') {
          try {
            const preview = fame.previewCategoryFame(form.get('text'), {
              category: form.get('category'),
              sourceName: form.get('sourceName'),
              actorId: session.id
            });
            const previewId = fame.savePreview(preview);
            return json(res, 200, {
              previewId,
              category: preview.category,
              categoryLabel: preview.categoryLabel,
              summary: preview.summary,
              errors: preview.errors.slice(0, 30),
              missing: preview.missing.slice(0, 30),
              rows: preview.rows.slice(0, 250)
            }, isProduction);
          } catch (error) {
            return json(res, 400, { error: error.message || 'Não foi possível analisar a tabela.' }, isProduction);
          }
        }

        if (url.pathname === '/api/fame/import/confirm') {
          try {
            const preview = fame.getPreview(form.get('previewId'));
            if (preview.actorId !== session.id) return json(res, 403, { error: 'Esta prévia pertence a outra sessão.' }, isProduction);
            const result = fame.applyCategoryPreview(preview, { confirmReductions: form.get('confirmReductions') === 'true' });
            fame.cancelPreview(form.get('previewId'));
            await notifyFameImport(client, session, result);
            return json(res, 200, result, isProduction);
          } catch (error) {
            return json(res, 400, { error: error.message || 'Não foi possível confirmar a importação.' }, isProduction);
          }
        }

        if (url.pathname === '/api/fame/import/undo') {
          try {
            const result = fame.undoLatestCategoryImport(form.get('category'), session.id);
            return json(res, 200, result, isProduction);
          } catch (error) {
            return json(res, 400, { error: error.message || 'Não foi possível desfazer a importação.' }, isProduction);
          }
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/staff/pingcontent') {
        if (!session) return json(res, 401, { error: 'Sessão da staff necessária.' }, isProduction);
        if (!await sessionCanAccessPingContent(client, session)) return json(res, 403, { error: 'Acesso de Caller, Staff ou ADM necessário.' }, isProduction);
        const expectedOrigin = new URL(env.dashboardBaseUrl).origin;
        if (req.headers.origin !== expectedOrigin) return json(res, 403, { error: 'Origem inválida.' }, isProduction);
        if (!String(req.headers['content-type'] || '').startsWith('application/x-www-form-urlencoded')) {
          return json(res, 415, { error: 'Formato de formulário inválido.' }, isProduction);
        }
        const form = await readFormBody(req, 64 * 1024);
        if (!session.csrf || form.get('csrf') !== session.csrf) {
          return json(res, 403, { error: 'Sua sessão precisa ser renovada. Atualize a página e tente novamente.' }, isProduction);
        }
        try {
          if (form.get('action') === 'save_config') {
            return json(res, 200, { result: savePublishedConfiguration(session.id, form.get('eventId'), form.get('name')) }, isProduction);
          }
          if (form.get('action') === 'delete_config') {
            return json(res, 200, { result: deletePublishedConfiguration(session.id, form.get('templateId'), form.get('revision')) }, isProduction);
          }
          const configAction = form.get('action');
          if (configAction?.startsWith('series_')) {
            const input = JSON.parse(form.get('payload') || '{}');
            const result = await manageEventSeries(client, session.id, configAction.slice(7), input);
            return json(res, 200, { result }, isProduction);
          }
          if (['publish_express', 'check_express'].includes(configAction)) {
            const fields = Object.fromEntries(['templateId', 'revision', 'date', 'time', 'description', 'tank', 'healer', 'support', 'dps']
              .map((key) => [key, form.get(key)]));
            const result = await publishExpressEvent(client, { ...fields, actorId: session.id, check: configAction === 'check_express' });
            return json(res, result.published ? 200 : 202, { result }, isProduction);
          }
          if (['update_config', 'duplicate_config'].includes(configAction)) {
            const values = Object.fromEntries(['name', 'title', 'location', 'description', 'favoriteTime']
              .filter((key) => form.has(key)).map((key) => [key, form.get(key)]));
            const result = updatePublishedConfiguration(session.id, form.get('templateId'), form.get('revision'), values, configAction === 'duplicate_config');
            return json(res, 200, { result }, isProduction);
          }
          const result = await createStaffVisualEvent(client, {
            actorId: session.id,
            requestId: form.get('requestId'),
            waitMinutes: form.get('waitMinutes'),
            contentType: form.get('contentType'),
            title: form.get('title'),
            description: form.get('description'),
            scheduledTime: form.get('scheduledTime'),
            location: form.get('location'),
            audience: form.get('audience'),
            tier: form.get('tier'),
            enchantment: form.get('enchantment'),
            quality: form.get('quality'),
            itemPower: form.get('itemPower'),
            lootRules: form.get('lootRules'),
            consumables: form.get('consumables'),
            mount: form.get('mount'),
            slots: form.get('slots'),
            dpsPool: form.get('dpsPool'),
            dpsPolicy: form.get('dpsPolicy')
          });
          const renewedSession = createSession(session, env.dashboardSessionSecret);
          return json(res, 200, { result }, isProduction, {
            'Set-Cookie': cookie(SESSION_COOKIE, renewedSession, { maxAge: SESSION_MAX_AGE_SECONDS, secure: secureCookie })
          });
        } catch (error) {
          return json(res, Number(error.statusCode || 400), { error: error.message || 'Não foi possível criar o evento.' }, isProduction);
        }
      }
      if (req.method === 'POST' && url.pathname === '/api/regear/status') {
        if (!portalSession) return json(res, 401, { error: 'Entre com o Discord para gerenciar o regear.' }, isProduction);
        const access = await portalAccess(client, portalSession.id);
        if (!access?.full) return json(res, 403, { error: 'Acesso de Staff ou ADM necessário.' }, isProduction);
        const expectedOrigin = new URL(env.dashboardBaseUrl).origin;
        if (req.headers.origin !== expectedOrigin) return json(res, 403, { error: 'Origem inválida.' }, isProduction);
        if (!String(req.headers['content-type'] || '').startsWith('application/x-www-form-urlencoded')) {
          return json(res, 415, { error: 'Formato de formulário inválido.' }, isProduction);
        }
        const form = await readFormBody(req);
        if (!portalSession.csrf || form.get('csrf') !== portalSession.csrf) {
          return json(res, 403, { error: 'Sua sessão precisa ser renovada. Atualize a página e tente novamente.' }, isProduction);
        }
        try {
          const result = setRegearStatus(options.db || getDatabase(), {
            eventId: form.get('eventId'),
            status: form.get('status'),
            actorId: portalSession.id
          });
          const payload = await getRegearData(client, portalSession.id, {
            staff: true,
            canManage: true,
            db: options.db || getDatabase()
          });
          const renewedPortal = createPortalSession(portalSession, env.dashboardSessionSecret, access);
          const renewedMaxAge = access.privileged ? PORTAL_PRIVILEGED_MAX_AGE_SECONDS : PORTAL_MEMBER_MAX_AGE_SECONDS;
          return json(res, 200, { result, regear: { ...payload, csrf: portalSession.csrf } }, isProduction, {
            'Set-Cookie': cookie(PORTAL_SESSION_COOKIE, renewedPortal, { maxAge: renewedMaxAge, secure: secureCookie })
          });
        } catch (error) {
          return json(res, Number(error.statusCode || 400), { error: error.message || 'Não foi possível atualizar o regear.' }, isProduction);
        }
      }
      if (req.method !== 'GET') {
        send(res, 405, 'Método não permitido.', { Allow: 'GET', 'Content-Type': 'text/plain; charset=utf-8' }, isProduction);
        return;
      }
      if (url.pathname === '/') return serveFile(res, 'index.html', isProduction, 'public, max-age=300');
      if (url.pathname === '/cartilha') return serveFile(res, 'cartilha.html', isProduction, 'public, max-age=300');
      if (url.pathname === '/rotina') return serveFile(res, 'rotina.html', isProduction, 'public, max-age=300');
      if (url.pathname === '/minigame') return serveFile(res, 'minigame.html', isProduction, 'public, max-age=300');
      if (url.pathname === '/killboardguilds') return serveFile(res, 'killboardguilds.html', isProduction, 'public, max-age=300');
      if (url.pathname === '/SilverFarmBR') {
        return serveFile(res, 'silverfarmbr.html', isProduction, 'public, max-age=300', {
          'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self' https://discord.com"
        });
      }
      if (url.pathname === '/sorteio' || url.pathname === '/sorteio-loot') {
        return redirect(res, '/?sorteio=encerrado', {}, isProduction);
      }
      if (url.pathname === '/sorteio240926') {
        return serveFile(res, 'sorteio240926.html', isProduction, 'public, max-age=300', {
          'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
        });
      }
      const raffleImage = url.pathname.match(/^\/sorteio-imagem-([123])\.png$/);
      if (raffleImage) {
        return serveFile(res, `assets/sorteio-imagem-${raffleImage[1]}.png`, isProduction, 'public, max-age=86400');
      }
      const battleRoute = url.pathname.match(/^\/batalhas\/(\d+)$/);
      if (battleRoute) {
        const page = renderBattleReportPage(battleRoute[1], options.db);
        return send(res, page ? 200 : 404, page || notFoundPage(), {
          'Cache-Control': page ? 'public, max-age=300' : 'private, no-store',
          'Content-Type': 'text/html; charset=utf-8'
        }, isProduction);
      }
      if (url.pathname === '/api/public/rankings') {
        return json(res, 200, publicFameRankings(5), isProduction);
      }
      if (url.pathname === '/api/public/killboardguilds') {
        const period = url.searchParams.get('period') || '24h';
        if (!PERIODS[period]) return json(res, 400, { error: 'Período inválido.' }, isProduction);
        return json(res, 200, getGuildRankings(period, { db: options.db }), isProduction, {
          'Cache-Control': 'public, max-age=60'
        });
      }
      if (url.pathname === '/api/sorteio') {
        return json(res, 410, { error: 'Este sorteio foi encerrado.' }, isProduction);
      }
      if (url.pathname === '/api/public/sorteio240926') {
        const identity = portalSession || session;
        return json(res, 200, {
          state: constantPlayersRaffle.getState(identity?.id || null),
          viewer: { authenticated: Boolean(identity), csrf: identity?.csrf || null }
        }, isProduction, { 'Cache-Control': 'no-store' });
      }
      if (url.pathname === '/sorteio/verificar') {
        return redirect(res, '/?sorteio=encerrado', {}, isProduction);
      }
      if (url.pathname === '/join') {
        if (!joinSession) return redirect(res, '/?join=required', {}, isProduction);
        return serveFile(res, 'join.html', isProduction, 'private, no-store');
      }
      if (url.pathname === '/dashboard') {
        if (!session && portalSession && await sessionCanAccessDashboard(client, portalSession)) {
          const access = await portalAccess(client, portalSession.id);
          const sessionToken = createSession({ ...portalSession, roles: access?.roles || portalSession.roles }, env.dashboardSessionSecret);
          return redirect(res, '/dashboard', {
            'Set-Cookie': cookie(SESSION_COOKIE, sessionToken, { maxAge: SESSION_MAX_AGE_SECONDS, secure: secureCookie })
          }, isProduction);
        }
        if (!session) return redirect(res, '/?login=required', {}, isProduction);
        if (!await sessionCanAccessDashboard(client, session)) {
          return redirect(res, '/?auth=forbidden', { 'Set-Cookie': clearCookie(SESSION_COOKIE, secureCookie) }, isProduction);
        }
        return serveFile(res, 'dashboard.html', isProduction, 'private, no-store');
      }
      if (url.pathname === '/bktotal') {
        if (!session) return redirect(res, '/auth/discord?return=bktotal', {}, isProduction);
        if (!await sessionIsGuildOwner(client, session)) {
          return redirect(res, '/?auth=forbidden', { 'Set-Cookie': clearCookie(SESSION_COOKIE, secureCookie) }, isProduction);
        }
        return send(res, 200, renderTotalBackupPage(session), {
          'Cache-Control': 'private, no-store, max-age=0',
          'Content-Type': 'text/html; charset=utf-8',
          'Pragma': 'no-cache'
        }, isProduction);
      }
      if (url.pathname === '/regear') {
        if (!portalSession && session) {
          const access = await portalAccess(client, session.id);
          if (access) {
            const portalToken = createPortalSession(session, env.dashboardSessionSecret, access);
            const portalMaxAge = access.privileged ? PORTAL_PRIVILEGED_MAX_AGE_SECONDS : PORTAL_MEMBER_MAX_AGE_SECONDS;
            return redirect(res, '/regear', {
              'Set-Cookie': cookie(PORTAL_SESSION_COOKIE, portalToken, { maxAge: portalMaxAge, secure: secureCookie })
            }, isProduction);
          }
        }
        if (!portalSession) return redirect(res, '/join/discord', {}, isProduction);
        const access = await portalAccess(client, portalSession.id);
        if (!access || (access.accessLevel !== 'member' && !access.staffAllowed)) {
          return redirect(res, '/?portal=forbidden', {}, isProduction);
        }
        return serveFile(res, 'regear.html', isProduction, 'private, no-store');
      }
      if (url.pathname === '/pingcontent') {
        if (!session && portalSession && await sessionCanAccessPingContent(client, portalSession)) {
          const access = await portalAccess(client, portalSession.id);
          const sessionToken = createSession({ ...portalSession, roles: access?.roles || portalSession.roles }, env.dashboardSessionSecret);
          return redirect(res, '/pingcontent', {
            'Set-Cookie': cookie(SESSION_COOKIE, sessionToken, { maxAge: SESSION_MAX_AGE_SECONDS, secure: secureCookie })
          }, isProduction);
        }
        if (!session) return redirect(res, '/auth/discord?return=pingcontent', {}, isProduction);
        if (!await sessionCanAccessPingContent(client, session)) {
          return redirect(res, '/?auth=forbidden', { 'Set-Cookie': clearCookie(SESSION_COOKIE, secureCookie) }, isProduction);
        }
        return serveFile(res, 'pingcontent.html', isProduction, 'private, no-store');
      }
      if (url.pathname.toLowerCase() === '/primetimeanalyzer') {
        return redirect(res, '/primetime', {}, isProduction);
      }
      if (url.pathname === '/primetime') {
        if (!session && portalSession && await sessionCanAccessDashboard(client, portalSession)) {
          const access = await portalAccess(client, portalSession.id);
          const sessionToken = createSession({ ...portalSession, roles: access?.roles || portalSession.roles }, env.dashboardSessionSecret);
          return redirect(res, '/primetime', {
            'Set-Cookie': cookie(SESSION_COOKIE, sessionToken, { maxAge: SESSION_MAX_AGE_SECONDS, secure: secureCookie })
          }, isProduction);
        }
        if (!session) return redirect(res, '/?login=required', {}, isProduction);
        if (!await sessionStillAuthorized(client, session)) {
          return redirect(res, '/?auth=forbidden', { 'Set-Cookie': clearCookie(SESSION_COOKIE, secureCookie) }, isProduction);
        }
        return serveFile(res, 'primetime.html', isProduction, 'private, no-store');
      }
      if (url.pathname === '/comando') {
        if (!session) return redirect(res, '/?login=required', {}, isProduction);
        if (!await commandAccess(client, session)) {
          return redirect(res, '/?auth=forbidden', {}, isProduction);
        }
        return serveFile(res, 'command.html', isProduction, 'private, no-store');
      }
      if (url.pathname === '/intelligence' || url.pathname === '/notagintelligence') {
        if (session && await commandAccess(client, session)) return redirect(res, '/intelligence/staff', {}, isProduction);
        if (portalSession && await commandAccess(client, portalSession)) {
          const sessionToken = createSession(portalSession, env.dashboardSessionSecret);
          return redirect(res, '/intelligence/staff', {
            'Set-Cookie': cookie(SESSION_COOKIE, sessionToken, { maxAge: SESSION_MAX_AGE_SECONDS, secure: secureCookie })
          }, isProduction);
        }
        if (portalSession && await portalAccess(client, portalSession.id)) return redirect(res, '/intelligence/membro', {}, isProduction);
        if (session) {
          const access = await portalAccess(client, session.id);
          if (access) {
            const portalToken = createPortalSession(session, env.dashboardSessionSecret, access);
            const portalMaxAge = access.privileged ? PORTAL_PRIVILEGED_MAX_AGE_SECONDS : PORTAL_MEMBER_MAX_AGE_SECONDS;
            return redirect(res, '/intelligence/membro', {
              'Set-Cookie': cookie(PORTAL_SESSION_COOKIE, portalToken, { maxAge: portalMaxAge, secure: secureCookie })
            }, isProduction);
          }
        }
        return redirect(res, '/join/discord', {}, isProduction);
      }
      if (url.pathname === '/intelligence/staff') {
        if (!session && portalSession && await commandAccess(client, portalSession)) {
          const sessionToken = createSession(portalSession, env.dashboardSessionSecret);
          return redirect(res, '/intelligence/staff', {
            'Set-Cookie': cookie(SESSION_COOKIE, sessionToken, { maxAge: SESSION_MAX_AGE_SECONDS, secure: secureCookie })
          }, isProduction);
        }
        if (!session) return redirect(res, '/?login=required', {}, isProduction);
        if (!await commandAccess(client, session)) return redirect(res, '/?auth=forbidden', {}, isProduction);
        return serveFile(res, 'command.html', isProduction, 'private, no-store');
      }
      if (url.pathname === '/intelligence/membro' || url.pathname === '/intelligence/member') {
        if (!portalSession && session) {
          const access = await portalAccess(client, session.id);
          if (access) {
            const portalToken = createPortalSession(session, env.dashboardSessionSecret, access);
            const portalMaxAge = access.privileged ? PORTAL_PRIVILEGED_MAX_AGE_SECONDS : PORTAL_MEMBER_MAX_AGE_SECONDS;
            return redirect(res, '/intelligence/membro', {
              'Set-Cookie': cookie(PORTAL_SESSION_COOKIE, portalToken, { maxAge: portalMaxAge, secure: secureCookie })
            }, isProduction);
          }
        }
        if (!portalSession) return redirect(res, '/join/discord', {}, isProduction);
        const access = await portalAccess(client, portalSession.id);
        if (!access || access.accessLevel !== 'member') return redirect(res, '/?portal=forbidden', {}, isProduction);
        return serveFile(res, 'intelligence-member.html', isProduction, 'private, no-store');
      }
      if (url.pathname === '/portal/temporada') {
        if (!portalSession && session) {
          const access = await portalAccess(client, session.id);
          if (access) {
            const portalToken = createPortalSession(session, env.dashboardSessionSecret, access);
            const portalMaxAge = access.privileged ? PORTAL_PRIVILEGED_MAX_AGE_SECONDS : PORTAL_MEMBER_MAX_AGE_SECONDS;
            return redirect(res, '/portal#temporada', {
              'Set-Cookie': [
                cookie(PORTAL_SESSION_COOKIE, portalToken, { maxAge: portalMaxAge, secure: secureCookie }),
                clearCookie(PORTAL_RETURN_COOKIE, secureCookie)
              ]
            }, isProduction);
          }
        }
        if (portalSession && await portalAccess(client, portalSession.id)) {
          return redirect(res, '/portal#temporada', { 'Set-Cookie': clearCookie(PORTAL_RETURN_COOKIE, secureCookie) }, isProduction);
        }
        return redirect(res, '/join/discord', {
          'Set-Cookie': cookie(PORTAL_RETURN_COOKIE, 'temporada', { maxAge: OAUTH_STATE_MAX_AGE_SECONDS, secure: secureCookie })
        }, isProduction);
      }
      if (url.pathname === '/portal') {
        if (!portalSession && session) {
          const access = await portalAccess(client, session.id);
          if (access) {
            const portalToken = createPortalSession(session, env.dashboardSessionSecret, access);
            const portalMaxAge = access.privileged ? PORTAL_PRIVILEGED_MAX_AGE_SECONDS : PORTAL_MEMBER_MAX_AGE_SECONDS;
            return redirect(res, '/portal', {
              'Set-Cookie': cookie(PORTAL_SESSION_COOKIE, portalToken, { maxAge: portalMaxAge, secure: secureCookie })
            }, isProduction);
          }
        }
        if (!portalSession) return redirect(res, '/?portal=required', {}, isProduction);
        const access = await portalAccess(client, portalSession.id);
        if (!access) {
          return redirect(res, '/?portal=forbidden', { 'Set-Cookie': clearCookie(PORTAL_SESSION_COOKIE, secureCookie) }, isProduction);
        }
        return serveFile(res, 'member.html', isProduction, 'private, no-store');
      }
      if (url.pathname === '/auth/discord') {
        const requestedReturn = allowedStaffReturn(url.searchParams.get('return')) || allowedStaffReturn(cookies[STAFF_RETURN_COOKIE]);
        const staffDestination = staffReturnDestination(requestedReturn);
        if (session && await sessionCanAccessDashboard(client, session)) return redirect(res, staffDestination, { 'Set-Cookie': clearCookie(STAFF_RETURN_COOKIE, secureCookie) }, isProduction);
        if (portalSession && await sessionCanAccessDashboard(client, portalSession)) {
          const access = await portalAccess(client, portalSession.id);
          const sessionToken = createSession({ ...portalSession, roles: access?.roles || portalSession.roles }, env.dashboardSessionSecret);
          return redirect(res, staffDestination, {
            'Set-Cookie': [
              cookie(SESSION_COOKIE, sessionToken, { maxAge: SESSION_MAX_AGE_SECONDS, secure: secureCookie }),
              clearCookie(STAFF_RETURN_COOKIE, secureCookie)
            ]
          }, isProduction);
        }
        if (!configuredForOAuth()) return redirect(res, '/?auth=unavailable', {}, isProduction);
        const state = createOAuthState(env.dashboardSessionSecret);
        const redirectUri = `${env.dashboardBaseUrl}/auth/discord/callback`;
        const authorizeUrl = new URL('https://discord.com/oauth2/authorize');
        authorizeUrl.search = new URLSearchParams({
          client_id: env.discordClientId,
          redirect_uri: redirectUri,
          response_type: 'code',
          scope: 'identify',
          state
        });
        const returnCookie = allowedStaffReturn(url.searchParams.get('return'))
          ? cookie(STAFF_RETURN_COOKIE, allowedStaffReturn(url.searchParams.get('return')), { maxAge: OAUTH_STATE_MAX_AGE_SECONDS, secure: secureCookie })
          : clearCookie(STAFF_RETURN_COOKIE, secureCookie);
        return redirect(res, authorizeUrl.toString(), {
          'Set-Cookie': [
            cookie(OAUTH_STATE_COOKIE, state, { maxAge: OAUTH_STATE_MAX_AGE_SECONDS, secure: secureCookie }),
            returnCookie
          ]
        }, isProduction);
      }
      if (url.pathname === '/auth/discord/callback') {
        const returnedState = url.searchParams.get('state');
        const storedState = cookies[OAUTH_STATE_COOKIE];
        if (!returnedState || returnedState !== storedState || !validateOAuthState(storedState, env.dashboardSessionSecret)) {
          return redirect(res, '/?auth=invalid', { 'Set-Cookie': clearCookie(OAUTH_STATE_COOKIE, secureCookie) }, isProduction);
        }
        const code = url.searchParams.get('code');
        if (!code) return redirect(res, '/?auth=cancelled', { 'Set-Cookie': clearCookie(OAUTH_STATE_COOKIE, secureCookie) }, isProduction);
        const { user: discordUser } = await exchangeDiscordCode(code, `${env.dashboardBaseUrl}/auth/discord/callback`, fetchImpl);
        const access = await dashboardAccess(client, discordUser);
        if (!access.allowed) return redirect(res, '/?auth=forbidden', { 'Set-Cookie': clearCookie(OAUTH_STATE_COOKIE, secureCookie) }, isProduction);
        const sessionToken = createSession({ ...discordUser, roles: access.roles }, env.dashboardSessionSecret);
        const portalAccessResult = await portalAccess(client, discordUser.id);
        const portalToken = createPortalSession(discordUser, env.dashboardSessionSecret, portalAccessResult || { accessLevel: 'member', privileged: true, roles: access.roles });
        const portalMaxAge = portalAccessResult?.privileged ? PORTAL_PRIVILEGED_MAX_AGE_SECONDS : PORTAL_MEMBER_MAX_AGE_SECONDS;
        const staffDestination = staffReturnDestination(cookies[STAFF_RETURN_COOKIE]);
        return redirect(res, staffDestination, {
          'Set-Cookie': [
            cookie(SESSION_COOKIE, sessionToken, { maxAge: SESSION_MAX_AGE_SECONDS, secure: secureCookie }),
            cookie(PORTAL_SESSION_COOKIE, portalToken, { maxAge: portalMaxAge, secure: secureCookie }),
            clearCookie(OAUTH_STATE_COOKIE, secureCookie),
            clearCookie(STAFF_RETURN_COOKIE, secureCookie)
          ]
        }, isProduction);
      }
      if (url.pathname === '/join/discord') {
        const requestedPortalReturn = url.searchParams.get('return') === 'constant-raffle'
          ? 'constant-raffle'
          : cookies[PORTAL_RETURN_COOKIE];
        const portalDestination = requestedPortalReturn === 'constant-raffle'
          ? '/sorteio240926?confirm=1'
          : requestedPortalReturn === 'temporada'
          ? '/portal#temporada'
          : '/portal';
        if (portalSession && await portalAccess(client, portalSession.id)) {
          return redirect(res, portalDestination, { 'Set-Cookie': clearCookie(PORTAL_RETURN_COOKIE, secureCookie) }, isProduction);
        }
        if (session) {
          const access = await portalAccess(client, session.id);
          if (access) {
            const portalToken = createPortalSession(session, env.dashboardSessionSecret, access);
            const portalMaxAge = access.privileged ? PORTAL_PRIVILEGED_MAX_AGE_SECONDS : PORTAL_MEMBER_MAX_AGE_SECONDS;
            return redirect(res, portalDestination, {
              'Set-Cookie': [
                cookie(PORTAL_SESSION_COOKIE, portalToken, { maxAge: portalMaxAge, secure: secureCookie }),
                clearCookie(PORTAL_RETURN_COOKIE, secureCookie)
              ]
            }, isProduction);
          }
        }
        if (!configuredForOAuth() || !onboardingConfigured()) return redirect(res, '/?join=unavailable', {}, isProduction);
        const state = createOAuthState(env.dashboardSessionSecret);
        const redirectUri = `${env.dashboardBaseUrl}/join/discord/callback`;
        const authorizeUrl = new URL('https://discord.com/oauth2/authorize');
        authorizeUrl.search = new URLSearchParams({
          client_id: env.discordClientId,
          redirect_uri: redirectUri,
          response_type: 'code',
          scope: 'identify guilds.join',
          state
        });
        return redirect(res, authorizeUrl.toString(), {
          'Set-Cookie': [
            cookie(JOIN_OAUTH_STATE_COOKIE, state, { maxAge: OAUTH_STATE_MAX_AGE_SECONDS, secure: secureCookie }),
            ...(requestedPortalReturn === 'constant-raffle'
              ? [cookie(PORTAL_RETURN_COOKIE, requestedPortalReturn, { maxAge: OAUTH_STATE_MAX_AGE_SECONDS, secure: secureCookie })]
              : [])
          ]
        }, isProduction);
      }
      if (url.pathname === '/join/discord/callback') {
        const returnedState = url.searchParams.get('state');
        const storedState = cookies[JOIN_OAUTH_STATE_COOKIE];
        if (!returnedState || returnedState !== storedState || !validateOAuthState(storedState, env.dashboardSessionSecret)) {
          return redirect(res, '/?join=invalid', { 'Set-Cookie': clearCookie(JOIN_OAUTH_STATE_COOKIE, secureCookie) }, isProduction);
        }
        const code = url.searchParams.get('code');
        if (!code) return redirect(res, '/?join=cancelled', { 'Set-Cookie': clearCookie(JOIN_OAUTH_STATE_COOKIE, secureCookie) }, isProduction);
        const { token, user: discordUser } = await exchangeDiscordCode(code, `${env.dashboardBaseUrl}/join/discord/callback`, fetchImpl);
        await ensureGuestMember(client, discordUser, token.access_token);
        const access = await portalAccess(client, discordUser.id);
        const joinToken = createJoinSession(discordUser, env.dashboardSessionSecret);
        const portalToken = createPortalSession(discordUser, env.dashboardSessionSecret, access || {});
        const portalMaxAge = access?.privileged ? PORTAL_PRIVILEGED_MAX_AGE_SECONDS : PORTAL_MEMBER_MAX_AGE_SECONDS;
        const staffToken = access?.staffAllowed
          ? createSession({ ...discordUser, roles: access.roles }, env.dashboardSessionSecret)
          : null;
        const existingProfile = getPortalData(discordUser.id, access?.accessLevel || 'guest', access?.privileged || false).profile;
        const portalReturn = cookies[PORTAL_RETURN_COOKIE] === 'temporada'
          ? '/portal#temporada'
          : cookies[PORTAL_RETURN_COOKIE] === 'constant-raffle'
              ? '/sorteio240926?confirm=1'
            : '/portal';
        const destination = portalReturn === '/sorteio240926?confirm=1' || access?.accessLevel === 'member' || existingProfile.albionName
          ? portalReturn
          : '/join';
        return redirect(res, destination, {
          'Set-Cookie': [
            cookie(JOIN_SESSION_COOKIE, joinToken, { maxAge: JOIN_SESSION_MAX_AGE_SECONDS, secure: secureCookie }),
            cookie(PORTAL_SESSION_COOKIE, portalToken, { maxAge: portalMaxAge, secure: secureCookie }),
            ...(staffToken ? [cookie(SESSION_COOKIE, staffToken, { maxAge: SESSION_MAX_AGE_SECONDS, secure: secureCookie })] : []),
            clearCookie(JOIN_OAUTH_STATE_COOKIE, secureCookie),
            clearCookie(PORTAL_RETURN_COOKIE, secureCookie)
          ]
        }, isProduction);
      }
      if (url.pathname === '/auth/logout') {
        return redirect(res, '/', { 'Set-Cookie': [
          clearCookie(SESSION_COOKIE, secureCookie),
          clearCookie(PORTAL_SESSION_COOKIE, secureCookie),
          clearCookie(JOIN_SESSION_COOKIE, secureCookie)
        ] }, isProduction);
      }
      if (url.pathname === '/api/join-session') {
        if (!joinSession) return json(res, 401, { error: 'Sessão de entrada necessária.' }, isProduction);
        return json(res, 200, { user: {
          id: joinSession.id,
          name: joinSession.globalName || joinSession.username,
          username: joinSession.username,
          avatarUrl: avatarUrl(joinSession)
        }, csrf: joinSession.csrf }, isProduction);
      }
      if (url.pathname === '/api/session') {
        if (!session) return json(res, 401, { error: 'Sessão necessária.' }, isProduction);
        const access = await dashboardAccess(client, session);
        if (!access.allowed) return json(res, 403, { error: 'Acesso de staff necessário.' }, isProduction);
        const renewedSession = createSession(session, env.dashboardSessionSecret);
        return json(res, 200, { user: {
          id: session.id,
          name: session.globalName || session.username,
          username: session.username,
          avatarUrl: avatarUrl(session)
        }, csrf: session.csrf || null, permissions: {
          full: access.full,
          registrations: access.canReviewRegistrations,
          debitBalance: Boolean(access.canDebit),
          intelligence: await commandAccess(client, session)
        } }, isProduction, {
          'Set-Cookie': cookie(SESSION_COOKIE, renewedSession, { maxAge: SESSION_MAX_AGE_SECONDS, secure: secureCookie })
        });
      }
      if (url.pathname === '/api/portal/session') {
        if (!portalSession) return json(res, 401, { error: 'Entre com o Discord para acessar seu portal.' }, isProduction);
        const access = await portalAccess(client, portalSession.id);
        if (!access) return json(res, 403, { error: 'Você precisa estar no Discord da Notag.' }, isProduction);
        const renewedPortal = createPortalSession(portalSession, env.dashboardSessionSecret, access);
        const renewedMaxAge = access.privileged ? PORTAL_PRIVILEGED_MAX_AGE_SECONDS : PORTAL_MEMBER_MAX_AGE_SECONDS;
        return json(res, 200, { user: {
          id: portalSession.id,
          name: portalSession.globalName || portalSession.username,
          username: portalSession.username,
          avatarUrl: avatarUrl(portalSession),
          accessLevel: access.accessLevel,
          privileged: access.privileged,
          canAccessStaff: access.staffAllowed,
          canAccessIntelligence: await commandAccess(client, portalSession)
        }, csrf: portalSession.csrf }, isProduction, {
          'Set-Cookie': cookie(PORTAL_SESSION_COOKIE, renewedPortal, { maxAge: renewedMaxAge, secure: secureCookie })
        });
      }
      if (url.pathname === '/api/portal') {
        if (!portalSession) return json(res, 401, { error: 'Entre com o Discord para acessar seu portal.' }, isProduction);
        const access = await portalAccess(client, portalSession.id);
        if (!access) return json(res, 403, { error: 'Você precisa estar no Discord da Notag.' }, isProduction);
        const renewedPortal = createPortalSession(portalSession, env.dashboardSessionSecret, access);
        const renewedMaxAge = access.privileged ? PORTAL_PRIVILEGED_MAX_AGE_SECONDS : PORTAL_MEMBER_MAX_AGE_SECONDS;
        return json(res, 200, getPortalData(portalSession.id, access.accessLevel, access.privileged), isProduction, {
          'Set-Cookie': cookie(PORTAL_SESSION_COOKIE, renewedPortal, { maxAge: renewedMaxAge, secure: secureCookie })
        });
      }
      if (url.pathname === '/api/dashboard') {
        if (!session) return json(res, 401, { error: 'Sessão necessária.' }, isProduction);
        const access = await dashboardAccess(client, session);
        if (!access.allowed) return json(res, 403, { error: 'Acesso de staff necessário.' }, isProduction);
        const renewedSession = createSession(session, env.dashboardSessionSecret);
        return json(res, 200, await staffDashboardPayload(client, access), isProduction, {
          'Set-Cookie': cookie(SESSION_COOKIE, renewedSession, { maxAge: SESSION_MAX_AGE_SECONDS, secure: secureCookie })
        });
      }
      if (url.pathname === '/api/regear') {
        if (!portalSession) return json(res, 401, { error: 'Entre com o Discord para acessar o regear.' }, isProduction);
        const access = await portalAccess(client, portalSession.id);
        if (!access || (access.accessLevel !== 'member' && !access.staffAllowed)) {
          return json(res, 403, { error: 'Acesso de membro necessário.' }, isProduction);
        }
        const payload = await getRegearData(client, portalSession.id, {
          staff: access.staffAllowed,
          canManage: access.full,
          db: options.db || getDatabase()
        });
        const renewedPortal = createPortalSession(portalSession, env.dashboardSessionSecret, access);
        const renewedMaxAge = access.privileged ? PORTAL_PRIVILEGED_MAX_AGE_SECONDS : PORTAL_MEMBER_MAX_AGE_SECONDS;
        return json(res, 200, { ...payload, csrf: portalSession.csrf }, isProduction, {
          'Set-Cookie': cookie(PORTAL_SESSION_COOKIE, renewedPortal, { maxAge: renewedMaxAge, secure: secureCookie })
        });
      }
      if (url.pathname === '/api/staff/pingcontent') {
        if (!session) return json(res, 401, { error: 'Sessão da staff necessária.' }, isProduction);
        if (!await sessionCanAccessPingContent(client, session)) return json(res, 403, { error: 'Acesso de Caller, Staff ou ADM necessário.' }, isProduction);
        return json(res, 200, {
          user: {
            id: session.id,
            name: session.globalName || session.username,
            username: session.username,
            avatarUrl: avatarUrl(session)
          },
          csrf: session.csrf,
          permissions: { express: true },
          ...pingContentBootstrap(session.id)
        }, isProduction, { 'Cache-Control': 'private, no-store' });
      }
      if (url.pathname === '/api/primetime') {
        if (!session) return json(res, 401, { error: 'Sessão necessária.' }, isProduction);
        if (!await sessionStillAuthorized(client, session)) return json(res, 403, { error: 'Acesso de staff necessário.' }, isProduction);
        const renewedSession = createSession(session, env.dashboardSessionSecret);
        return json(res, 200, await getPrimeTimeData(client, { days: url.searchParams.get('days') }), isProduction, {
          'Set-Cookie': cookie(SESSION_COOKIE, renewedSession, { maxAge: SESSION_MAX_AGE_SECONDS, secure: secureCookie })
        });
      }
      if (url.pathname === '/api/comando') {
        if (!session) return json(res, 401, { error: 'Sessão necessária.' }, isProduction);
        if (!await commandAccess(client, session)) return json(res, 403, { error: 'Acesso ao NOTAG Intelligence não autorizado.' }, isProduction);
        const renewedSession = createSession(session, env.dashboardSessionSecret);
        return json(res, 200, await getCommandIntelligenceData(client), isProduction, {
          'Set-Cookie': cookie(SESSION_COOKIE, renewedSession, { maxAge: SESSION_MAX_AGE_SECONDS, secure: secureCookie })
        });
      }
      if (url.pathname === '/api/intelligence/staff') {
        if (!session) return json(res, 401, { error: 'Sessão necessária.' }, isProduction);
        if (!await commandAccess(client, session)) return json(res, 403, { error: 'Acesso ao NOTAG Intelligence Staff não autorizado.' }, isProduction);
        const renewedSession = createSession(session, env.dashboardSessionSecret);
        return json(res, 200, await getCommandIntelligenceData(client), isProduction, {
          'Set-Cookie': cookie(SESSION_COOKIE, renewedSession, { maxAge: SESSION_MAX_AGE_SECONDS, secure: secureCookie })
        });
      }
      if (url.pathname === '/api/intelligence/membro' || url.pathname === '/api/intelligence/member') {
        if (!portalSession) return json(res, 401, { error: 'Entre com o Discord para acessar seu Intelligence.' }, isProduction);
        const access = await portalAccess(client, portalSession.id);
        if (!access || access.accessLevel !== 'member') return json(res, 403, { error: 'Acesso de membro necessário.' }, isProduction);
        const payload = await getMemberIntelligenceData(client, portalSession.id);
        if (!payload) return json(res, 404, { error: 'Não encontramos um perfil vinculado à sua conta.' }, isProduction);
        const renewedPortal = createPortalSession(portalSession, env.dashboardSessionSecret, access);
        const renewedMaxAge = access.privileged ? PORTAL_PRIVILEGED_MAX_AGE_SECONDS : PORTAL_MEMBER_MAX_AGE_SECONDS;
        return json(res, 200, payload, isProduction, {
          'Set-Cookie': cookie(PORTAL_SESSION_COOKIE, renewedPortal, { maxAge: renewedMaxAge, secure: secureCookie })
        });
      }
      if (url.pathname === '/health') {
        const health = runtimeHealth(client);
        return json(res, health.ok ? 200 : 503, {
          status: health.ok ? 'ok' : 'degraded',
          service: 'notag',
          build: publicBuildInfo(),
          discord: health.discord,
          database: health.database
        }, isProduction);
      }
      if (url.pathname.startsWith('/assets/')) return serveFile(res, url.pathname.slice(1), isProduction);
      return send(res, 404, 'Não encontrado.', { 'Content-Type': 'text/plain; charset=utf-8' }, isProduction);
    } catch (error) {
      console.error('[DASHBOARD] Falha ao processar requisição:', error);
      if (res.headersSent) {
        res.destroy(error);
        return;
      }
      if (url.pathname.startsWith('/api/')) return json(res, 500, { error: 'Não foi possível carregar os dados.' }, isProduction);
      if (url.pathname.startsWith('/join/')) return redirect(res, '/?join=error', {}, isProduction);
      return redirect(res, '/?auth=error', {}, isProduction);
    }
  };
}

function startWebServer(client) {
  const server = http.createServer(createRequestHandler(client));
  server.listen(env.dashboardPort, env.dashboardHost, () => {
    console.log(`[DASHBOARD] Online em ${env.dashboardBaseUrl} (${env.dashboardHost}:${env.dashboardPort}).`);
  });
  return server;
}

module.exports = { createRequestHandler, runtimeHealth, startWebServer };
