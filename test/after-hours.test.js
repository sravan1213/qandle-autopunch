import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readConfig } from '../src/config.js';
import { parseDuration, parseMinutes, afterHoursPlan, formatDuration, istInstant } from '../src/schedule.js';
import { main } from '../src/punch.js';

const MIN = 60 * 1000;
const at = (hhmm) => istInstant('2026-12-02', hhmm); // a Wednesday

test('parseDuration: H:MM to ms, blank is off, junk and silly values rejected', () => {
  assert.equal(parseDuration('9:10', 'OUT_AFTER'), (9 * 60 + 10) * MIN);
  assert.equal(parseDuration('09:00', 'OUT_AFTER'), 9 * 60 * MIN);
  assert.equal(parseDuration('', 'OUT_AFTER'), null);
  assert.equal(parseDuration(undefined, 'OUT_AFTER'), null);
  assert.throws(() => parseDuration('9h10', 'OUT_AFTER'), /OUT_AFTER must look like 9:10/);
  assert.throws(() => parseDuration('9:75', 'OUT_AFTER'), /must look like/);
  assert.throws(() => parseDuration('0:30', 'OUT_AFTER'), /between 1:00 and 16:00/);
  assert.throws(() => parseDuration('17:00', 'OUT_AFTER'), /between 1:00 and 16:00/);
  assert.equal(formatDuration(parseDuration('9:10', 'X')), '9:10');
});

test('parseMinutes: default when blank, 0..60 only', () => {
  assert.equal(parseMinutes('', 'OUT_RANDOM_MIN', 10), 10);
  assert.equal(parseMinutes('0', 'OUT_RANDOM_MIN', 10), 0);
  assert.equal(parseMinutes('15', 'OUT_RANDOM_MIN', 10), 15);
  assert.throws(() => parseMinutes('61', 'OUT_RANDOM_MIN', 10), /0 to 60/);
  assert.throws(() => parseMinutes('5.5', 'OUT_RANDOM_MIN', 10), /whole minutes/);
});

test('afterHoursPlan: far away waits for a later run, close or past acts', () => {
  const afterMs = parseDuration('9:10', 'X');
  const clockInTime = at('08:45'); // due 17:55
  assert.deepEqual(afterHoursPlan({ now: at('17:00'), clockInTime, afterMs }), { due: at('17:55'), act: false, waitMs: 55 * MIN });
  assert.deepEqual(afterHoursPlan({ now: at('17:40'), clockInTime, afterMs }), { due: at('17:55'), act: true, waitMs: 15 * MIN });
  assert.deepEqual(afterHoursPlan({ now: at('17:40'), clockInTime, afterMs, randomMs: 10 * MIN }), { due: at('18:05'), act: true, waitMs: 25 * MIN });
  assert.deepEqual(afterHoursPlan({ now: at('19:00'), clockInTime, afterMs }), { due: at('17:55'), act: true, waitMs: 0 });
});

const cfgFrom = (env = {}) => readConfig({
  argv: [],
  env: { QANDLE_BASE_URL: 'https://x.qandle.com', QANDLE_EMAIL: 'e', QANDLE_PASSWORD: 'p', OUT_AFTER: '9:10', ...env },
});

// A fake Qandle: getStatus answers from a queue (last answer repeats); records punches.
function fakeQandle(statuses) {
  const calls = { punch: 0 };
  return {
    calls,
    client: {
      login: async () => {},
      getHolidays: async () => [],
      getLeaves: async () => [],
      getStatus: async () => (statuses.length > 1 ? statuses.shift() : statuses[0]),
      punch: async () => { calls.punch++; },
    },
  };
}
const clockedIn = (hhmm) => ({ clockedIn: true, canClockIn: false, clockInTime: at(hhmm), workedSeconds: 1, needsShiftDate: false, selfReport: false });
const clockedOut = { clockedIn: false, canClockIn: true, clockInTime: null, workedSeconds: 0, needsShiftDate: false, selfReport: false };

async function scheduledOut(nowHHMM, statuses, { rand = () => 0, env } = {}) {
  const q = fakeQandle(statuses);
  const waits = [];
  await main(cfgFrom(env), { client: q.client, now: at(nowHHMM), rand, wait: async (ms) => { waits.push(ms); } });
  return { punches: q.calls.punch, waits };
}

test('after hours: an early check does nothing', async () => {
  const r = await scheduledOut('17:00', [clockedIn('08:45')]);
  assert.deepEqual(r, { punches: 0, waits: [] });
});

test('after hours: the check within 25 min waits for 9:10 after clock-in, then punches', async () => {
  const r = await scheduledOut('17:40', [clockedIn('08:45'), clockedIn('08:45'), clockedOut]);
  assert.equal(r.punches, 1);
  assert.equal(r.waits[0], 15 * MIN); // until 17:55
});

test('after hours: random minutes push the moment later', async () => {
  const r = await scheduledOut('17:40', [clockedIn('08:45'), clockedIn('08:45'), clockedOut], { rand: () => 0.5 });
  assert.equal(r.waits[0], 20 * MIN); // 17:55 + 5 min
});

test('after hours: a late check (past due) punches straight away, even hours after the window', async () => {
  const r = await scheduledOut('22:30', [clockedIn('08:45'), clockedIn('08:45'), clockedOut]);
  assert.equal(r.punches, 1);
  assert.notEqual(r.waits[0], undefined);
  assert.ok(r.waits[0] <= 3000, 'only the short wait before re-checking Qandle');
});

test('after hours: not clocked in means nothing to do', async () => {
  const r = await scheduledOut('18:00', [clockedOut]);
  assert.deepEqual(r, { punches: 0, waits: [] });
});

test('after hours: clocked out by hand while waiting means no punch', async () => {
  const r = await scheduledOut('17:40', [clockedIn('08:45'), clockedOut]);
  assert.equal(r.punches, 0);
});

test('without OUT_AFTER, clock-out keeps the window rules', async () => {
  await assert.rejects(scheduledOut('22:30', [clockedIn('08:45')], { env: { OUT_AFTER: '' } }), /after the clock-out window/);
});
