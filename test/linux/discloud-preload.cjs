const net = require('node:net');
const path = require('node:path');

const loopback = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const originalConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const parameters = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = typeof parameters === 'object'
    ? parameters.host || 'localhost'
    : typeof parameters === 'number' ? (typeof args[1] === 'string' ? args[1] : 'localhost') : null;
  if (!loopback.has(host)) throw new Error('Homologação: conexão externa bloqueada');
  return originalConnect.apply(this, args);
};

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__dirname, '../../src/index.js')) {
  const { Client } = require('discord.js');
  Client.prototype.login = async function (token) {
    if (token !== 'notag-discloud-fixture') throw new Error('Token não autorizado na homologação');
  };
}
