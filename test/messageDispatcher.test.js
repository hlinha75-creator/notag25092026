const test = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate } = require('node:timers/promises');
const roamingSpring = require('../src/commands/roamingSpring');
const noGuildMemberCommand = require('../src/modules/members/noGuildMemberCommand.service');
const guildVerification = require('../src/modules/albion/guildVerification.service');
const missions = require('../src/modules/missions/missions.service');
const wtb = require('../src/modules/marketplace/wtb.service');
const mandatoryRules = require('../src/modules/operations/mandatoryRules.service');
const { handleMessageCreate } = require('../src/interactions/messageDispatcher');

test('evento de mensagem preserva os seis handlers, sua ordem e o isolamento de rejeicoes', async (t) => {
  const message = { id: 'mensagem-sintetica' };
  const failure = new Error('falha simulada da verificacao de nick');
  const calls = [];
  const expectedOrder = ['roaming', 'guild', 'nick', 'missions', 'marketplace', 'rules'];

  function observe(handler, error) {
    return async (received) => {
      calls.push([handler, received]);
      if (error) throw error;
    };
  }

  t.mock.method(roamingSpring, 'handleMessage', observe('roaming'));
  t.mock.method(noGuildMemberCommand, 'handleMessage', observe('guild'));
  t.mock.method(guildVerification, 'handleDirectNickReply', observe('nick', failure));
  t.mock.method(missions, 'handleMissionMessage', observe('missions'));
  t.mock.method(wtb, 'handleOrderMessage', observe('marketplace'));
  t.mock.method(mandatoryRules, 'handleStaffMessage', observe('rules'));
  const log = t.mock.method(console, 'error', () => {});

  handleMessageCreate(message);

  assert.deepEqual(calls.map(([handler]) => handler), expectedOrder);
  for (const [, received] of calls) assert.equal(received, message);
  await setImmediate();
  assert.deepEqual(log.mock.calls.map(({ arguments: args }) => args), [
    ['Falha ao tratar resposta de nick por DM:', failure]
  ]);
});
