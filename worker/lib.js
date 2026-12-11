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

export const LOOKAHEAD_MIN = '4';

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

export async function scheduledRun(env, now, deps = {}) {
  const cfg = workerConfig(env);
  await main(cfg, { now, rand: seededRand(daySeed(now, cfg.email)), ...deps });
}
