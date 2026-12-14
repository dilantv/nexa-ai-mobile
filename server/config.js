// NEXA AI MOBILE - configuration.
// Loads .env (manual, zero-dependency), validates, and exposes typed config.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..');

function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, 'utf8');
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = val;
  }
}
loadEnvFile(path.join(ROOT, '.env'));
loadEnvFile(path.join(ROOT, '.env.local'));

const bool = (v, d = false) => (v === undefined ? d : /^(1|true|yes|on)$/i.test(String(v)));

export const config = {
  root: ROOT,
  env: process.env.NODE_ENV || 'development',
  port: Number(process.env.NEXA_PORT || 8090),
  host: process.env.NEXA_HOST || '127.0.0.1',
  dataDir: path.resolve(ROOT, process.env.NEXA_DATA_DIR || './data'),
  publicDir: path.join(ROOT, 'public'),
  publicUrl: process.env.NEXA_PUBLIC_URL || '',
  adminUser: process.env.NEXA_ADMIN_USER || 'admin',
  adminPassword: process.env.NEXA_ADMIN_PASSWORD || '',
  sessionSecret: process.env.NEXA_SESSION_SECRET || '',
  allowUnverifiedFree: bool(process.env.NEXA_ALLOW_UNVERIFIED_FREE, false),
  sessionTtlMs: Number(process.env.NEXA_SESSION_TTL_MS || 1000 * 60 * 60 * 12),
  providers: {
    groq: { apiKey: process.env.GROQ_API_KEY || '' },
    openrouter: { apiKey: process.env.OPENROUTER_API_KEY || '' },
    opencode_zen: { apiKey: process.env.OPENCODE_API_KEY || '', enabled: bool(process.env.NEXA_ENABLE_OPENCODE_ZEN, false) },
    tokenharbor: { apiKey: process.env.TOKENHARBOR_API_KEY || '' },
    omniroute: { baseUrl: process.env.OMNIROUTE_BASE_URL || '', apiKey: process.env.OMNIROUTE_API_KEY || '' },
  },
};

fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });

// Provider secrets can be supplied via .env OR persisted at runtime (admin UI).
// They are stored in a separate 0600 file and are NEVER returned by the API.
const SECRETS_FILE = path.join(config.dataDir, 'provider-secrets.json');
export function loadProviderSecrets() {
  try {
    if (!fs.existsSync(SECRETS_FILE)) return;
    const j = JSON.parse(fs.readFileSync(SECRETS_FILE, 'utf8'));
    for (const [id, v] of Object.entries(j)) {
      if (!config.providers[id]) continue;
      if (v && v.apiKey) config.providers[id].apiKey = String(v.apiKey);
      if (v && v.baseUrl && id === 'omniroute') config.providers[id].baseUrl = String(v.baseUrl);
    }
  } catch (e) { console.error('[config] failed to load provider secrets:', e.message); }
}
export function saveProviderSecrets() {
  const out = {};
  for (const id of Object.keys(config.providers)) {
    const c = config.providers[id];
    if (c && (c.apiKey || c.baseUrl)) out[id] = { apiKey: c.apiKey || '', baseUrl: c.baseUrl || '' };
  }
  fs.writeFileSync(SECRETS_FILE, JSON.stringify(out), { mode: 0o600 });
}
loadProviderSecrets();

// Persisted runtime secret (session secret) so sessions survive restarts.
export function getOrCreateSecret(name) {
  const f = path.join(config.dataDir, `.${name}`);
  try {
    if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8').trim();
  } catch {}
  const secret = crypto.randomBytes(48).toString('base64url');
  fs.writeFileSync(f, secret, { mode: 0o600 });
  return secret;
}
