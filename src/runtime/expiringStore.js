const DEFAULT_TTL_MS = 60 * 60 * 1000;
const activeStores = new Map();
let timer;

function sweepExpiredStores() {
  for (const sweep of activeStores.keys()) sweep();
}

function getExpiringStoreMetrics() {
  let entries = 0;
  for (const size of activeStores.values()) entries += size();
  return { stores: activeStores.size, entries };
}

function createExpiringStore({ ttlMs = DEFAULT_TTL_MS, now = () => Date.now() } = {}) {
  const entries = new Map();
  const size = () => entries.size;

  function release() {
    if (entries.size) return;
    activeStores.delete(sweep);
    if (!activeStores.size && timer) {
      clearInterval(timer);
      timer = undefined;
    }
  }

  function sweep() {
    const time = now();
    for (const [key, entry] of entries) {
      if (entry.expiresAt <= time) entries.delete(key);
    }
    release();
  }

  function remove(key) {
    const deleted = entries.delete(key);
    release();
    return deleted;
  }

  return {
    get(key) {
      const entry = entries.get(key);
      if (!entry) return undefined;
      if (entry.expiresAt > now()) return entry.value;
      remove(key);
    },
    set(key, value, expiresAt = now() + ttlMs) {
      if (!Number.isFinite(expiresAt)) throw new RangeError('Prazo de expiração inválido');
      entries.set(key, { value, expiresAt });
      activeStores.set(sweep, size);
      timer ??= setInterval(sweepExpiredStores, 60_000).unref();
    },
    delete: remove
  };
}

module.exports = { createExpiringStore, getExpiringStoreMetrics, sweepExpiredStores };
