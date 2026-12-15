// NEXA Personal Assistant - module entry.
import { startScheduler } from './workflows.js';
import { handleApi } from './routes.js';

export { handleApi };

let started = false;
export function init() {
  if (started) return;
  started = true;
  startScheduler();
}