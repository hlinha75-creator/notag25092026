// Callers provide active DPS only. Editing a choice releases its own stock.
function dpsAvailability(slots, pool, active, discordId) {
  const current = active.find(p => p.discord_id === discordId);
  const others = active.filter(p => p.discord_id !== discordId);
  const counts = new Map();
  for (const { custom_weapon_key: key } of others) counts.set(key, (counts.get(key) || 0) + 1);
  const missing = pool.filter(w => w.mandatory && !counts.has(w.weapon_key)).length;
  const free = Number(slots || 0) - others.length;
  return pool.map(weapon => {
    const remaining = Number(weapon.max_quantity) - (counts.get(weapon.weapon_key) || 0);
    let reason = null;
    if (free <= 0) reason = 'full';
    else if (remaining <= 0) reason = 'stock';
    else if (!weapon.mandatory && free - 1 < missing) reason = 'mandatory';
    return { weapon, remaining, current: current?.custom_weapon_key === weapon.weapon_key, reason };
  });
}

module.exports = { dpsAvailability };
