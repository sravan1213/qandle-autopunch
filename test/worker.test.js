import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seededRand, workerConfig, scheduledRun, daySeed, ntfyUrl, ntfySender, shouldAlert, telegramSender, notifier } from '../worker/lib.js';
import { istInstant, overdueWaitMs, OVERDUE_GRACE_MS } from '../src/schedule.js';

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

test('workerConfig: marks runs scheduled, 5-minute lookahead, SKIP_DATES list', () => {
  const cfg = workerConfig({ ...env, SKIP_DATES: '2026-12-24,2026-12-31', NOT_A_SETTING: 'x' });
  assert.equal(cfg.fromCron, true);
  assert.equal(cfg.lookaheadMs, 5 * 60000);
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

// --- notifications ---------------------------------------------------------------------------
const recorder = () => { const sent = []; return { sent, notify: async (text, opts) => { sent.push({ text, ...opts }); } }; };

test('ntfyUrl: topic name -> ntfy.sh URL, full https URL kept, blank = off', () => {
  assert.equal(ntfyUrl('qandle-abc'), 'https://ntfy.sh/qandle-abc');
  assert.equal(ntfyUrl('https://ntfy.example.com/t'), 'https://ntfy.example.com/t');
  assert.equal(ntfyUrl(''), null);
  assert.equal(ntfyUrl(undefined), null);
  assert.equal(ntfySender(''), null);
});

test('ntfySender: POSTs the text with a title; a failed send throws', async () => {
  const calls = [];
  const ok = ntfySender('t1', async (url, init) => { calls.push({ url, init }); return { ok: true }; });
  await ok('hello', { priority: 'high', tags: 'warning' });
  assert.equal(calls[0].url, 'https://ntfy.sh/t1');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.body, 'hello');
  assert.equal(calls[0].init.headers.Priority, 'high');
  const bad = ntfySender('t1', async () => ({ ok: false, status: 429 }));
  await assert.rejects(bad('x'), /HTTP 429/);
});

test('notify: one message per punch, none for "not yet" runs', async () => {
  const st = { now: status(true, '08:52') };
  const { client, wait } = fake(st);
  const { sent, notify } = recorder();
  for (let m = 17 * 60; m <= 22 * 60 + 55; m += 5) {
    const hhmm = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    await scheduledRun(env, at(hhmm), { client, wait, notify });
  }
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /^Clocked out at \d\d:\d\d IST\.$/);
});

test('notify: test mode says what it would do', async () => {
  const st = { now: status(false) };
  const { client, wait } = fake(st);
  const { sent, notify } = recorder();
  await scheduledRun({ ...env, DRY_RUN: 'true' }, at('09:05'), { client, wait, notify });
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /^Test mode: would clock in now/);
});

test('notify: a failing punch alerts at once and still fails the run', async () => {
  const st = { now: status(false) };
  const { client, wait } = fake(st);
  client.punch = async () => { throw new Error('HTTP 500'); };
  const { sent, notify } = recorder();
  await assert.rejects(scheduledRun(env, at('08:55'), { client, wait, notify }), /HTTP 500/); // 08:55 IST is not an alert slot
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /^Qandle punch failed: .*HTTP 500/);
  assert.equal(sent[0].priority, 'high');
});

test('notify: a repeating error (bad password) alerts only on the alert slots', async () => {
  const { client, wait } = fake({ now: status(false) });
  client.login = async () => { throw new Error('wrong password'); };
  const { sent, notify } = recorder();
  const slots = ['08:50', '08:55', '09:00', '09:05'];
  for (const hhmm of slots) await scheduledRun(env, at(hhmm), { client, wait, notify }).catch(() => {});
  assert.equal(sent.length, 2); // 08:50 and 09:05 (03:20 and 03:35 UTC)
});

test('shouldAlert: punch attempts always; otherwise fixed UTC slots', () => {
  const utc = (h, m) => new Date(Date.UTC(2026, 11, 2, h, m));
  assert.equal(shouldAlert(utc(12, 25), { punchAttempt: true }), true);
  assert.equal(shouldAlert(utc(12, 25), new Error('x')), false);
  assert.equal(shouldAlert(utc(13, 0), new Error('x')), true);
  assert.equal(shouldAlert(utc(3, 20), new Error('x')), true);
  assert.equal(shouldAlert(utc(11, 30), new Error('x')), true);
});

test('notify failures never stop a punch', async () => {
  const st = { now: status(false) };
  const { calls, client, wait } = fake(st);
  await scheduledRun(env, at('09:05'), { client, wait, notify: async () => { throw new Error('ntfy down'); } });
  assert.equal(calls.punch, 1);
  assert.equal(st.now.clockedIn, true);
});

test('telegramSender: needs token and chat; posts JSON; high priority gets a warning sign', async () => {
  assert.equal(telegramSender('', '1'), null);
  assert.equal(telegramSender('123:abc', ''), null);
  const calls = [];
  const send = telegramSender('123:abc', '42', async (url, init) => { calls.push({ url, init }); return { ok: true }; });
  await send('Clocked in at 08:54 IST.');
  await send('Qandle punch failed: x', { priority: 'high' });
  assert.equal(calls[0].url, 'https://api.telegram.org/bot123:abc/sendMessage');
  assert.deepEqual(JSON.parse(calls[0].init.body), { chat_id: '42', text: 'Qandle: Clocked in at 08:54 IST.' });
  assert.match(JSON.parse(calls[1].init.body).text, /^⚠️ Qandle: Qandle punch failed/);
  const bad = telegramSender('123:abc', '42', async () => ({ ok: false, status: 401 }));
  await assert.rejects(bad('x'), (err) => /HTTP 401/.test(err.message) && !err.message.includes('123:abc'));
});

test('notifier: sends to every configured channel; fails only if all fail', async () => {
  assert.equal(notifier({}), null);
  const hits = [];
  const both = { NTFY_TOPIC: 't', TELEGRAM_BOT_TOKEN: '1:a', TELEGRAM_CHAT_ID: '9' };
  await notifier(both, async (url) => { hits.push(url); return { ok: true }; })('hi');
  assert.equal(hits.length, 2);
  await notifier(both, async (url) => ({ ok: url.includes('telegram') }))('hi'); // one works: fine
  await assert.rejects(notifier(both, async () => ({ ok: false, status: 500 }))('hi'), /HTTP 500/);
});

test('scheduledRun uses Telegram from env secrets', async () => {
  const st = { now: status(false) };
  const { client, wait } = fake(st);
  const posted = [];
  const fetchImpl = async (url, init) => { posted.push({ url, body: init.body }); return { ok: true }; };
  await scheduledRun({ ...env, TELEGRAM_BOT_TOKEN: '1:a', TELEGRAM_CHAT_ID: '9' }, at('09:05'), { client, wait, fetchImpl });
  assert.equal(posted.length, 1);
  assert.match(JSON.parse(posted[0].body).text, /^Qandle: Clocked in at/);
});

test('overdueWaitMs: waits only when the time passed less than 2 minutes ago', () => {
  assert.equal(overdueWaitMs(1000, 500), 0); // not due yet
  assert.equal(overdueWaitMs(1000, 1000), OVERDUE_GRACE_MS);
  assert.equal(overdueWaitMs(0, 30000), OVERDUE_GRACE_MS - 30000);
  assert.equal(overdueWaitMs(0, OVERDUE_GRACE_MS), 0); // long past: the previous run finished
});

test('every clock-in minute is reachable, and a slow Qandle never causes a double punch', async () => {
  const minutes = new Set();
  for (let i = 0; i < 300; i++) {
    const email = `user${i}@x.com`;
    // Qandle shows a punch 10 s after it is sent, so the next run may start before it shows.
    const events = []; let clock = 0, punches = 0, punchedAt;
    const client = {
      login: async () => {}, getHolidays: async () => [], getLeaves: async () => [],
      getStatus: async () => { const c = events.filter((t) => t <= clock).length % 2 === 1; return { clockedIn: c, canClockIn: !c, clockInTime: c ? new Date(events[0] - 10000) : null, workedSeconds: 1, needsShiftDate: false, selfReport: false }; },
      punch: async () => { punches++; punchedAt ??= clock; events.push(clock + 10000); },
    };
    const realNow = Date.now;
    try {
      for (const hhmm of ['08:50', '08:55', '09:00', '09:05']) {
        clock = istInstant('2026-12-02', hhmm).getTime(); Date.now = () => clock;
        await scheduledRun({ ...env, QANDLE_EMAIL: email }, new Date(clock), { client, wait: async (ms) => { clock += ms; }, notify: null });
      }
    } finally { Date.now = realNow; }
    assert.equal(punches, 1, email);
    minutes.add(new Date(punchedAt + 19800000).getUTCMinutes());
  }
  assert.deepEqual([...minutes].sort((a, b) => a - b), [50, 51, 52, 53, 54, 55, 56, 57, 58, 59]);
});
