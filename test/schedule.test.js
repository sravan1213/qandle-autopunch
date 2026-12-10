import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  toIST,
  istInstant,
  pickAction,
  randomTarget,
  parseSkipDates,
  skipReason,
  leaveHalves,
  runTiming,
} from '../src/schedule.js';

// Wednesday 2026-12-02 in IST
const wedIST = (hhmm) => istInstant('2026-12-02', hhmm);

test('toIST rolls the date over at IST midnight, not UTC midnight', () => {
  // 2026-12-01 19:00 UTC is 2026-12-02 00:30 IST
  const t = toIST(new Date('2026-12-01T19:00:00Z'));
  assert.equal(t.dateStr, '2026-12-02');
  assert.equal(t.hour, 0);
  assert.equal(t.minute, 30);
  assert.equal(t.weekday, 3);
});

test('istInstant converts IST wall time to UTC', () => {
  assert.equal(istInstant('2026-12-02', '09:00').toISOString(), '2026-12-02T03:30:00.000Z');
});

test('pickAction: morning is in, afternoon is out', () => {
  assert.equal(pickAction(wedIST('08:35')), 'in');
  assert.equal(pickAction(wedIST('12:59')), 'in');
  assert.equal(pickAction(wedIST('13:00')), 'out');
  assert.equal(pickAction(wedIST('17:50')), 'out');
});

test('randomTarget stays inside the window', () => {
  assert.equal(randomTarget(wedIST('08:35'), 'in', () => 0).getTime(), wedIST('08:50').getTime());
  assert.ok(randomTarget(wedIST('08:35'), 'in', () => 0.9999) < wedIST('09:00'));
  assert.equal(randomTarget(wedIST('17:50'), 'out', () => 0.5).getTime(), wedIST('18:05').getTime());
});

test('parseSkipDates ignores comments and blanks, rejects junk', () => {
  const dates = parseSkipDates('# header\n2026-12-25  # Christmas\n\n2026-12-31\n');
  assert.deepEqual([...dates], ['2026-12-25', '2026-12-31']);
  assert.throws(() => parseSkipDates('25/12/2026'), /bad date/);
});

test('skipReason: a normal weekday punches', () => {
  assert.equal(skipReason({ now: wedIST('08:35') }), null);
});

test('skipReason: paused wins over everything', () => {
  assert.match(skipReason({ now: wedIST('08:35'), paused: true }), /paused/);
});

test('skipReason: weekend', () => {
  assert.equal(skipReason({ now: istInstant('2026-12-05', '08:35') }), 'weekend'); // Saturday
  assert.equal(skipReason({ now: istInstant('2026-12-06', '08:35') }), 'weekend'); // Sunday
});

test('skipReason: manual skip date', () => {
  const skipDates = new Set(['2026-12-02']);
  assert.match(skipReason({ now: wedIST('08:35'), skipDates }), /skip-dates/);
});

test('skipReason: Qandle holiday', () => {
  const holidays = [{ date: '2026-12-02', name: 'Test Day' }];
  assert.equal(skipReason({ now: wedIST('08:35'), holidays }), 'holiday: Test Day');
});

const leave = (from, to, fromType = 1, toType = 1, extra = {}) => ({ from, to, fromType, toType, hourly: false, type: 'Casual', ...extra });
const inAt = (leaves) => skipReason({ now: wedIST('08:35'), action: 'in', leaves });
const outAt = (leaves) => skipReason({ now: wedIST('17:50'), action: 'out', leaves });

test('skipReason: full-day leave skips both punches', () => {
  const l = [leave('2026-12-01', '2026-12-03')];
  assert.equal(inAt(l), 'on leave (full day): Casual');
  assert.equal(outAt(l), 'on leave (full day): Casual');
});

test('skipReason: leave on other days does not skip', () => {
  assert.equal(inAt([leave('2026-12-03', '2026-12-04')]), null);
});

test('skipReason: first-half leave skips clock-in only', () => {
  const l = [leave('2026-12-02', '2026-12-02', 2, 2)];
  assert.equal(inAt(l), 'on leave (first half): Casual');
  assert.equal(outAt(l), null);
});

test('skipReason: second-half leave skips clock-out only', () => {
  const l = [leave('2026-12-02', '2026-12-02', 3, 3)];
  assert.equal(inAt(l), null);
  assert.equal(outAt(l), 'on leave (second half): Casual');
});

test('skipReason: hour-based leave never skips', () => {
  assert.equal(inAt([leave('2026-12-02', '2026-12-02', 1, 1, { hourly: true })]), null);
});

test('leaveHalves: single-day and multi-day edges', () => {
  assert.deepEqual(leaveHalves(leave('2026-12-02', '2026-12-02', 2, 3), '2026-12-02'), { first: true, second: true });
  assert.deepEqual(leaveHalves(leave('2026-12-02', '2026-12-02', 2, 1), '2026-12-02'), { first: true, second: false });
  // Starts in the second half of the 2nd, ends after the first half of the 4th.
  const l = leave('2026-12-02', '2026-12-04', 3, 2);
  assert.deepEqual(leaveHalves(l, '2026-12-02'), { first: false, second: true });
  assert.deepEqual(leaveHalves(l, '2026-12-03'), { first: true, second: true });
  assert.deepEqual(leaveHalves(l, '2026-12-04'), { first: true, second: false });
  assert.deepEqual(leaveHalves(l, '2026-12-05'), { first: false, second: false });
});

test('runTiming: normal cron starts get a target in the window', () => {
  const r = runTiming(wedIST('08:35'), 'in', () => 0);
  assert.equal(r.target.getTime(), wedIST('08:50').getTime());
  assert.ok(runTiming(wedIST('18:20'), 'out').target); // backup run after the window still punches
});

test('runTiming: refuses runs far from the window, as when cron is read as UTC', () => {
  assert.match(runTiming(wedIST('14:05'), 'out').error, /before the clock-out window/); // 08:35 UTC
  assert.match(runTiming(wedIST('23:20'), 'out').error, /after the clock-out window/); // 17:50 UTC
  assert.match(runTiming(wedIST('12:30'), 'in').error, /after the clock-in window/);
});
