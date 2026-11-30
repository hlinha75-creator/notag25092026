const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'notag-regear-test-'));
process.env.NODE_ENV = 'test';
process.env.DASHBOARD_SESSION_SECRET = 'fixture-regear-sem-credenciais-reais';
process.env.DATABASE_PATH = path.join(tempRoot, 'regear.sqlite');

const { getDatabase } = require('../src/database/connection');
const { migrate } = require('../src/database/migrate');
const { getRegearData, setRegearStatus } = require('../src/web/regear.service');
const { createRequestHandler } = require('../src/web/server');
const { PORTAL_SESSION_COOKIE, createPortalSession, readPortalSession } = require('../src/web/auth');
const env = require('../src/config/env');
const ids = require('../src/config/ids');

migrate();

function insertDeath({ eventId, victimName, value }) {
  const db = getDatabase();
  const battle = db.prepare("INSERT INTO albion_battles (started_at, last_event_at) VALUES ('2026-08-31T20:00:00.000Z', '2026-08-31T20:00:00.000Z')").run();
  const event = {
    EventId: eventId,
    TimeStamp: '2026-08-31T20:00:00.000Z',
    TotalVictimKillFame: 12345,
    numberOfParticipants: 3,
    Killer: { Name: 'Inimigo', GuildName: 'Rival', AverageItemPower: 1450 },
    Victim: { Name: victimName, GuildName: 'NoTag', AverageItemPower: 1380, Equipment: { MainHand: { Type: 'T8_MAIN_SWORD', Quality: 2, Count: 1 } } }
  };
  db.prepare(`INSERT INTO albion_battle_events
    (event_id, battle_id, event_type, event_at, victim_name, victim_guild, victim_build_value, priced_items, total_items, notag_members_json, player_keys_json, enemy_guilds_json, enemy_alliances_json, raw_event_json)
    VALUES (?, ?, 'death', ?, ?, 'NoTag', ?, 1, 1, '[]', '[]', '[]', '[]', ?)`)
    .run(eventId, battle.lastInsertRowid, event.TimeStamp, victimName, value, JSON.stringify(event));
}

test('membro vê somente as próprias mortes e o total perdido', async () => {
  const db = getDatabase();
  db.prepare("INSERT INTO users (discord_id, discord_name, albion_name, registration_status) VALUES ('member-regear', 'Membro', 'HeroiNotag', 'member')").run();
  db.prepare("INSERT INTO users (discord_id, discord_name, albion_name, registration_status) VALUES ('other-regear', 'Outro', 'OutroHeroi', 'member')").run();
  insertDeath({ eventId: 900001, victimName: 'HeroiNotag', value: 1250000 });
  insertDeath({ eventId: 900002, victimName: 'OutroHeroi', value: 500000 });

  const data = await getRegearData(null, 'member-regear', { db });
  assert.equal(data.mode, 'member');
  assert.equal(data.rows.length, 1);
  assert.equal(data.rows[0].victimName, 'HeroiNotag');
  assert.equal(data.rows[0].equipment[0].type, 'T8_MAIN_SWORD');
  assert.equal(data.summary.totalLost, 1250000);
  assert.equal(data.summary.pending, 1);
  assert.equal(data.rows[0].regearStatus, 'pending');
});

test('staff vê todas as mortes', async () => {
  const data = await getRegearData(null, 'staff-regear', { staff: true, db: getDatabase() });
  assert.equal(data.mode, 'staff');
  assert.equal(data.rows.length, 2);
  assert.equal(data.summary.totalLost, 1750000);
});

test('staff aprova, paga e reabre um regear com auditoria temporal', async () => {
  const db = getDatabase();
  let status = setRegearStatus(db, { eventId: 900001, status: 'approved', actorId: 'staff-regear' });
  assert.equal(status.status, 'approved');
  assert.equal(status.reviewed_by, 'staff-regear');
  assert.ok(status.approved_at);
  assert.equal(status.paid_at, null);

  status = setRegearStatus(db, { eventId: 900001, status: 'paid', actorId: 'staff-regear' });
  assert.equal(status.status, 'paid');
  assert.ok(status.paid_at);
  const memberPaid = await getRegearData(null, 'member-regear', { db });
  assert.equal(memberPaid.rows[0].regearStatus, 'paid');
  assert.equal(memberPaid.summary.paid, 1);

  status = setRegearStatus(db, { eventId: 900001, status: 'pending', actorId: 'staff-regear' });
  assert.equal(status.status, 'pending');
  assert.equal(status.approved_at, null);
  assert.equal(status.paid_at, null);
});

test('API protege a alteração e permite o fluxo somente para Staff ou ADM', async (t) => {
  const roleNames = new Map([
    [ids.roles.member, { name: 'Membro' }],
    [ids.roles.staff, { name: 'Staff' }]
  ]);
  const makeMember = (id, roleIds) => ({
    id,
    roles: { cache: new Map(roleIds.map((roleId) => [roleId, true])) }
  });
  const members = new Map([
    ['member-regear', makeMember('member-regear', [ids.roles.member])],
    ['staff-regear', makeMember('staff-regear', [ids.roles.member, ids.roles.staff])]
  ]);
  const guild = {
    id: ids.guildId,
    ownerId: 'guild-owner',
    roles: { cache: roleNames },
    members: { cache: members, fetch: async (id) => members.get(id) || null }
  };
  const client = {
    guilds: { cache: new Map([[ids.guildId, guild]]), fetch: async () => guild },
    isReady: () => true
  };
  const server = require('node:http').createServer(createRequestHandler(client));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const secret = process.env.DASHBOARD_SESSION_SECRET;
  const memberToken = createPortalSession({ id: 'member-regear', username: 'Membro' }, secret, { accessLevel: 'member' });
  const staffToken = createPortalSession({ id: 'staff-regear', username: 'Staff' }, secret, { accessLevel: 'member', privileged: true });
  const memberSession = readPortalSession(memberToken, secret);
  const staffSession = readPortalSession(staffToken, secret);

  const memberView = await fetch(`${base}/api/regear`, { headers: { Cookie: `${PORTAL_SESSION_COOKIE}=${memberToken}` } });
  assert.equal(memberView.status, 200);
  const memberBody = await memberView.json();
  assert.equal(memberBody.mode, 'member');
  assert.equal(memberBody.canManage, false);

  const denied = await fetch(`${base}/api/regear/status`, {
    method: 'POST',
    headers: {
      Cookie: `${PORTAL_SESSION_COOKIE}=${memberToken}`,
      Origin: new URL(env.dashboardBaseUrl).origin,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: new URLSearchParams({ csrf: memberSession.csrf, eventId: '900001', status: 'approved' })
  });
  assert.equal(denied.status, 403);

  const approved = await fetch(`${base}/api/regear/status`, {
    method: 'POST',
    headers: {
      Cookie: `${PORTAL_SESSION_COOKIE}=${staffToken}`,
      Origin: new URL(env.dashboardBaseUrl).origin,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: new URLSearchParams({ csrf: staffSession.csrf, eventId: '900001', status: 'approved' })
  });
  assert.equal(approved.status, 200);
  const approvedBody = await approved.json();
  assert.equal(approvedBody.result.status, 'approved');
  assert.equal(approvedBody.regear.canManage, true);
  assert.equal(approvedBody.regear.rows.find((row) => row.eventId === 900001).regearStatus, 'approved');
});

test('consulta operacional de status usa o índice da migração', () => {
  const db = getDatabase();
  const index = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'index' AND name = 'idx_albion_regear_requests_status_updated'").get();
  assert.match(index.sql, /status, updated_at DESC/);
  const plan = db.prepare('EXPLAIN QUERY PLAN SELECT event_id FROM albion_regear_requests WHERE status = ? ORDER BY updated_at DESC').all('approved');
  assert.match(plan.map((row) => row.detail).join(' '), /idx_albion_regear_requests_status_updated/);
});
