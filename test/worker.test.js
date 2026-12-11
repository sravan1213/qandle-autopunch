import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seededRand, workerConfig, scheduledRun, daySeed } from '../worker/lib.js';
import { istInstant } from '../src/schedule.js';

const at = (hhmm) => istInstant('2026-12-02', hhmm); // a Wednesday
const env = { QANDLE_BASE_URL: 'https://x.qandle.com', QANDLE_EMAIL: 'e@x', QANDLE_PASSWORD: 'p', OUT_AFTER: '9:10' };
const status = (clockedIn, hhmm) => ({ clockedIn, canClockIn: !clockedIn, clockInTime: clockedIn ? at(hhmm) : null, workedSeconds: 1, needsShiftDate: false, selfReport: false });

function fake(st) {
  const calls = { punch: 0, login: 0, waits: [] };
  const client = {
    login: async () => { calls.login++; },
    getHolidays: async () => [], getLeaves: async () => [],
    getStatus: async () => st.now,
    punch: async () => { calls.punch++; st.now = status(!st.now.clockedIn, '08:52'); },
  };
  return { calls, client, wait: async (ms) => { calls.waits.push(ms); } };
}

test('seededRand: same seed same numbers, different seed different', () => {
  const a = seededRand('2026-12-02|in|e'), b = seededRand('2026-12-02|in|e'), c = seededRand('2026-12-03|in|e');
  const x = a();
  assert.equal(x, b());
  assert.notEqual(x, c());
  assert.ok(x >= 0 && x < 1);
});

test('workerConfig: marks runs scheduled, 4-minute lookahead, SKIP_DATES list', () => {
  const cfg = workerConfig({ ...env, SKIP_DATES: '2026-12-24,2026-12-31', NOT_A_SETTING: 'x' });
  assert.equal(cfg.fromCron, true);
  assert.equal(cfg.lookaheadMs, 4 * 60000);
  assert.equal(cfg.skipDatesText, '2026-12-24\n2026-12-31');
});

test('clock-in: across the 5-minute wake-ups exactly one run punches', async () => {
  // Try several days so the random target lands in different slots.
  for (const day of ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07', '2026-12-08']) {
    const st = { now: status(false) };
    const { calls, client, wait } = fake(st);
    for (const hhmm of ['08:50', '08:55', '09:00', '09:05']) {
      await scheduledRun(env, istInstant(day, hhmm), { client, wait });
    }
    assert.equal(calls.punch, 1, day);
    assert.ok(calls.waits.filter((ms) => ms > 3000).every((ms) => ms < 4 * 60000 + 1000), `${day} waits ${calls.waits}`);
  }
});

test('clock-out: only the run near 9:10 (+0-10 min) after clock-in punches, once', async () => {
  const st = { now: status(true, '08:52') }; // due 18:02-18:12
  const { calls, client, wait } = fake(st);
  for (let m = 17 * 60; m <= 22 * 60 + 55; m += 5) {
    const hhmm = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    await scheduledRun(env, at(hhmm), { client, wait });
  }
  assert.equal(calls.punch, 1);
  assert.equal(st.now.clockedIn, false);
});

test('PAUSED and SKIP_DATES stop the punch before logging in', async () => {
  for (const extra of [{ PAUSED: 'true' }, { SKIP_DATES: '2026-12-02' }]) {
    const st = { now: status(false) };
    const { calls, client, wait } = fake(st);
    await scheduledRun({ ...env, ...extra }, at('09:00'), { client, wait });
    assert.equal(calls.punch, 0);
    assert.equal(calls.login, 0);
  }
});

test('daySeed differs for clock-in and clock-out on the same day', () => {
  assert.notEqual(daySeed(at('08:55'), 'e'), daySeed(at('18:00'), 'e'));
});
