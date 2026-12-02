const DEFAULT_MIN_INTERVAL_MS = 350;
const DEFAULT_RETRIES = 5;
const DEFAULT_TIMEOUT_MS = 45000;
const RATE_LIMIT_BACKOFF_MS = 5000;
const MAX_RATE_LIMIT_BACKOFF_MS = 60000;

const queues = new WeakMap();

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function minIntervalMs(options = {}) {
  const override = Number(options.minIntervalMs);
  if (Number.isFinite(override) && override >= 0) return override;
  const configured = Number(process.env.ALBION_API_MIN_INTERVAL_MS);
  return Number.isFinite(configured) && configured >= 0 ? configured : DEFAULT_MIN_INTERVAL_MS;
}

function retryAfterMs(value) {
  const header = value?.headers?.get?.('retry-after');
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const date = Date.parse(header);
  return Number.isNaN(date) ? null : Math.max(0, date - Date.now());
}

function retryDelayMs(error, attempt, options) {
  if (error?.retryAfterMs != null) {
    const serverDelay = Number(error.retryAfterMs);
    if (Number.isFinite(serverDelay) && serverDelay >= 0) return serverDelay;
  }
  return Math.min(options.maxRetryDelayMs ?? 30000, 1000 * (2 ** (attempt - 1)))
    + Math.floor(Math.random() * (options.jitterMs ?? 250));
}

function apiError(response) {
  const error = new Error(`API Albion respondeu ${response.status}.`);
  error.status = response.status;
  error.retryable = response.status === 429 || response.status >= 500;
  error.retryAfterMs = retryAfterMs(response);
  return error;
}

function enqueueRequest(fetchImpl, operation, options = {}) {
  if (!queues.has(fetchImpl)) queues.set(fetchImpl, { tail: Promise.resolve(), nextRequestAt: 0, rateLimitBackoffMs: 0 });
  const queue = queues.get(fetchImpl);
  const waitImpl = options.waitImpl || wait;
  const task = queue.tail.then(async () => {
    const delay = queue.nextRequestAt - Date.now();
    if (delay > 0) await waitImpl(delay);
    queue.nextRequestAt = 0;
    try {
      const result = await operation();
      queue.rateLimitBackoffMs = 0;
      return result;
    } catch (error) {
      if (error?.status === 429) {
        queue.rateLimitBackoffMs = Math.min(MAX_RATE_LIMIT_BACKOFF_MS,
          queue.rateLimitBackoffMs * 2 || RATE_LIMIT_BACKOFF_MS);
        queue.nextRequestAt = Date.now() + (error.retryAfterMs ?? queue.rateLimitBackoffMs);
      } else if (Number.isFinite(error?.retryAfterMs) && error.retryAfterMs >= 0) {
        queue.nextRequestAt = Date.now() + error.retryAfterMs;
      }
      throw error;
    } finally {
      queue.nextRequestAt = Math.max(queue.nextRequestAt, Date.now() + Math.max(minIntervalMs(options), options.requestSpacingMs ?? 0));
    }
  });
  queue.tail = task.catch(() => {});
  return task;
}

async function requestAlbionJson(fetchImpl, url, options = {}) {
  const retries = options.retries ?? DEFAULT_RETRIES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let lastError;

  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      return await enqueueRequest(fetchImpl, async () => {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), timeoutMs);
        try {
          const response = await fetchImpl(url, {
            signal: controller.signal,
            headers: { Accept: 'application/json', ...(options.headers || {}) }
          });
          if (!response.ok) {
            const error = apiError(response);
            try {
              await response.body?.cancel();
            } catch (cleanupError) {
              error.cleanupError = cleanupError;
            }
            throw error;
          }
          return await response.json();
        } finally {
          clearTimeout(timeout);
        }
      }, options);
    } catch (error) {
      lastError = error;
      const code = error?.code || error?.cause?.code;
      const retryable = error?.name === 'AbortError' || error?.retryable || error instanceof TypeError
        || ['EAI_AGAIN', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT'].includes(code);
      if (!retryable || attempt === retries) break;
      // A fila comum aplica a espera do 429 e qualquer Retry-After.
      if (error?.status !== 429 && error?.retryAfterMs == null) {
        await (options.waitImpl || wait)(retryDelayMs(error, attempt, options));
      }
    }
  }

  const detail = lastError?.name === 'AbortError'
    ? `timeout de ${Math.round(timeoutMs / 1000)}s`
    : lastError?.message || 'erro desconhecido';
  throw new Error(`Falha na API Albion após ${retries} tentativa(s): ${detail}`, { cause: lastError });
}

module.exports = {
  requestAlbionJson,
  retryAfterMs,
  wait
};
