#!/usr/bin/env node
// NEXA AI MOBILE - rotate the administrator password.
//
//   node scripts/rotate-admin-password.js              # generate a strong one
//   node scripts/rotate-admin-password.js 'my-new-pw'  # set a specific one
//
// Writes the new password once to data/ADMIN-CREDENTIALS.txt (mode 0600, and
// data/ is git-ignored) and never prints it into a tracked file.
//
// The server must be stopped first: it keeps the database in memory and would
// write its own copy back over this change.
import './../server/config.js';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../server/config.js';
import { store, flush } from '../server/store.js';
import { hashPassword } from '../server/security.js';
import { validatePassword } from '../server/users.js';

const port = config.port;
const host = config.host === '0.0.0.0' ? '127.0.0.1' : config.host;

function serverLooksRunning() {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const done = (value) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(400);
    socket.on('connect', () => done(true));
    socket.on('timeout', () => done(false));
    socket.on('error', () => done(false));
  });
}

const running = await serverLooksRunning();
if (running) {
  console.error(`Refusing to rotate while something is listening on ${host}:${port}.`);
  console.error('Stop the server first, for example:');
  console.error("  pkill -f 'node server/index.js'");
  console.error('then run this script again and start the server.');
  process.exit(2);
}

const username = process.argv[3] || config.adminUser;
const provided = process.argv[2];
const password = provided || crypto.randomBytes(15).toString('base64url');

const user = store.findUserByUsername(username);
if (!user) {
  console.error(`No such user: ${username}`);
  process.exit(1);
}
validatePassword(password, user.username);

store.updateUser(user.id, { passwordHash: hashPassword(password) });
const dropped = store.dropUserSessions(user.id);
store.audit({
  id: 'aud_' + crypto.randomBytes(9).toString('base64url'),
  ts: new Date().toISOString(),
  userId: user.id,
  action: 'user.password.rotate',
  detail: { via: 'cli', sessionsDropped: dropped },
  ip: 'cli',
});
flush();

const credFile = path.join(config.dataDir, 'ADMIN-CREDENTIALS.txt');
fs.writeFileSync(
  credFile,
  [
    'NEXA AI MOBILE - administrator credentials',
    `user:     ${user.username}`,
    `password: ${password}`,
    `rotated:  ${new Date().toISOString()}`,
    '',
    'This file is inside data/, which is git-ignored. Do not copy it into a',
    'tracked file (README, DELIVERY, an issue, a chat message).',
    '',
  ].join('\n'),
  { mode: 0o600 }
);

console.log('Administrator password rotated.');
console.log(`  user:      ${user.username}`);
console.log(`  password:  ${password}`);
console.log(`  sessions:  ${dropped} dropped (every device must sign in again)`);
console.log(`  written to: ${credFile} (mode 0600, git-ignored)`);
console.log('\nChange it again from the app if you prefer your own password.');
