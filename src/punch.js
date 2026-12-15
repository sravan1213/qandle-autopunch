#!/usr/bin/env node
// Modes:
//   scheduled (no --action, or --action auto): pick in/out from the time of day, apply skip rules,
//                            wait for a random moment in the punch window, then punch if Qandle
//                            shows it's needed. `auto` is what an Apple Shortcut sends.
//   manual (--action in|out): punch now, ignoring the window and skip rules.
//   --action status:         read-only; show today's state and what a scheduled run would do.
// AUTO_IN / AUTO_OUT=false turn off the cron's punch for that half, so a Shortcut can own it.
// Settings: see src/config.js. Importing this file runs nothing; `node src/punch.js` does.
import { readFile, appendFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { createClient } from './qandle.js';
import { readConfig } from './config.js';
import {
  toIST, pickAction, runTiming, parseSkipDates, skipReason, punchDecision, afterHoursPlan, formatDuration,
  overdueWaitMs,
} from './schedule.js';

const log = (msg) => console.log(`[${new Date().toISOString()}] ${msg}`);

async function report(line) {
  log(line);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${line}\n`);
}

// A failed holiday or leave lookup should not stop the punch: fall back to the manual list.
async function calendar(client) {
  const [holidays, leaves] = await Promise.all([
    client.getHolidays().catch((err) => (log(`warning: holiday lookup failed, using skip-dates.txt only: ${err.message}`), [])),
    client.getLeaves().catch((err) => (log(`warning: leave lookup failed, using skip-dates.txt only: ${err.message}`), [])),
  ]);
  return { holidays, leaves };
}

function istClock(date) {
  const { hour, minute } = toIST(date);
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')} IST`;
}

function describe(status) {
  if (status.clockedIn) return `clocked in since ${status.clockInTime ? istClock(status.clockInTime) : 'unknown'}`;
  return status.canClockIn ? 'not clocked in' : 'not clocked in, and Qandle is not offering Clock In';
}

function istDDMMYYYY(now) {
  const [y, m, d] = toIST(now).dateStr.split('-');
  return `${d}-${m}-${y}`;
}

// notify(text): optional phone notification (the Worker's ntfy). Never lets a notification failure
// stop a punch.
const quietly = (notify) => async (text) => { try { await notify?.(text); } catch (err) { log(`warning: notification failed: ${err.message}`); } };

async function punchIfNeeded(client, action, { dryRun }, wait = sleep, notify) {
  const tell = quietly(notify);
  const status = await client.getStatus();
  if (status.selfReport) throw new Error('Your Qandle uses start/end-time self reporting, not clock in/out. Not supported.');
  log(`Qandle status: ${describe(status)}`);

  const decision = punchDecision(action, status);
  if (decision.error) throw new Error(decision.error);
  if (!decision.punch) return report(`Clock-${action}: nothing to do, ${decision.note}.`);
  if (dryRun) {
    await tell(`Test mode: would clock ${action} now (${istClock(new Date())}).`);
    return report(`Clock-${action}: dry run, would punch now.`);
  }

  const payload = action === 'in' && status.needsShiftDate ? { shift_date: istDDMMYYYY(new Date()) } : undefined;
  try {
    await client.punch(payload);
  } catch (err) {
    err.punchAttempt = true; // the punch itself failed: always worth an alert
    throw err;
  }

  // Confirm from Qandle's side instead of trusting the punch response. Qandle can take a few
  // seconds to show the new state, so look a few times before calling it a failure.
  let after;
  for (let look = 1; look <= VERIFY_LOOKS; look++) {
    await wait(VERIFY_DELAY_MS);
    after = await client.getStatus();
    if (after.clockedIn === (action === 'in')) {
      await tell(`Clocked ${action} at ${istClock(new Date())}.`);
      return report(`Clock-${action}: done at ${istClock(new Date())} (${describe(after)}).`);
    }
  }
  throw Object.assign(new Error(`Punched clock-${action}, but after ${(VERIFY_LOOKS * VERIFY_DELAY_MS) / 1000}s Qandle still says: ${describe(after)}. Check Qandle.`), { punchAttempt: true });
}

const VERIFY_LOOKS = 5;
const VERIFY_DELAY_MS = 3000;

// SKIP_DATES (text) wins over the file; a missing file means no extra skip dates; a bad line is an error.
async function loadSkipDates(cfg) {
  if (cfg.skipDatesText != null) return parseSkipDates(cfg.skipDatesText);
  const text = await readFile(cfg.skipDatesFile, 'utf8').catch(() => '');
  return parseSkipDates(text);
}

const windowText = (cfg, action) => `${cfg.windows[action].join('-')} IST`;
const afterText = (cfg) => `${formatDuration(cfg.outAfterMs)} after clock-in, +0-${cfg.outRandomMin} min`;
const clockInOf = (status, now) => status.clockInTime ?? new Date(now.getTime() - status.workedSeconds * 1000);

// Frequent runs only: if the punch time passed moments ago, the previous run may be punching right now,
// so wait a little before reading Qandle (punchIfNeeded reads it). Returns true if it waited.
async function graceIfOverdue(cfg, due, now, wait) {
  if (cfg.lookaheadMs == null) return false;
  const ms = overdueWaitMs(due.getTime(), now.getTime());
  if (!ms) return false;
  log(`Due at ${istClock(due)}, just passed; the previous run may be punching. Checking again in ${Math.round(ms / 1000)} s.`);
  await wait(ms);
  return true;
}

// Clock-out OUT_AFTER after the real clock-in (plus random minutes). Runs every 20 minutes; only the
// run that's within 25 minutes of the moment waits and punches, the rest report and stop.
async function clockOutAfterHours(client, cfg, now, { wait = sleep, rand = Math.random, notify } = {}) {
  const status = await client.getStatus();
  if (status.selfReport) throw new Error('Your Qandle uses start/end-time self reporting, not clock in/out. Not supported.');
  if (!status.clockedIn) return report('Clock-out: nothing to do, not clocked in.');
  const clockIn = clockInOf(status, now);
  const plan = afterHoursPlan({
    now, clockInTime: clockIn, afterMs: cfg.outAfterMs, randomMs: Math.floor(rand() * cfg.outRandomMin * 60000),
    ...(cfg.lookaheadMs != null && { lookaheadMs: cfg.lookaheadMs }),
  });
  if (!plan.act) {
    return report(`Clock-out (${afterText(cfg)}): not yet. Clocked in ${istClock(clockIn)}, due about ${istClock(plan.due)}.`);
  }
  if (plan.waitMs > 0 && !cfg.noWait) {
    log(`Clocked in ${istClock(clockIn)}; waiting ${Math.round(plan.waitMs / 60000)} min, until ${istClock(plan.due)}.`);
    await wait(plan.waitMs);
  }
  await graceIfOverdue(cfg, plan.due, now, wait);
  return punchIfNeeded(client, 'out', cfg, wait, notify); // reads Qandle again: you may have clocked out meanwhile
}

// One run. cfg comes from readConfig(); deps lets tests swap the client, the clock, sleeping and randomness.
export async function main(cfg, deps = {}) {
  const { client = createClient({ baseUrl: cfg.baseUrl }), now = new Date(), wait = sleep, rand = Math.random, notify } = deps;
  const today = toIST(now).dateStr;

  if (cfg.action === 'status') {
    // A typo in skip-dates.txt shouldn't hide today's state; report it instead.
    let skipDates = new Set();
    try {
      skipDates = await loadSkipDates(cfg);
    } catch (err) {
      await report(`warning: ${err.message}; scheduled runs will fail until it's fixed.`);
    }
    await client.login(cfg.email, cfg.password);
    const [status, cal] = await Promise.all([client.getStatus(), calendar(client)]);
    await report(`Status ${today} IST: ${describe(status)}.`);
    const next = cal.holidays.filter((h) => h.date >= today).sort((a, b) => a.date.localeCompare(b.date))[0];
    await report(`Qandle calendar: ${cal.holidays.length} holidays${next ? ` (next: ${next.name} on ${next.date})` : ''}.`);
    const upcoming = cal.leaves.filter((l) => l.to >= today);
    await report(`Approved leave from today on: ${upcoming.length ? upcoming.map((l) => `${l.type} ${l.from}..${l.to}`).join(', ') : 'none'}.`);
    for (const action of ['in', 'out']) {
      const reason = skipReason({ now, action, paused: cfg.paused, skipDates, ...cal });
      const off = cfg.autoOff[action] ? ` Cron clock-${action} is off (AUTO_${action.toUpperCase()}=false), so it needs your Shortcut.` : '';
      const when = action === 'out' && cfg.outAfterMs ? afterText(cfg) : `window ${windowText(cfg, action)}`;
      await report(`Scheduled clock-${action} today (${when}): ${reason ? `skip (${reason})` : 'punch'}.${off}`);
    }
    if (cfg.outAfterMs && status.clockedIn) {
      const clockIn = clockInOf(status, now);
      const earliest = new Date(clockIn.getTime() + cfg.outAfterMs);
      const latest = new Date(earliest.getTime() + cfg.outRandomMin * 60000);
      await report(`Clocked in ${istClock(clockIn)}, so clock-out is due between ${istClock(earliest)} and ${istClock(latest)}.`);
    }
    return;
  }

  if (cfg.action) {
    await client.login(cfg.email, cfg.password);
    log(`Manual clock-${cfg.action}; window and skip rules not applied.`);
    await punchIfNeeded(client, cfg.action, cfg, wait, notify);
    return;
  }

  // Scheduled run. Check the cheap skip rules before touching the network.
  const action = pickAction(now);
  if (cfg.fromCron && cfg.autoOff[action]) {
    return report(`Clock-${action} skipped ${today}: cron clock-${action} is off (AUTO_${action.toUpperCase()}=false).`);
  }
  const skipDates = await loadSkipDates(cfg);
  const localReason = skipReason({ now, action, paused: cfg.paused, skipDates });
  if (localReason) return report(`Clock-${action} skipped ${today}: ${localReason}.`);

  const afterHours = action === 'out' && Boolean(cfg.outAfterMs);
  // The window check catches crons firing at the wrong time; clock-out after hours has no window.
  const timing = afterHours ? null : runTiming(now, action, rand, cfg.windows);
  if (timing?.error) throw new Error(timing.error);
  // Frequent triggers (the Cloudflare Worker, every 5 min): only the run close to the target acts.
  if (timing && cfg.lookaheadMs != null && timing.target.getTime() - now.getTime() > cfg.lookaheadMs) {
    return report(`Clock-${action}: not yet, due about ${istClock(timing.target)}.`);
  }

  await client.login(cfg.email, cfg.password);
  const reason = skipReason({ now, action, skipDates, ...(await calendar(client)) });
  if (reason) return report(`Clock-${action} skipped ${today}: ${reason}.`);
  if (afterHours) return clockOutAfterHours(client, cfg, now, { wait, rand, notify });

  const { target } = timing;
  if (await graceIfOverdue(cfg, target, new Date(Date.now()), wait)) return punchIfNeeded(client, action, cfg, wait, notify);
  const waitMs = target.getTime() - Date.now();
  if (cfg.noWait || waitMs <= 0) {
    log(waitMs <= 0 ? 'Punch window has started; not waiting.' : 'Not waiting (--no-wait).');
  } else {
    log(`Waiting ${Math.round(waitMs / 60000)} min, until ${target.toISOString()}.`);
    await wait(waitMs);
  }
  await punchIfNeeded(client, action, cfg, wait, notify);
}

// Run only when started as a script, not when imported (tests, the GitHub Action entry point).
function isScript() {
  try {
    return process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

// Read the settings and do one run; on failure, report it and set a failing exit code.
// Used by the CLI below and by the GitHub Action (src/action.js).
export async function run(getConfig) {
  try {
    await main(getConfig());
  } catch (err) {
    await report(`Failed: ${err.message}`).catch(() => {});
    // An error annotation on the GitHub run page; '%', CR and LF must be escaped there.
    if (process.env.GITHUB_ACTIONS === 'true') {
      console.log(`::error title=Qandle punch failed::${err.message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')}`);
    }
    process.exitCode = 1;
  }
}

export const cli = () => run(() => readConfig());

if (isScript()) await cli();
