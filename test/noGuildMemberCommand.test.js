const assert = require('node:assert/strict');
const test = require('node:test');
const { Collection, PermissionFlagsBits } = require('discord.js');

const {
  buildMentionPayloads,
  compareRosterToDiscord,
  listCurrentMembers,
  memberNameKeys,
  removeMembers
} = require('../src/modules/members/noGuildMemberCommand.service');

function discordMember(id, names = {}) {
  return {
    id,
    displayName: names.displayName,
    nickname: names.nickname,
    user: {
      bot: Boolean(names.bot),
      globalName: names.globalName,
      username: names.username || `usuario${id}`
    }
  };
}

test('compara roster com apelidos do Discord e ignora caixa, acentos e separadores', () => {
  const present = discordMember('1', { nickname: 'Tmaiusculo | Lucas' });
  const outside = discordMember('2', { displayName: 'Pessoa Fora' });
  const bot = discordMember('3', { displayName: 'Bot Fora', bot: true });

  const result = compareRosterToDiscord([
    { characterName: 'TMaiusculo' }
  ], [present, outside, bot]);

  assert.equal(result.rosterCount, 1);
  assert.equal(result.discordCount, 2);
  assert.deepEqual(result.outside.map((member) => member.id), ['2']);
});

test('consulta todos os membros pela API REST e continua a partir do último ID', async () => {
  const first = new Collection(Array.from({ length: 1000 }, (_, index) => {
    const id = (100000000000000000n + BigInt(index)).toString();
    return [id, discordMember(id)];
  }));
  const last = '100000000000001000';
  const calls = [];
  const guild = { members: { async list(options) {
    calls.push(options);
    return options.after ? new Collection([[last, discordMember(last)]]) : first;
  } } };

  const members = await listCurrentMembers(guild);
  assert.equal(members.size, 1001);
  assert.equal(members.get(last).id, last);
  assert.deepEqual(calls, [
    { limit: 1000, after: undefined, cache: false },
    { limit: 1000, after: first.lastKey(), cache: false }
  ]);
});

test('expulsão respeita permissões e hierarquia e tenta a DM antes do kick', async () => {
  const calls = [];
  const actor = {
    id: 'staff',
    guild: { ownerId: 'owner' },
    permissions: { has: (permission) => permission === PermissionFlagsBits.KickMembers },
    roles: { highest: { comparePositionTo: (targetPosition) => 5 - targetPosition } }
  };
  function target(id, rank, dmClosed = false) {
    return {
      ...discordMember(id),
      kickable: true,
      roles: { highest: rank },
      async send({ content }) {
        assert.match(content, /removido indevidamente/);
        calls.push(`dm:${id}`);
        if (dmClosed) throw new Error('DM fechada');
      },
      async kick(reason) {
        assert.match(reason, /lista atual da guild/);
        calls.push(`kick:${id}`);
      }
    };
  }
  const candidates = [target('1', 1), target('2', 2, true), target('3', 5), target('staff', 1)];
  assert.deepEqual(await removeMembers(candidates, actor), { removed: 2, dmFailed: 1, failed: 0, skipped: 2 });
  assert.deepEqual(calls, ['dm:1', 'kick:1', 'dm:2', 'kick:2']);
  assert.equal((await removeMembers(candidates, { ...actor, permissions: { has: () => false } })).skipped, 4);
  assert.equal(calls.length, 4);
});

test('considera o nome Albion cadastrado de contas Discord vinculadas', () => {
  const member = discordMember('10', { displayName: 'Nome Diferente' });
  const links = new Map([['10', ['GodZaiduPT']]]);
  const result = compareRosterToDiscord([{ characterName: 'godzaidupt' }], [member], links);

  assert.equal(result.outside.length, 0);
});

test('extrai nome do jogo de apelido composto sem aceitar fragmentos curtos', () => {
  const keys = memberNameKeys(discordMember('1', { nickname: '[NOTAG] BrEnnD' }));
  assert.equal(keys.has('brennd'), true);
  assert.equal(keys.has('notag'), false);
});

test('divide as menções respeitando tamanho e quantidade de usuários', () => {
  const members = Array.from({ length: 7 }, (_, index) => discordMember(String(index + 1), {
    displayName: `Pessoa ${index + 1}`
  }));
  const payloads = buildMentionPayloads(members, 1000, 3);

  assert.deepEqual(payloads.map((payload) => payload.userCount), [3, 3, 1]);
  assert.deepEqual(payloads.flatMap((payload) => payload.allowedMentions.users), members.map((member) => member.id));
  assert.match(payloads[0].content, /^1\. <@1>/);
  assert.match(payloads[2].content, /^7\. <@7>/);
});
