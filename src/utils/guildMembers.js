async function fetchGuildMembersWithRetry(guild, operation = 'busca') {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      return await guild.members.fetch();
    } catch (error) {
      const retryAfter = retryAfterMs(error);
      if (!retryAfter) throw error;
      if (attempt === 3) {
        throw new Error(`Discord limitou a ${operation} da lista de membros. Tente novamente em alguns segundos.`);
      }
      await sleep(retryAfter + 1000);
    }
  }
  throw new Error(`Discord limitou a ${operation} da lista de membros. Tente novamente em alguns segundos.`);
}

function retryAfterMs(error) {
  const direct = Number(error?.data?.retry_after ?? error?.retry_after ?? error?.retryAfter ?? 0);
  if (Number.isFinite(direct) && direct > 0) return Math.ceil(direct * 1000);
  const match = String(error?.message || '').match(/retry after ([\d.]+) seconds/i);
  if (!match) return 0;
  return Math.ceil(Number(match[1]) * 1000);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

module.exports = { fetchGuildMembersWithRetry };
