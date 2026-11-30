const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { setImmediate } = require('node:timers/promises');
const test = require('node:test');
const registration = require('../src/modules/registration/registration.service');
const activityRoles = require('../src/modules/members/activityRoles.service');
const memberOnboarding = require('../src/modules/tutorials/memberOnboarding.service');
const voice = require('../src/modules/voice/voice.service');
const temporaryVoice = require('../src/modules/voice/temporaryVoice.service');
const { registerDiscordListeners } = require('../src/interactions/discordListeners');
const { runTask } = require('../src/runtime/taskScheduler');

test('entrada de membro mantém registro, cargo e boas-vindas mesmo quando o cargo falha', async (t) => {
  const calls = [];
  const member = { id: 'fixture-member' };
  const observe = (name) => async (received) => {
    assert.equal(received, member);
    calls.push(name);
    if (name === 'role') throw new Error('fixture');
  };
  t.mock.method(registration, 'handleGuildMemberAdd', observe('registration'));
  t.mock.method(activityRoles, 'handleGuildMemberAdd', observe('role'));
  t.mock.method(memberOnboarding, 'sendWelcomeGuide', observe('welcome'));
  const log = t.mock.method(console, 'error', () => {});
  const client = new EventEmitter();
  registerDiscordListeners(client, {});
  client.emit('guildMemberAdd', member);
  await setImmediate();
  assert.deepEqual(calls, ['registration', 'role', 'welcome']);
  assert.equal(log.mock.calls[0].arguments[0], 'Falha ao aplicar cargo NOVO:');
});

test('voz mantém os dois fluxos, compartilha o bloqueio e desconecta só o bot conectado', async (t) => {
  const calls = [];
  t.mock.method(voice, 'handleVoiceStateUpdate', async () => calls.push('attendance'));
  t.mock.method(temporaryVoice, 'handleVoiceStateUpdate', async () => calls.push('temporary'));
  const client = new EventEmitter();
  client.user = { id: 'fixture-bot' };
  const task = { run: async () => calls.push('rules') };
  const disconnect = { disconnect: async (reason) => calls.push(reason) };
  const running = runTask(task);
  registerDiscordListeners(client, { mandatoryVoiceTask: task });
  client.emit('voiceStateUpdate', {}, { id: 'member', channelId: 'voice', ...disconnect });
  await running;
  client.emit('voiceStateUpdate', {}, { id: 'fixture-bot', channelId: 'voice', ...disconnect });
  await setImmediate();
  assert.deepEqual(calls, [
    'attendance', 'temporary', 'rules',
    'attendance', 'temporary', 'O bot nao deve permanecer em canais de voz', 'rules'
  ]);
});
