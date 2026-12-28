const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
process.env.DATABASE_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'notag-icons-')), 'test.sqlite');
require('../src/database/migrate').migrate();
const { catalogWeaponEmoji } = require('../src/modules/events/personalizedCatalog');
const { findWeapon } = require('../src/modules/events/weaponCatalog');
const weapon = findWeapon('T4_MAIN_HAMMER');
const icons = [{ id: '111', name: 'Martelo' }, { id: '222', name: 'Outro' }];

test('confirmed weapon ID survives rename, deletion and stale clicks', () => {
  const panel = require('../src/modules/events/emojiPanel');
  assert.equal(catalogWeaponEmoji(icons, weapon).id, '111');
  panel.save(weapon.itemId, '222', '123', 0);
  assert.equal(catalogWeaponEmoji(icons, weapon).id, '222');
  assert.equal(catalogWeaponEmoji([{ id: '222', name: 'Renomeado' }], weapon).name, 'Renomeado');
  assert.throws(() => panel.save('T4_MAIN_SWORD', '222', '123', 0), /outra arma/);
  const sword = require('../src/modules/events/weaponCatalog').families[0].weapons[0];
  assert.equal(catalogWeaponEmoji([{ id: '222', name: sword.name }], sword), null);
  assert.throws(() => panel.save(weapon.itemId, '111', '123', 0), /atualiz/i);
  assert.equal(catalogWeaponEmoji([icons[0]], weapon), null);
  panel.save(weapon.itemId, null, '123', 1);
  assert.equal(catalogWeaponEmoji(icons, weapon).id, '111');
});

test('generic crossbow never uses a repeating crossbow icon', () => {
  const crossbow = require('../src/modules/events/weaponCatalog').families.flatMap(f => f.weapons).find(w => w.name === 'Crossbow');
  assert.equal(catalogWeaponEmoji([{ id: '123', name: 'T8_2H_REPEATINGCROSSBOW' }], crossbow), null);
});

test('admin review compares images, reuses the channel and checks access again on reaction', async () => {
  const panel = require('../src/modules/events/emojiPanel');
  const ids = require('../src/config/ids');
  const { Collection } = require('discord.js');
  const channels = new Collection();
  const cache = new Collection(icons.map(icon => [icon.id, icon]));
  const guild = { id: ids.guildId, client: { user: { id: 'bot' } },
    emojis: { cache, fetch: async id => id ? cache.get(id) : cache },
    channels: { fetch: async id => channels.get(id) } };
  let posted;
  let sends = 0;
  const channel = { guild, id: ids.channels.emoji, name: 'emoji', type: 0,
    permissionsFor: () => ({ has: () => true }), messages: {
      fetch: async id => {
        const message = { id: '789', author: guild.client.user,
          components: [{ components: [{ customId: 'icons:family' }] }],
          edit: async payload => { posted = payload; return message; } };
        return typeof id === 'string' ? message : new Collection(posted ? [[message.id, message]] : []);
      }
    }, send: async payload => {
      sends++;
      posted = payload;
      throw new Error('Timeout após o envio');
    } };
  channels.set(channel.id, channel);
  channel.type = 2;
  await assert.rejects(panel.ensurePanel(guild), /texto/);
  channel.type = 0;
  await assert.rejects(panel.ensurePanel(guild), /Timeout/);
  await panel.ensurePanel(guild);
  await panel.ensurePanel(guild);
  assert.equal(channels.size, 1);
  assert.equal(sends, 1);
  assert.equal(posted.embeds[0].fields.length, 17);
  const i = { guild, guildId: guild.id, channel: channels.first(), channelId: channel.id,
    member: { roles: { cache: new Map() } }, user: { id: '123' },
    message: { id: '789' }, reply: async payload => payload, deferUpdate: async () => {},
    deferReply: async () => {}, editReply: async payload => payload };
  const click = (action, value) => panel.handle({ ...i, customId: 'icons:' + action, values: [value] });
  assert.match((await click('save:' + weapon.itemId + ':2:222')).content, /exclusivo/);
  i.member.roles.cache.set(ids.roles.staff, true);
  assert.match((await click('family', 'hammer')).content, /exclusivo/);
  i.member.roles.cache.set(ids.roles.adm, true);
  const family = await click('family', 'hammer');
  assert.equal(family.components[1].components[0].options.length, 8);
  const page = await click('weapon', weapon.itemId);
  const choice = page.components.find(c => c.type === 1).components[0];
  const confirmation = await click(choice.custom_id.slice(6), '222');
  const images = confirmation.components[1].items;
  assert.equal(images[0].media.url, weapon.image);
  assert.match(images[1].media.url, /emojis\/222/);
  await click(confirmation.components[2].components[0].custom_id.slice(6));
  assert.equal(catalogWeaponEmoji(icons, weapon).id, '222');
  assert.equal(sends, 1);
  let prompt;
  channel.send = async payload => {
    prompt = payload;
    return { id: '555', delete: async () => {} };
  };
  await click('react:' + weapon.itemId + ':3');
  assert.match(prompt.content, /Reaja/);
  const reaction = { message: { id: '555', guild, channelId: channel.id, delete: async () => {} }, emoji: icons[0] };
  guild.members = { fetch: async () => i.member };
  await panel.react(reaction, { id: '321' });
  i.member.roles.cache.clear();
  await panel.react(reaction, i.user);
  assert.equal(catalogWeaponEmoji(icons, weapon).id, '222');
  i.member.roles.cache.set(ids.roles.adm, true);
  await panel.react(reaction, i.user);
  assert.equal(catalogWeaponEmoji(icons, weapon).id, '111');
});
