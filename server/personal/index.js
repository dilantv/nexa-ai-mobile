// NEXA Personal Assistant - module entry.
import { startScheduler } from './workflows.js';
import { handleApi, handleWebhook } from './routes.js';

export { handleApi, handleWebhook };

let started = false;
export function init() {
  if (started) return;
  started = true;
  startScheduler();
}