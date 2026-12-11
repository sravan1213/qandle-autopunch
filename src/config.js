// Run settings from the command line and environment. Pure: takes argv and env, so it can be tested.
//
// Environment (all strings; GitHub passes empty strings for unset variables, treated as unset):
//   QANDLE_BASE_URL, QANDLE_EMAIL, QANDLE_PASSWORD   required
//   ACTION            '' or auto | in | out | status   (--action wins)
//   DRY_RUN, NO_WAIT  true/false                       (--dry-run / --no-wait win)
//   PAUSED            true = scheduled runs skip every day
//   AUTO_IN, AUTO_OUT false = cron runs skip that punch (a Shortcut or person does it)
//   IN_WINDOW         clock-in window, IST, e.g. 08:50-09:00 (default)
//   OUT_WINDOW        clock-out window, IST, e.g. 18:00-18:10 (default)
//   SKIP_DATES_FILE   path to the skip-dates file (default: skip-dates.txt at the repo root)
//   OUT_AFTER         H:MM, e.g. 9:10 = clock out that long after your actual clock-in, instead of
//                     OUT_WINDOW. Needs clock-out crons every 20 min over the evening.
//   OUT_RANDOM_MIN    with OUT_AFTER: add 0..this many random minutes (default 10)
//   GITHUB_EVENT_NAME 'schedule' marks a cron run (set by GitHub)
//   SCHEDULED=true marks a run started by an external scheduler (counts as a cron run)
//   SKIP_DATES        skip dates as text (newline or comma separated), instead of SKIP_DATES_FILE
//   LOOKAHEAD_MIN     for frequent triggers: act only when the punch is due within this many minutes
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseWindows, parseDuration, parseMinutes } from './schedule.js';

// Guarded: bundled runtimes (the Cloudflare Worker) may have no file URL here; they use SKIP_DATES.
export const DEFAULT_SKIP_DATES_FILE = (() => {
  try { return fileURLToPath(new URL('../skip-dates.txt', import.meta.url)); } catch { return 'skip-dates.txt'; }
})();
export const ACTIONS = ['auto', 'in', 'out', 'status'];

export const truthy = (v) => /^(1|true|yes)$/i.test(String(v ?? '').trim());
export const falsy = (v) => /^(0|false|no|off)$/i.test(String(v ?? '').trim());

// GitHub Action inputs (action.yml) -> the environment names readConfig reads. The runner passes
// input `foo_bar` as INPUT_FOO_BAR; GitHub's own variables (GITHUB_EVENT_NAME …) pass through.
export const ACTION_INPUTS = {
  qandle_base_url: 'QANDLE_BASE_URL',
  qandle_email: 'QANDLE_EMAIL',
  qandle_password: 'QANDLE_PASSWORD',
  action: 'ACTION',
  dry_run: 'DRY_RUN',
  paused: 'PAUSED',
  auto_in: 'AUTO_IN',
  auto_out: 'AUTO_OUT',
  in_window: 'IN_WINDOW',
  out_window: 'OUT_WINDOW',
  skip_dates_file: 'SKIP_DATES_FILE',
  out_after: 'OUT_AFTER',
  out_random_min: 'OUT_RANDOM_MIN',
};

export function envFromActionInputs(env = process.env) {
  const out = { GITHUB_EVENT_NAME: env.GITHUB_EVENT_NAME };
  for (const [input, name] of Object.entries(ACTION_INPUTS)) {
    out[name] = env[`INPUT_${input.toUpperCase()}`] ?? '';
  }
  return out;
}

export function readConfig({ argv = process.argv.slice(2), env = process.env, cwd = process.cwd() } = {}) {
  // No arguments: skip parseArgs, which the Cloudflare Worker runtime doesn't implement.
  const { values } = argv.length === 0 ? { values: {} } : parseArgs({
    args: argv,
    options: {
      action: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      'no-wait': { type: 'boolean', default: false },
    },
  });
  let action = (values.action || env.ACTION || '').trim();
  if (action && !ACTIONS.includes(action)) {
    throw new Error(`--action must be ${ACTIONS.slice(0, -1).join(', ')} or ${ACTIONS.at(-1)}, not "${action}"`);
  }
  if (action === 'auto') action = '';
  for (const key of ['QANDLE_BASE_URL', 'QANDLE_EMAIL', 'QANDLE_PASSWORD']) {
    if (!env[key]) throw new Error(`${key} is not set`);
  }
  const skipFile = env.SKIP_DATES_FILE?.trim();
  return {
    action,
    dryRun: values['dry-run'] || truthy(env.DRY_RUN),
    noWait: values['no-wait'] || truthy(env.NO_WAIT),
    paused: truthy(env.PAUSED),
    // Only cron runs obey AUTO_IN / AUTO_OUT; a Shortcut's `auto` run is you asking for the punch.
    fromCron: env.GITHUB_EVENT_NAME === 'schedule' || truthy(env.SCHEDULED),
    autoOff: { in: falsy(env.AUTO_IN), out: falsy(env.AUTO_OUT) },
    windows: parseWindows({ in: env.IN_WINDOW, out: env.OUT_WINDOW }),
    skipDatesFile: skipFile ? resolve(cwd, skipFile) : DEFAULT_SKIP_DATES_FILE,
    outAfterMs: parseDuration(env.OUT_AFTER, 'OUT_AFTER'),
    outRandomMin: parseMinutes(env.OUT_RANDOM_MIN, 'OUT_RANDOM_MIN', 10),
    skipDatesText: env.SKIP_DATES?.trim() ? env.SKIP_DATES.replace(/,/g, '\n') : null,
    lookaheadMs: (() => { const m = parseMinutes(env.LOOKAHEAD_MIN, 'LOOKAHEAD_MIN', null); return m == null ? null : m * 60000; })(),
    baseUrl: env.QANDLE_BASE_URL,
    email: env.QANDLE_EMAIL,
    password: env.QANDLE_PASSWORD,
  };
}
