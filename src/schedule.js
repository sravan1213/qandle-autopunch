// Pure scheduling logic: no network, no clock reads. Everything takes `now` so it can be tested.

const IST_OFFSET_MS = 330 * 60 * 1000; // UTC+5:30, no daylight saving

// Punch windows in IST. A random moment inside the window is picked each day.
// These are the defaults; IN_WINDOW / OUT_WINDOW override them (see parseWindows).
export const WINDOWS = {
  in: ['08:50', '09:00'],
  out: ['18:00', '18:10'],
};

// pickAction splits the day here, so the clock-in window must end by it and clock-out start after.
export const MIDDAY = '13:00';

// "HH:MM-HH:MM" -> ['HH:MM', 'HH:MM']; throws on a bad or backwards window.
export function parseWindow(text, name) {
  const m = String(text).trim().match(/^([01]\d|2[0-3]):([0-5]\d)\s*-\s*([01]\d|2[0-3]):([0-5]\d)$/);
  if (!m) throw new Error(`${name} must look like 08:50-09:00 (24 h, IST), not "${text}"`);
  const from = `${m[1]}:${m[2]}`;
  const to = `${m[3]}:${m[4]}`;
  if (from >= to) throw new Error(`${name} must end after it starts, not "${text}"`);
  return [from, to];
}

// { in, out } window texts (blank = default) -> windows object, checked against MIDDAY.
export function parseWindows({ in: inText, out: outText } = {}) {
  const windows = {
    in: inText?.trim() ? parseWindow(inText, 'IN_WINDOW') : WINDOWS.in,
    out: outText?.trim() ? parseWindow(outText, 'OUT_WINDOW') : WINDOWS.out,
  };
  if (windows.in[1] > MIDDAY) throw new Error(`IN_WINDOW must end by ${MIDDAY} IST, not ${windows.in.join('-')}`);
  if (windows.out[0] < MIDDAY) throw new Error(`OUT_WINDOW must start at ${MIDDAY} IST or later, not ${windows.out.join('-')}`);
  return windows;
}

// Calendar fields of an instant as seen in IST.
export function toIST(date) {
  const t = new Date(date.getTime() + IST_OFFSET_MS);
  const dateStr = t.toISOString().slice(0, 10);
  return { dateStr, hour: t.getUTCHours(), minute: t.getUTCMinutes(), weekday: t.getUTCDay() };
}

// The instant of `HH:MM` IST on the IST date `YYYY-MM-DD`.
export function istInstant(dateStr, hhmm) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  return new Date(Date.UTC(y, m - 1, d, hh, mm) - IST_OFFSET_MS);
}

// Scheduled runs don't say which punch they are for; the time of day does.
export function pickAction(now) {
  return toIST(now).hour < Number(MIDDAY.slice(0, 2)) ? 'in' : 'out';
}

export function randomTarget(now, action, rand = Math.random, windows = WINDOWS) {
  const { dateStr } = toIST(now);
  const [from, to] = windows[action];
  const start = istInstant(dateStr, from).getTime();
  const end = istInstant(dateStr, to).getTime();
  return new Date(start + Math.floor(rand() * (end - start)));
}

// How far a scheduled run may start from its window. The crons start 15 minutes before a window;
// anything far outside that means the schedule fires at the wrong time (say, cron read as UTC).
export const EARLIEST_BEFORE_MS = 40 * 60 * 1000;
export const LATEST_AFTER_MS = 3 * 60 * 60 * 1000;

// When a scheduled run should punch: { target } or { error } if the run is far off its window.
export function runTiming(now, action, rand = Math.random, windows = WINDOWS) {
  const { dateStr } = toIST(now);
  const [from, to] = windows[action];
  const window = `${from}-${to} IST`;
  const early = istInstant(dateStr, from).getTime() - now.getTime();
  const late = now.getTime() - istInstant(dateStr, to).getTime();
  if (early > EARLIEST_BEFORE_MS) {
    return { error: `run started ${Math.round(early / 60000)} min before the clock-${action} window (${window}); check the cron times and timezone` };
  }
  if (late > LATEST_AFTER_MS) {
    return { error: `run started ${Math.round(late / 60000)} min after the clock-${action} window (${window}); not punching this late, punch by hand if needed` };
  }
  return { target: randomTarget(now, action, rand, windows) };
}

// "H:MM" -> milliseconds, for OUT_AFTER (e.g. "9:10"). Blank -> null (feature off).
export function parseDuration(text, name) {
  const t = String(text ?? '').trim();
  if (!t) return null;
  const m = t.match(/^(\d{1,2}):([0-5]\d)$/);
  if (!m) throw new Error(`${name} must look like 9:10 (hours:minutes), not "${text}"`);
  const minutes = Number(m[1]) * 60 + Number(m[2]);
  if (minutes < 60 || minutes > 16 * 60) throw new Error(`${name} must be between 1:00 and 16:00, not "${text}"`);
  return minutes * 60 * 1000;
}

// Whole minutes 0..60 for OUT_RANDOM_MIN. Blank -> the default.
export function parseMinutes(text, name, fallback) {
  const t = String(text ?? '').trim();
  if (!t) return fallback;
  if (!/^\d{1,2}$/.test(t) || Number(t) > 60) throw new Error(`${name} must be whole minutes from 0 to 60, not "${text}"`);
  return Number(t);
}

// Clock-out "after hours": the scheduled clock-out checks run every 20 minutes. Each one works out
// when you're due (clock-in + afterMs + randomMs). Within LOOKAHEAD it waits for that moment;
// further away it does nothing and leaves it to a later run.
export const AFTER_HOURS_LOOKAHEAD_MS = 25 * 60 * 1000;

// With frequent runs (lookahead mode), a run whose punch time passed less than this long ago may be
// racing the previous run, which punches at that time: wait until due + this, then read Qandle again.
export const OVERDUE_GRACE_MS = 2 * 60 * 1000;
export function overdueWaitMs(dueMs, nowMs) {
  const late = nowMs - dueMs;
  return late >= 0 && late < OVERDUE_GRACE_MS ? OVERDUE_GRACE_MS - late : 0;
}

export function afterHoursPlan({ now, clockInTime, afterMs, randomMs = 0, lookaheadMs = AFTER_HOURS_LOOKAHEAD_MS }) {
  const due = new Date(clockInTime.getTime() + afterMs + randomMs);
  const waitMs = due.getTime() - now.getTime();
  if (waitMs > lookaheadMs) return { due, act: false, waitMs };
  return { due, act: true, waitMs: Math.max(0, waitMs) };
}

// "9:10" for display.
export const formatDuration = (ms) => `${Math.floor(ms / 3600000)}:${String(Math.round((ms % 3600000) / 60000)).padStart(2, '0')}`;

// One YYYY-MM-DD per line; anything after # is a comment.
export function parseSkipDates(text) {
  const dates = new Set();
  for (const raw of text.split('\n')) {
    const line = raw.split('#')[0].trim();
    if (!line) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(line)) throw new Error(`skip-dates.txt: bad date "${line}"`);
    dates.add(line);
  }
  return dates;
}

// Qandle's punch endpoint is a toggle, so only punch when it moves you the way `action` wants.
// status: { clockedIn, canClockIn } from normalizeStatus.
export function punchDecision(action, { clockedIn, canClockIn }) {
  if (action === 'in') {
    if (clockedIn) return { punch: false, note: 'already clocked in' };
    if (!canClockIn) return { punch: false, error: 'Qandle says you cannot clock in right now' };
    return { punch: true };
  }
  if (!clockedIn) {
    return { punch: false, note: 'not clocked in, so nothing to clock out (already out, or never clocked in today)' };
  }
  return { punch: true };
}

// Qandle leave day types: 1 full day, 2 first half, 3 second half.
// Which halves of `dateStr` a leave takes. Leave counted in hours never takes a whole half.
export function leaveHalves(leave, dateStr) {
  const none = { first: false, second: false };
  if (leave.hourly || dateStr < leave.from || dateStr > leave.to) return none;
  if (leave.from === leave.to) {
    if (leave.fromType === 2 && leave.toType === 3) return { first: true, second: true };
    if (leave.fromType === 2) return { first: true, second: false };
    if (leave.fromType === 3) return { first: false, second: true };
    return { first: true, second: true };
  }
  // A multi-day leave can start in the second half of its first day and end after the first half of its last day.
  const startsSecondHalf = dateStr === leave.from && leave.fromType === 3;
  const endsFirstHalf = dateStr === leave.to && leave.toType === 2;
  return { first: !startsSecondHalf, second: !endsFirstHalf };
}

// holidays: [{ date: 'YYYY-MM-DD', name }]
// leaves:   [{ from, to: 'YYYY-MM-DD', fromType, toType, hourly, type }]  (approved only)
// Clock-in is skipped when the first half is off, clock-out when the second half is off.
// Returns why this punch should be skipped today, or null to punch.
export function skipReason({ now, action, paused = false, skipDates = new Set(), holidays = [], leaves = [] }) {
  const { dateStr, weekday } = toIST(now);
  if (paused) return 'paused (repo variable PAUSED=true)';
  if (weekday === 0 || weekday === 6) return 'weekend';
  if (skipDates.has(dateStr)) return 'listed in skip-dates.txt';
  const holiday = holidays.find((h) => h.date === dateStr);
  if (holiday) return `holiday: ${holiday.name}`;
  const half = action === 'in' ? 'first' : 'second';
  for (const leave of leaves) {
    const halves = leaveHalves(leave, dateStr);
    if (!halves[half]) continue;
    const span = halves.first && halves.second ? 'full day' : `${half} half`;
    return `on leave (${span}): ${leave.type}`;
  }
  return null;
}
