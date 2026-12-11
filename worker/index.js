// Cloudflare Worker entry point. The logic is in lib.js (a Worker's main module may only export handlers).
import { scheduledRun } from './lib.js';

export default {
  async scheduled(controller, env) {
    // A thrown error marks the invocation failed in Cloudflare's logs.
    await scheduledRun(env, new Date(controller.scheduledTime));
  },
};
