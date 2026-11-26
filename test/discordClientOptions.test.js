const test = require('node:test');
const assert = require('node:assert/strict');
const { Client, Partials } = require('discord.js');
const {
  MEMBER_CACHE_MAX,
  MESSAGE_CACHE_MAX,
  USER_CACHE_MAX,
  createDiscordClientOptions
} = require('../src/config/discordClientOptions');

test('cliente Discord usa caches limitados e expira mensagens antigas', () => {
  const options = createDiscordClientOptions();
  const client = new Client(options);

  assert.equal(client.users.cache.maxSize, USER_CACHE_MAX);
  assert.equal(options.sweepers.messages.interval, 5 * 60);
  assert.equal(options.sweepers.messages.lifetime, 10 * 60);
  assert.ok(options.partials.includes(Partials.Message));

  const fakeMemberManager = { name: 'GuildMemberManager' };
  const fakeMessageManager = { name: 'MessageManager' };
  assert.equal(options.makeCache(null, null, fakeMemberManager).maxSize, MEMBER_CACHE_MAX);
  assert.equal(options.makeCache(null, null, fakeMessageManager).maxSize, MESSAGE_CACHE_MAX);

  client.destroy();
});
