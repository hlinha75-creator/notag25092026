const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'notag-member-age-test-'));
process.env.NODE_ENV = 'test';
process.env.DATABASE_PATH = path.join(tempRoot, 'member-age.sqlite');

const ids = require('../src/config/ids');
const { getDatabase } = require('../src/database/connection');
const { migrate } = require('../src/database/migrate');
const memberList = require('../src/modules/members/memberList.service');

migrate();

test.after(() => {
  getDatabase().close();
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

function discordMember(id, serverAgeDays, roles = [ids.roles.member], accountAgeDays = 1000) {
  const createdAt = new Date(Date.now() - accountAgeDays * 24 * 60 * 60 * 1000);
  const joinedAt = new Date(Date.now() - serverAgeDays * 24 * 60 * 60 * 1000);
  return {
    id,
    displayName: id,
    joinedAt,
    user: { bot: false, username: id, tag: id, createdAt },
    roles: { cache: new Map(roles.map((roleId) => [roleId, { id: roleId }])) }
  };
}

function guildWith(members) {
  const cache = new Map(members.map((member) => [member.id, member]));
  return { members: { async fetch() { return cache; } } };
}

test('verificacao de 60 e 75 dias considera tempo no servidor e cargo Membro', async () => {
  const guild = guildWith([
    discordMember('membro-90', 90),
    discordMember('membro-65', 65),
    discordMember('membro-30', 30),
    discordMember('convidado-90', 90, [ids.roles.guest])
  ]);

  const sixtyDays = (await memberList.filteredEmbed(guild, 'members_60_days')).toJSON();
  assert.match(sixtyDays.description, /membro-90/);
  assert.match(sixtyDays.description, /membro-65/);
  assert.match(sixtyDays.description, /65 dias no servidor/);
  assert.doesNotMatch(sixtyDays.description, /membro-30|convidado-90/);
  assert.equal(sixtyDays.fields[0].value, '2');

  const seventyFiveDays = (await memberList.filteredEmbed(guild, 'members_75_days')).toJSON();
  assert.match(seventyFiveDays.description, /membro-90/);
  assert.doesNotMatch(seventyFiveDays.description, /membro-65|membro-30|convidado-90/);
  assert.equal(seventyFiveDays.fields[0].value, '1');
});
