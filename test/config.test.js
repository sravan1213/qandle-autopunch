import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readConfig, DEFAULT_SKIP_DATES_FILE } from '../src/config.js';
import { parseWindow, parseWindows, runTiming, istInstant, WINDOWS } from '../src/schedule.js';
import { main } from '../src/punch.js';

const creds = { QANDLE_BASE_URL: 'https://x.qandle.com', QANDLE_EMAIL: 'me@x.com', QANDLE_PASSWORD: 'pw' };
const cfgFrom = (env = {}, argv = []) => readConfig({ argv, env: { ...creds, ...env }, cwd: '/work' });

test('readConfig: defaults', () => {
  const c = cfgFrom();
  assert.equal(c.action, '');
  assert.equal(c.dryRun, false);
  assert.equal(c.paused, false);
  assert.equal(c.fromCron, false);
  assert.deepEqual(c.autoOff, { in: false, out: false });
  assert.deepEqual(c.windows, WINDOWS);
  assert.equal(c.skipDatesFile, DEFAULT_SKIP_DATES_FILE);
});

test('readConfig: GitHub sends empty strings for unset variables; they mean "default"', () => {
  const c = cfgFrom({ ACTION: '', DRY_RUN: '', PAUSED: '', AUTO_IN: '', IN_WINDOW: '', OUT_WINDOW: '', SKIP_DATES_FILE: '' });
  assert.equal(c.action, '');
  assert.equal(c.dryRun, false);
  assert.deepEqual(c.autoOff, { in: false, out: false });
  assert.deepEqual(c.windows, WINDOWS);
  assert.equal(c.skipDatesFile, DEFAULT_SKIP_DATES_FILE);
});

test('readConfig: missing credentials are named', () => {
  assert.throws(() => readConfig({ argv: [], env: { QANDLE_BASE_URL: 'u', QANDLE_EMAIL: 'e' } }), /QANDLE_PASSWORD is not set/);
});

test('readConfig: action from flag or env; auto means scheduled; junk rejected', () => {
  assert.equal(cfgFrom({ ACTION: 'status' }).action, 'status');
  assert.equal(cfgFrom({ ACTION: 'out' }, ['--action', 'in']).action, 'in');
  assert.equal(cfgFrom({ ACTION: 'auto' }).action, '');
  assert.throws(() => cfgFrom({ ACTION: 'punch' }), /must be auto, in, out or status/);
});

test('readConfig: switches', () => {
  const c = cfgFrom({ DRY_RUN: 'true', PAUSED: 'yes', AUTO_IN: 'false', AUTO_OUT: 'true', GITHUB_EVENT_NAME: 'schedule' });
  assert.equal(c.dryRun, true);
  assert.equal(c.paused, true);
  assert.equal(c.fromCron, true);
  assert.equal(cfgFrom({ SCHEDULED: 'true' }).fromCron, true);
  assert.equal(cfgFrom({ SCHEDULED: 'false' }).fromCron, false);
  assert.deepEqual(c.autoOff, { in: true, out: false });
  assert.equal(cfgFrom({}, ['--dry-run']).dryRun, true);
});

test('readConfig: windows and skip-dates path', () => {
  const c = cfgFrom({ IN_WINDOW: '09:30-09:45', OUT_WINDOW: '18:30 - 18:40', SKIP_DATES_FILE: 'cfg/skip.txt' });
  assert.deepEqual(c.windows, { in: ['09:30', '09:45'], out: ['18:30', '18:40'] });
  assert.equal(c.skipDatesFile, '/work/cfg/skip.txt');
  assert.equal(cfgFrom({ SKIP_DATES_FILE: '/abs/skip.txt' }).skipDatesFile, '/abs/skip.txt');
});

test('parseWindow rejects bad shapes and backwards windows', () => {
  assert.deepEqual(parseWindow('08:50-09:00', 'X'), ['08:50', '09:00']);
  assert.throws(() => parseWindow('8:50-9:00', 'IN_WINDOW'), /IN_WINDOW must look like/);
  assert.throws(() => parseWindow('24:00-24:10', 'X'), /must look like/);
  assert.throws(() => parseWindow('09:00-08:50', 'X'), /must end after it starts/);
  assert.throws(() => parseWindow('09:00-09:00', 'X'), /must end after it starts/);
});

test('parseWindows keeps clock-in before 13:00 and clock-out after', () => {
  assert.throws(() => parseWindows({ in: '12:50-13:10' }), /IN_WINDOW must end by 13:00/);
  assert.throws(() => parseWindows({ out: '12:00-12:30' }), /OUT_WINDOW must start at 13:00/);
  assert.deepEqual(parseWindows({ in: '12:30-13:00', out: '13:00-13:30' }), { in: ['12:30', '13:00'], out: ['13:00', '13:30'] });
});

test('runTiming uses custom windows', () => {
  const windows = { in: ['09:30', '09:45'], out: ['19:00', '19:10'] };
  const now = istInstant('2026-12-02', '09:15');
  assert.equal(runTiming(now, 'in', () => 0, windows).target.getTime(), istInstant('2026-12-02', '09:30').getTime());
  assert.ok(runTiming(istInstant('2026-12-02', '18:30'), 'out', () => 0, windows).target); // 30 min early: fine
  assert.match(runTiming(istInstant('2026-12-02', '18:00'), 'out', () => 0, windows).error, /before the clock-out window \(19:00-19:10 IST\)/);
});

// A client that must not be touched, for runs that should stop before the network.
const noNetwork = new Proxy({}, { get: (_, name) => () => assert.fail(`unexpected Qandle call: ${String(name)}`) });

test('main: importing punch.js runs nothing, and main stops on a weekend without the network', async () => {
  assert.equal(process.exitCode, undefined);
  await main(cfgFrom(), { client: noNetwork, now: istInstant('2026-12-05', '08:35') }); // Saturday
});

test('main: reads skip dates from the configured file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qandle-'));
  const file = join(dir, 'skip.txt');
  await writeFile(file, '2026-12-02 # day off\n');
  await main(cfgFrom({ SKIP_DATES_FILE: file }), { client: noNetwork, now: istInstant('2026-12-02', '08:35') });
});

test('main: a run far from the custom window fails before logging in', async () => {
  const cfg = cfgFrom({ IN_WINDOW: '10:30-10:40' });
  await assert.rejects(main(cfg, { client: noNetwork, now: istInstant('2026-12-02', '08:35') }), /before the clock-in window \(10:30-10:40 IST\)/);
});
