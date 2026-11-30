const metrics = new Map();

function runTask(task, logger = console, { expectedAt, now = Date.now } = {}) {
  let state = metrics.get(task);
  if (!state) {
    state = { name: task.errorMessage, active: false, runs: 0, failures: 0, skipped: 0 };
    metrics.set(task, state);
  }
  if (state.active) {
    state.skipped++;
    return Promise.resolve();
  }
  const started = now();
  state.active = true;
  state.runs++;
  state.lastDelayMs = expectedAt == null ? 0 : Math.max(0, started - expectedAt);
  return Promise.resolve()
    .then(task.run)
    .catch((error) => {
      state.failures++;
      logger.error(task.errorMessage, error);
    })
    .finally(() => {
      state.lastDurationMs = Math.max(0, now() - started);
      state.active = false;
    });
}

function runTasks(tasks, logger = console, timing) {
  return Promise.all(tasks.map((task) => runTask(task, logger, timing)));
}

function scheduleTaskGroups(groups, options = {}) {
  const setIntervalFn = options.setIntervalFn || setInterval;
  const logger = options.logger || console;

  const now = options.now || Date.now;
  return groups.map((group) => {
    let expectedAt = now() + group.intervalMs;
    return setIntervalFn(() => {
      const scheduledAt = expectedAt;
      const missed = Math.max(0, Math.floor((now() - scheduledAt) / group.intervalMs));
      expectedAt += (missed + 1) * group.intervalMs;
      return runTasks(group.tasks, logger, { expectedAt: scheduledAt, now });
    }, group.intervalMs);
  });
}

function getTaskMetrics() {
  return Array.from(metrics.values(), state => ({ ...state }));
}

module.exports = {
  getTaskMetrics,
  runTask,
  runTasks,
  scheduleTaskGroups
};
