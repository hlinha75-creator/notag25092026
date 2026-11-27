const assert = require('node:assert/strict');
const test = require('node:test');
const { PermissionsBitField } = require('discord.js');

const guestChannels = require('../src/modules/setup/guestChannelPermissions');

const access = {
  readOnly: ['read'],
  writable: ['write'],
  voice: ['voice']
};

test('classifica somente os canais liberados e oculta os demais', () => {
  assert.equal(guestChannels.accessModeForChannel('read', access), 'readOnly');
  assert.equal(guestChannels.accessModeForChannel('write', access), 'writable');
  assert.equal(guestChannels.accessModeForChannel('voice', access), 'voice');
  assert.equal(guestChannels.accessModeForChannel('other', access), 'hidden');
});

test('permite escrita apenas nos canais gravaveis', () => {
  assert.deepEqual(guestChannels.permissionsForChannel('read', access), {
    ViewChannel: true,
    SendMessages: false,
    SendMessagesInThreads: false,
    CreatePublicThreads: false,
    CreatePrivateThreads: false,
    AddReactions: false,
    Connect: false,
    Speak: false,
    Stream: false
  });
  assert.equal(guestChannels.permissionsForChannel('write', access).SendMessages, true);
  assert.equal(guestChannels.permissionsForChannel('other', access).ViewChannel, false);
});

test('permite entrar e falar apenas na voz liberada', () => {
  const permissions = guestChannels.permissionsForChannel('voice', access);
  assert.equal(permissions.ViewChannel, true);
  assert.equal(permissions.Connect, true);
  assert.equal(permissions.Speak, true);
  assert.equal(permissions.Stream, false);
  assert.equal(permissions.SendMessages, false);
});

test('reconhece overwrite ja sincronizado', () => {
  const overwrite = {
    allow: new PermissionsBitField(['ViewChannel']),
    deny: new PermissionsBitField(['SendMessages'])
  };
  assert.equal(guestChannels.overwriteMatches(overwrite, {
    ViewChannel: true,
    SendMessages: false
  }), true);
  assert.equal(guestChannels.overwriteMatches(overwrite, {
    ViewChannel: true,
    SendMessages: true
  }), false);
});

test('valida canais ausentes e IDs repetidos antes da aplicacao', () => {
  const channels = [{ id: 'read' }, { id: 'write' }, { id: 'voice' }];
  assert.doesNotThrow(() => guestChannels.validateAccessChannels(channels, access));
  assert.throws(
    () => guestChannels.validateAccessChannels(channels, { ...access, voice: ['missing'] }),
    /nao encontrados: missing/
  );
  assert.throws(
    () => guestChannels.validateAccessChannels(channels, { ...access, voice: ['read'] }),
    /repetidos.*read/
  );
});

test('detecta canal privado sem overwrite e aplica apenas a divergencia', async () => {
  const guestRole = { id: require('../src/config/ids').roles.guest };
  const edits = [];
  function channel(id, overwrite) {
    return {
      id,
      permissionOverwrites: {
        cache: new Map(overwrite ? [[guestRole.id, overwrite]] : []),
        async edit(role, permissions) {
          edits.push({ id, role, permissions });
        }
      }
    };
  }

  const hidden = {
    allow: new PermissionsBitField(),
    deny: new PermissionsBitField(['ViewChannel'])
  };
  const guild = {
    roles: { cache: new Map([[guestRole.id, guestRole]]) },
    channels: {
      fetch: async () => {},
      cache: new Map([
        ['explicit', channel('explicit', hidden)],
        ['inherited', channel('inherited')]
      ])
    }
  };
  const emptyAllowlist = { readOnly: [], writable: [], voice: [] };
  const audit = await guestChannels.syncGuestChannelPermissions(guild, { access: emptyAllowlist });
  assert.deepEqual(audit.filter(row => row.changed).map(row => row.id), ['inherited']);
  assert.deepEqual(edits, []);

  await guestChannels.syncGuestChannelPermissions(guild, { access: emptyAllowlist, apply: true });
  assert.deepEqual(edits, [{
    id: 'inherited',
    role: guestRole,
    permissions: { ViewChannel: false }
  }]);
});
