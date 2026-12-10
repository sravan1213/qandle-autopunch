// Client for the Qandle web API, as Qandle's own web front end calls it. See docs/endpoints.md.

// Leave request statuses that mean the leave is on: Approved, Accelerated, Admin Approved,
// Approver Approved, Team Leader Approved (from buildRequestList in Qandle's time-off service).
const APPROVED_LEAVE_STATUSES = new Set([3, 7, 8, 10, 12]);

const IST_OFFSET_MS = 330 * 60 * 1000;

export class QandleError extends Error {
  constructor(message, { retryable = false, status } = {}) {
    super(message);
    this.name = 'QandleError';
    this.retryable = retryable;
    this.status = status;
  }
}

export function createClient({ baseUrl, fetchImpl = globalThis.fetch, retries = 3, retryDelayMs = 3000, timeoutMs = 30000 }) {
  const base = baseUrl.replace(/\/+$/, '') + '/';
  let token = null;
  let credentials = null;

  async function once(method, path, { form, json }) {
    const headers = { Accept: 'application/json', device: 'website' };
    if (token) headers.Authorization = `Bearer ${token}`;
    let body;
    if (form) body = new URLSearchParams(form);
    else if (json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(json);
    }

    // The timeout covers reading the body too, so a stalled connection can't hang the job.
    let res;
    let text;
    try {
      res = await fetchImpl(base + path, { method, headers, body, signal: AbortSignal.timeout(timeoutMs) });
      text = await res.text();
    } catch (err) {
      const why = err.name === 'TimeoutError' ? `no answer in ${timeoutMs / 1000}s` : err.message;
      throw new QandleError(`${method} ${path}: network error (${why})`, { retryable: true });
    }
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      payload = undefined;
    }
    if (payload === null || typeof payload !== 'object') {
      throw new QandleError(`${method} ${path}: HTTP ${res.status}, response is not a JSON object`, {
        retryable: res.status >= 500,
        status: res.status,
      });
    }
    if (!res.ok || payload.status === 'error') {
      const why = payload.message || `HTTP ${res.status}`;
      throw new QandleError(`${method} ${path}: ${why}`, { retryable: res.status >= 500, status: res.status });
    }
    return payload.data;
  }

  // `retry` is for calls that are safe to repeat. The punch is a toggle, so it never retries.
  async function request(method, path, { form, json, retry = true } = {}) {
    const attempts = retry ? retries : 1;
    let reloggedIn = false;
    for (let attempt = 1; ; attempt++) {
      try {
        return await once(method, path, { form, json });
      } catch (err) {
        if (err.status === 401 && credentials && !reloggedIn && path !== 'auth/login') {
          reloggedIn = true;
          await login(credentials.email, credentials.password);
          attempt--;
          continue;
        }
        if (!err.retryable || attempt >= attempts) throw err;
        await new Promise((r) => setTimeout(r, retryDelayMs * attempt));
      }
    }
  }

  async function login(email, password) {
    token = null;
    const data = await request('POST', 'auth/login', { form: { email, password } });
    if (data?.otp_token) {
      throw new QandleError('Qandle asked for an OTP after the password. Two-step login cannot be automated.');
    }
    if (!data?.accessToken) throw new QandleError('auth/login: no accessToken in the response');
    token = data.accessToken;
    credentials = { email, password };
  }

  return {
    login,
    async getStatus() {
      return normalizeStatus(await request('GET', 'timeattendance/employee/clockin-time'));
    },
    // Same endpoint for in and out: Qandle flips whatever state you are in.
    async punch(payload) {
      return request('POST', 'timeattendance/employee/clockinout', { json: payload, retry: false });
    },
    async getHolidays() {
      const data = await request('GET', 'employee/holiday/detail');
      return normalizeHolidays(data?.current_holiday_cycle);
    },
    async getLeaves() {
      return normalizeLeaves(await request('GET', 'employee/leave'));
    },
  };
}

// The web UI shows "Clock Out" when can_clock_in is false and the running counter is above zero.
export function normalizeStatus(d = {}) {
  return {
    canClockIn: Boolean(d.can_clock_in),
    clockedIn: !d.can_clock_in && Number(d.clock_in_second) > 0,
    clockInTime: Number(d.clock_in_time) > 0 ? new Date(Number(d.clock_in_time) * 1000) : null,
    workedSeconds: Number(d.clock_in_second) > 0 ? Number(d.clock_in_second) : 0,
    needsShiftDate: Boolean(d.shift_date_popup),
    selfReport: d.reporting_method === 'start_end_time',
  };
}

// Qandle dates show up as Unix seconds, YYYY-MM-DD or DD-MM-YYYY depending on the endpoint.
export function toISTDateStr(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number' || /^\d{9,13}$/.test(String(value))) {
    const n = Number(value);
    const ms = n < 1e12 ? n * 1000 : n;
    return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
  }
  const s = String(value).trim();
  // A date-time with a zone (Z or +hh:mm) is an instant: convert it to IST before taking the date.
  if (/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
    const t = Date.parse(s);
    if (!Number.isNaN(t)) return new Date(t + IST_OFFSET_MS).toISOString().slice(0, 10);
  }
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{2})[-/](\d{2})[-/](\d{4})/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  const parsed = Date.parse(s);
  return Number.isNaN(parsed) ? null : new Date(parsed + IST_OFFSET_MS).toISOString().slice(0, 10);
}

// Mandatory holidays only. Optional (restricted) holidays you take aren't flagged per item in this
// response, so add those to skip-dates.txt.
export function normalizeHolidays(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((h) => !h.is_restricted && h.status !== false && h.is_holiday !== false)
    .map((h) => ({ date: toISTDateStr(h.date), name: h.name || 'holiday' }))
    .filter((h) => h.date);
}

// Field names follow the apply-leave payload: from_leave_type / to_leave_type are 1 full day,
// 2 first half, 3 second half. Hour-based leave has from_hours / to_hours; the apply payload sends
// no to_date for it, but the list may echo one, so from_hours alone marks it hourly.
export function normalizeLeaves(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((l) => APPROVED_LEAVE_STATUSES.has(Number(l.status)))
    .map((l) => ({
      from: toISTDateStr(l.from_date),
      to: toISTDateStr(l.to_date || l.from_date),
      fromType: Number(l.from_leave_type) || 1,
      toType: Number(l.to_leave_type) || 1,
      hourly: Boolean(l.from_hours || l.to_hours),
      type: l.name || l.leave_type_name || 'leave',
    }))
    .filter((l) => l.from && l.to);
}
