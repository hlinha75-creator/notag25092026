const test = require('node:test');
const assert = require('node:assert/strict');
const { runTask, runTasks, scheduleTaskGroups, getTaskMetrics } = require('../src/runtime/taskScheduler');

test('bootstrap e timers compartilham o bloqueio de cada job independente', async () => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  let runs = 0;
  let other = 0;
  const shared = { errorMessage: 'fixture: shared', run: () => { runs++; return pending; } };
  const independent = { errorMessage: 'fixture: independent', run: () => { other++; } };
  let tick;
  scheduleTaskGroups([{ intervalMs: 100, tasks: [shared, independent] }], {
    setIntervalFn: callback => { tick = callback; }
  });
  const boot = runTasks([shared]);
  tick();
  await Promise.resolve();
  release();
  await boot;
  assert.equal(runs, 1);
  assert.equal(other, 1);
  assert.equal(getTaskMetrics().find(row => row.name === shared.errorMessage).skipped, 1);
});

test('o job pode tentar novamente após erro e expõe duração e atraso', async () => {
  const failures = [];
  const job = { errorMessage: 'fixture: failure', run: () => { throw new Error('fixture'); } };
  const logger = { error: (...args) => failures.push(args) };
  let clock = 120;
  await runTask(job, logger, { expectedAt: 100, now: () => clock++ });
  job.run = () => {};
  await runTask(job, logger, { expectedAt: 110, now: () => clock++ });
  const row = getTaskMetrics().find(item => item.name === job.errorMessage);
  assert.equal(failures.length, 1);
  assert.equal(row.runs, 2);
  assert.equal(row.failures, 1);
  assert.ok(row.lastDurationMs >= 1);
  assert.ok(row.lastDelayMs >= 10);
  assert.equal(row.active, false);
});
