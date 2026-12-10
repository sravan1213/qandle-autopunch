import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ACTION_INPUTS, envFromActionInputs } from '../src/config.js';
import { toIST } from '../src/schedule.js';

const ROOT = new URL('..', import.meta.url);
const ACTION_JS = new URL('../src/action.js', import.meta.url).pathname;

// Top-level keys under `inputs:` in action.yml (two-space indent), without a YAML library.
async function actionYml() {
  const text = await readFile(new URL('action.yml', ROOT), 'utf8');
  const block = text.split(/^inputs:\n/m)[1].split(/^\S/m)[0];
  const inputs = [...block.matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]);
  const main = text.match(/^\s+main:\s*(\S+)/m)?.[1];
  const using = text.match(/^\s+using:\s*(\S+)/m)?.[1];
  return { inputs, main, using };
}

test('action.yml declares exactly the inputs the code reads, and points at src/action.js', async () => {
  const yml = await actionYml();
  assert.deepEqual(yml.inputs.sort(), Object.keys(ACTION_INPUTS).sort());
  assert.equal(yml.main, 'src/action.js');
  assert.equal(yml.using, 'node24');
  assert.ok(existsSync(new URL(yml.main, ROOT)));
});

test('envFromActionInputs maps INPUT_* names; missing inputs become empty strings', () => {
  const env = envFromActionInputs({ INPUT_QANDLE_EMAIL: 'me@x.com', INPUT_IN_WINDOW: '09:00-09:10', GITHUB_EVENT_NAME: 'schedule', OTHER: 'x' });
  assert.equal(env.QANDLE_EMAIL, 'me@x.com');
  assert.equal(env.IN_WINDOW, '09:00-09:10');
  assert.equal(env.QANDLE_PASSWORD, '');
  assert.equal(env.GITHUB_EVENT_NAME, 'schedule');
  assert.equal(env.OTHER, undefined);
});

// Run src/action.js as the runner does: inputs as INPUT_*, a step summary file, a workspace.
// The Qandle address is unreachable, so any attempt to log in fails the run.
async function runAction(inputs, extraEnv = {}) {
  const workspace = await mkdtemp(join(tmpdir(), 'qandle-ws-'));
  const summary = join(workspace, 'summary.md');
  const env = {
    PATH: process.env.PATH,
    GITHUB_ACTIONS: 'true',
    GITHUB_WORKSPACE: workspace,
    GITHUB_STEP_SUMMARY: summary,
    GITHUB_EVENT_NAME: 'schedule',
    INPUT_QANDLE_BASE_URL: 'https://qandle.invalid',
    INPUT_QANDLE_EMAIL: 'me@x.com',
    INPUT_QANDLE_PASSWORD: 's3cret-pw',
    ...Object.fromEntries(Object.entries(inputs).map(([k, v]) => [`INPUT_${k.toUpperCase()}`, v])),
    ...extraEnv,
  };
  if (env.INPUT_SKIP_DATES_TEXT !== undefined) {
    await writeFile(join(workspace, 'my-skip.txt'), env.INPUT_SKIP_DATES_TEXT);
    delete env.INPUT_SKIP_DATES_TEXT;
  }
  let code = 0;
  let stdout = '';
  try {
    ({ stdout } = await promisify(execFile)(process.execPath, [ACTION_JS], { env, cwd: tmpdir() }));
  } catch (err) {
    code = err.code;
    stdout = err.stdout;
  }
  const summaryText = existsSync(summary) ? await readFile(summary, 'utf8') : '';
  return { code, stdout, summary: summaryText };
}

test('action: masks the password and writes the run summary', async () => {
  const r = await runAction({ auto_in: 'false', auto_out: 'false' });
  assert.equal(r.code, 0, r.stdout);
  assert.match(r.stdout, /^::add-mask::s3cret-pw$/m);
  assert.match(r.summary, /skipped \d{4}-\d{2}-\d{2}: (cron clock-(in|out) is off|weekend)/);
  assert.doesNotMatch(r.summary, /s3cret-pw/);
});

test('action: a missing input fails the step with an error annotation', async () => {
  const r = await runAction({}, { INPUT_QANDLE_PASSWORD: '' });
  assert.equal(r.code, 1);
  assert.match(r.stdout, /^::error title=Qandle punch failed::QANDLE_PASSWORD is not set$/m);
  assert.match(r.summary, /Failed: QANDLE_PASSWORD is not set/);
});

test('action: skip_dates_file is read from the workspace (the user checkout)', async () => {
  const { dateStr: today, weekday } = toIST(new Date());
  const r = await runAction({ skip_dates_file: 'my-skip.txt', skip_dates_text: `${today}\n` });
  assert.equal(r.code, 0, r.stdout);
  const expected = weekday === 0 || weekday === 6 ? /weekend/ : /listed in skip-dates\.txt/;
  assert.match(r.summary, expected);
});

test('action: a bad window input fails with a clear message', async () => {
  const r = await runAction({ in_window: '9-10' });
  assert.equal(r.code, 1);
  assert.match(r.stdout, /::error title=Qandle punch failed::IN_WINDOW must look like 08:50-09:00/);
});
