import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient, normalizeStatus, normalizeHolidays, normalizeLeaves, toISTDateStr } from '../src/qandle.js';
import { punchDecision } from '../src/schedule.js';

// A fake fetch that answers from a queue and records each request.
function fakeFetch(responses) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, ...init, body: init.body?.toString() });
    const next = responses.shift();
    if (!next) throw new Error(`unexpected request ${init.method} ${url}`);
    if (next instanceof Error) throw next;
    return new Response(JSON.stringify(next.body), { status: next.status ?? 200 });
  };
  return { impl, calls };
}

const ok = (data) => ({ body: { status: 'success', data } });
const client = (impl) => createClient({ baseUrl: 'https://x.qandle.com', fetchImpl: impl, retryDelayMs: 0 });

test('login posts a form and later calls carry the bearer token', async () => {
  const f = fakeFetch([ok({ accessToken: 'tok' }), ok({ can_clock_in: true, clock_in_second: 0 })]);
  const c = client(f.impl);
  await c.login('me@x.com', 'pw');
  await c.getStatus();
  assert.equal(f.calls[0].url, 'https://x.qandle.com/auth/login');
  assert.equal(f.calls[0].body, 'email=me%40x.com&password=pw');
  assert.equal(f.calls[1].url, 'https://x.qandle.com/timeattendance/employee/clockin-time');
  assert.equal(f.calls[1].headers.Authorization, 'Bearer tok');
});

test('login stops with a clear error when Qandle asks for an OTP', async () => {
  const f = fakeFetch([ok({ otp_token: 'abc' })]);
  await assert.rejects(client(f.impl).login('a', 'b'), /OTP/);
});

test('Qandle error messages come through', async () => {
  const f = fakeFetch([{ body: { status: 'error', message: 'Invalid credentials' } }]);
  await assert.rejects(client(f.impl).login('a', 'b'), /Invalid credentials/);
});

test('reads retry on 5xx and network errors', async () => {
  const f = fakeFetch([ok({ accessToken: 't' }), { status: 502, body: {} }, new TypeError('ECONNRESET'), ok({ can_clock_in: true })]);
  const c = client(f.impl);
  await c.login('a', 'b');
  const s = await c.getStatus();
  assert.equal(s.canClockIn, true);
  assert.equal(f.calls.length, 4);
});

test('the punch is never retried, because it is a toggle', async () => {
  const f = fakeFetch([ok({ accessToken: 't' }), { status: 502, body: {} }]);
  const c = client(f.impl);
  await c.login('a', 'b');
  await assert.rejects(c.punch(), /HTTP 502/);
  assert.equal(f.calls.length, 2);
});

test('a 401 logs in again once and repeats the call', async () => {
  const f = fakeFetch([ok({ accessToken: 'old' }), { status: 401, body: { message: 'expired' } }, ok({ accessToken: 'new' }), ok({ can_clock_in: false, clock_in_second: 60 })]);
  const c = client(f.impl);
  await c.login('a', 'b');
  const s = await c.getStatus();
  assert.equal(s.clockedIn, true);
  assert.equal(f.calls[3].headers.Authorization, 'Bearer new');
});

test('normalizeStatus mirrors the web UI', () => {
  assert.equal(normalizeStatus({ can_clock_in: true, clock_in_second: 0 }).clockedIn, false);
  assert.equal(normalizeStatus({ can_clock_in: false, clock_in_second: 120, clock_in_time: 1764646200 }).clockedIn, true);
  assert.equal(normalizeStatus({ can_clock_in: false, clock_in_second: 0 }).clockedIn, false);
  assert.equal(normalizeStatus({ reporting_method: 'start_end_time' }).selfReport, true);
});

test('punchDecision never sends a punch that would go the wrong way', () => {
  assert.deepEqual(punchDecision('in', { clockedIn: false, canClockIn: true }), { punch: true });
  assert.match(punchDecision('in', { clockedIn: true, canClockIn: false }).note, /already clocked in/);
  assert.ok(punchDecision('in', { clockedIn: false, canClockIn: false }).error);
  assert.deepEqual(punchDecision('out', { clockedIn: true, canClockIn: false }), { punch: true });
  assert.equal(punchDecision('out', { clockedIn: false, canClockIn: true }).punch, false);
});

test('toISTDateStr handles the date shapes Qandle uses', () => {
  assert.equal(toISTDateStr('2026-12-25'), '2026-12-25');
  assert.equal(toISTDateStr('2026-12-25 00:00:00'), '2026-12-25');
  assert.equal(toISTDateStr('25-12-2026'), '2026-12-25');
  assert.equal(toISTDateStr('25/12/2026'), '2026-12-25');
  assert.equal(toISTDateStr(1782345600), toISTDateStr(1782345600 * 1000)); // seconds and ms agree
  assert.equal(toISTDateStr(1798137000), '2026-12-25'); // 2026-12-24T18:30Z is midnight IST on the 25th
  assert.equal(toISTDateStr('2026-12-24T18:30:00.000Z'), '2026-12-25'); // UTC instant, IST date
  assert.equal(toISTDateStr(''), null);
  assert.equal(toISTDateStr('soon'), null);
});

// Shape as a live Qandle server returned it in December 2026: dates are Unix seconds as strings.
test('holidays: mandatory and active only, dates in IST', () => {
  const list = [
    { date: '1769365800', name: 'Republic Day', is_restricted: false, status: true, is_holiday: true },
    { date: '1798137000', name: 'Optional', is_restricted: true, status: true, is_holiday: true },
    { date: '1777573800', name: 'Withdrawn', is_restricted: false, status: false, is_holiday: true },
  ];
  assert.deepEqual(normalizeHolidays(list), [{ date: '2026-01-26', name: 'Republic Day' }]);
  assert.deepEqual(normalizeHolidays(undefined), []);
});

test('leaves: only approved statuses count, day types carried through', () => {
  const list = [
    { from_date: '2026-12-01', to_date: '2026-12-02', status: 3, name: 'Casual', from_leave_type: 1, to_leave_type: 2 },
    { from_date: '2026-12-03', to_date: '2026-12-03', status: 1, name: 'Pending' },
    { from_date: '2026-12-04', to_date: '2026-12-04', status: 14, name: 'Rejected' },
    { from_date: '05-12-2026', status: 8, name: 'Hours', from_hours: '10:00', to_hours: '12:00' },
    { from_date: '2026-12-09', to_date: '2026-12-09', status: 3, name: 'Hours2', from_hours: '10:00', to_hours: '12:00' },
  ];
  assert.deepEqual(normalizeLeaves(list), [
    { from: '2026-12-01', to: '2026-12-02', fromType: 1, toType: 2, hourly: false, type: 'Casual' },
    { from: '2026-12-05', to: '2026-12-05', fromType: 1, toType: 1, hourly: true, type: 'Hours' },
    { from: '2026-12-09', to: '2026-12-09', fromType: 1, toType: 1, hourly: true, type: 'Hours2' },
  ]);
});

test('a null body is a clear Qandle error, not a TypeError', async () => {
  const f = fakeFetch([{ body: null }]);
  await assert.rejects(client(f.impl).login('a', 'b'), (err) => err.name === 'QandleError' && /not a JSON object/.test(err.message));
});

test('a request that never answers times out and is retried', async () => {
  let n = 0;
  const impl = (url, init) => {
    n++;
    if (n === 1) {
      // AbortSignal.timeout's timer doesn't hold the process open, so this stand-in for a stalled server does.
      const keepAlive = setInterval(() => {}, 1000);
      return new Promise((_, reject) => init.signal.addEventListener('abort', () => (clearInterval(keepAlive), reject(init.signal.reason))));
    }
    return Promise.resolve(new Response(JSON.stringify({ status: 'success', data: { accessToken: 't' } })));
  };
  await createClient({ baseUrl: 'https://x.qandle.com', fetchImpl: impl, retryDelayMs: 0, timeoutMs: 50 }).login('a', 'b');
  assert.equal(n, 2);
});
