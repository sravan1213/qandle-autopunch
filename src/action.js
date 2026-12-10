// GitHub Action entry point (action.yml). Inputs arrive as INPUT_* environment variables; they are
// mapped onto the same settings the CLI reads, and paths resolve against the user's checkout.
import { envFromActionInputs, readConfig } from './config.js';
import { run } from './punch.js';

// The password should come from a secret, which GitHub already hides in logs. Masking it again
// also covers a password passed some other way.
const password = process.env.INPUT_QANDLE_PASSWORD;
if (password) console.log(`::add-mask::${password}`);

await run(() => readConfig({
  argv: [],
  env: envFromActionInputs(process.env),
  cwd: process.env.GITHUB_WORKSPACE || process.cwd(),
}));
