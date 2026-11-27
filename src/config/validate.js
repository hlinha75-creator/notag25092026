const required = ['DISCORD_TOKEN', 'CLIENT_ID', 'GUILD_ID', 'DATABASE_PATH',
  'DISCORD_CLIENT_SECRET', 'DASHBOARD_BASE_URL', 'DASHBOARD_SESSION_SECRET'];

function configurationProblems(values, nodeVersion = process.versions.node) {
  const problems = required.filter(name => !String(values[name] || '').trim());
  for (const name of ['CLIENT_ID', 'GUILD_ID']) {
    if (values[name] && !/^\d{17,20}$/.test(values[name])) problems.push(name + ' inválido');
  }
  if (values.GUEST_VOICE_CHANNEL_ID && !/^\d{17,20}$/.test(values.GUEST_VOICE_CHANNEL_ID)) {
    problems.push('GUEST_VOICE_CHANNEL_ID inválido');
  }
  const port = Number(values.PORT || values.DASHBOARD_PORT || 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) problems.push('PORT/DASHBOARD_PORT inválido');
  if (values.DASHBOARD_BASE_URL) {
    try {
      const url = new URL(values.DASHBOARD_BASE_URL);
      if (!(values.NODE_ENV === 'production' ? ['https:'] : ['https:', 'http:']).includes(url.protocol)
        || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error();
    } catch {
      problems.push('DASHBOARD_BASE_URL inválida');
    }
  }
  const [major, minor] = nodeVersion.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 12)) problems.push('Node.js requer >=22.12.0');
  return problems;
}

module.exports = { configurationProblems };
