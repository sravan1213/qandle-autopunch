// Cloudflare Worker: runs the same punch logic as the GitHub workflow, on Cloudflare's cron.
// GitHub's `schedule:` never fired in the private repo (free plan), so this is the scheduler.
//
// It wakes every 5 minutes in the punch windows (see wrangler.toml). Every run on a day works out
// the same random punch time (seeded by date and punch), and only the run with the punch due
// within LOOKAHEAD_MIN (4) acts. That leaves at least a minute before the next wake-up, so two runs
// never punch together; Qandle's punch is a toggle, and every run reads Qandle first.
//
// Settings: [vars] in wrangler.toml; secrets QANDLE_BASE_URL / QANDLE_EMAIL / QANDLE_PASSWORD (setup-cloudflare.sh).
// Helpers live here because a Worker's main module may only export handlers.
import { readConfig } from '../src/config.js';
import { main } from '../src/punch.js';
import { toIST, pickAction } from '../src/schedule.js';

// Runs are 5 minutes apart and each covers the next 5 minutes, so every minute of a window is equally
// likely. A run that finds the time just passed waits (OVERDUE_GRACE_MS) in case the run before is
// punching right now, then reads Qandle again: never a double punch.
export const LOOKAHEAD_MIN = '5';

const SETTINGS = [
  'QANDLE_BASE_URL', 'QANDLE_EMAIL', 'QANDLE_PASSWORD', 'DRY_RUN', 'PAUSED', 'AUTO_IN', 'AUTO_OUT',
  'IN_WINDOW', 'OUT_WINDOW', 'OUT_AFTER', 'OUT_RANDOM_MIN', 'SKIP_DATES',
];

// Same seed -> same sequence: FNV-1a hash into mulberry32.
export function seededRand(seed) {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) { h ^= seed.charCodeAt(i); h = Math.imul(h, 16777619); }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function workerConfig(env) {
  const picked = {};
  for (const key of SETTINGS) if (env[key] != null) picked[key] = String(env[key]);
  return readConfig({ argv: [], env: { ...picked, SCHEDULED: 'true', LOOKAHEAD_MIN }, cwd: '/' });
}

// The secret email makes the daily times unguessable from the code alone.
export const daySeed = (now, email) => `${toIST(now).dateStr}|${pickAction(now)}|${email}`;

// Phone notifications through ntfy (https://ntfy.sh): NTFY_TOPIC secret = a long random topic name,
// or a full https:// URL for a self-hosted server. Unset = no notifications.
export function ntfyUrl(topic) {
  const t = String(topic ?? '').trim();
  if (!t) return null;
  return /^https:\/\//.test(t) ? t : `https://ntfy.sh/${encodeURIComponent(t)}`;
}

export function ntfySender(topic, fetchImpl = fetch) {
  const url = ntfyUrl(topic);
  if (!url) return null;
  return async (text, { priority = 'default', tags = 'alarm_clock' } = {}) => {
    const res = await fetchImpl(url, { method: 'POST', body: text, headers: { Title: 'Qandle', Priority: priority, Tags: tags } });
    if (!res.ok) throw new Error(`ntfy answered HTTP ${res.status}`);
  };
}

// Telegram (free, reliable push on iPhone): TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID secrets, set by
// setup-telegram.sh. Messages go only to your own chat with your own bot.
export function telegramSender(token, chatId, fetchImpl = fetch) {
  const t = String(token ?? '').trim();
  const c = String(chatId ?? '').trim();
  if (!t || !c) return null;
  return async (text, { priority } = {}) => {
    const res = await fetchImpl(`https://api.telegram.org/bot${t}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: c, text: `${priority === 'high' ? '\u26a0\ufe0f ' : ''}Qandle: ${text}` }),
    });
    if (!res.ok) throw new Error(`Telegram answered HTTP ${res.status}`); // never echo the URL: it holds the token
  };
}

// Every configured channel gets the message; it only counts as failed if all of them fail.
export function notifier(env, fetchImpl = fetch) {
  const senders = [
    ntfySender(env.NTFY_TOPIC, fetchImpl),
    telegramSender(env.TELEGRAM_BOT_TOKEN, env.TELEGRAM_CHAT_ID, fetchImpl),
  ].filter(Boolean);
  if (senders.length === 0) return null;
  return async (text, opts) => {
    const results = await Promise.allSettled(senders.map((send) => send(text, opts)));
    const failed = results.filter((r) => r.status === 'rejected');
    if (failed.length === senders.length) throw failed[0].reason;
  };
}

// A broken setting (say, a changed password) fails every 5-minute run. Alert when a punch itself
// failed, and otherwise only on a few runs: first and last clock-in run, first clock-out check, and
// each hour on the hour. That's at most 9 alerts a day instead of 76.
const ALERT_RUNS_UTC = new Set(['03:20', '03:35', '11:30']);
export function shouldAlert(now, err) {
  if (err?.punchAttempt) return true;
  const hh = String(now.getUTCHours()).padStart(2, '0');
  const mm = now.getUTCMinutes();
  return mm === 0 || ALERT_RUNS_UTC.has(`${hh}:${String(mm).padStart(2, '0')}`);
}

export async function scheduledRun(env, now, deps = {}) {
  const notify = deps.notify ?? notifier(env, deps.fetchImpl);
  try {
    const cfg = workerConfig(env);
    await main(cfg, { now, rand: seededRand(daySeed(now, cfg.email)), ...deps, notify });
  } catch (err) {
    if (notify && shouldAlert(now, err)) {
      await notify(`Qandle punch failed: ${err.message}`, { priority: 'high', tags: 'warning' })
        .catch((e) => console.log(`warning: notification failed: ${e.message}`));
    }
    throw err;
  }
}
