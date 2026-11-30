const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const commands = require('../src/commands/definitions');
const { groups } = require('../src/config/permissions');

test('catálogo corresponde aos comandos registrados e às permissões internas', () => {
  const catalog = readFileSync(path.join(__dirname, '../docs/COMANDOS.md'), 'utf8');
  const names = [...catalog.matchAll(/^\| \/(\w+) \|/gm)].map((match) => match[1]);
  assert.deepEqual(names.sort(), commands.map(({ name }) => name).sort());
  const permissions = catalog.split('## Permissões internas')[1];
  const roles = [...permissions.matchAll(/^\| (\w+) \| ([\w, ]+) \|/gm)]
    .map(([, action, roleNames]) => [action, roleNames.split(', ')]);
  assert.deepEqual(Object.fromEntries(roles), groups);
});
