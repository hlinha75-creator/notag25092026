const { Client } = require('discord.js');
const web = require('../../src/web/server');
const start = web.startWebServer;

Client.prototype.login = async function (token) {
  if (token !== 'notag-linux-fixture') throw new Error('Token não autorizado no ensaio');
};
web.startWebServer = function (client) {
  const server = start(client);
  server.once('listening', () => process.send({ port: server.address().port }));
  return server;
};
require('../../src/index');
if (process.platform === 'win32') {
  process.on('message', message => {
    if (message === 'shutdown') process.emit('SIGTERM');
  });
}
