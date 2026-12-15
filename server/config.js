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

  // ---- multi-user / invitations ------------------------------------------
  // 'invite' (default) = only invited friends can register.
  // 'public'           = open registration (admin must opt in).
  // 'closed'           = no registration at all.
  registrationMode: normaliseMode(process.env.NEXA_REGISTRATION_MODE),
  // New registrations must be approved by an admin before they can sign in.
  inviteRequiresApproval: bool(process.env.NEXA_INVITE_REQUIRE_APPROVAL, true),
  inviteTtlHours: Number(process.env.NEXA_INVITE_TTL_HOURS || 168),
  inviteMaxUses: Number(process.env.NEXA_INVITE_MAX_USES || 1),
  resetTtlMinutes: Number(process.env.NEXA_RESET_TTL_MINUTES || 60),

  // ---- cost protection (FREE BY DEFAULT) ---------------------------------
  // Paid usage stays disabled unless the administrator sets NEXA_ALLOW_PAID=1
  // AND a positive ceiling. Even then, the policy is persisted and audited.
  allowPaid: bool(process.env.NEXA_ALLOW_PAID, false),
  monthlyCeilingUsd: Number(process.env.NEXA_MONTHLY_CEILING_USD || 0),
  perUserCeilingUsd: Number(process.env.NEXA_PER_USER_CEILING_USD || 0),

  // ---- per-user quota defaults (application limits, not provider quotas) --
  quotaDefaults: {
    text: num(process.env.NEXA_QUOTA_TEXT_PER_DAY, 50),
    image: num(process.env.NEXA_QUOTA_IMAGE_PER_DAY, 3),
    video_real: num(process.env.NEXA_QUOTA_VIDEO_REAL_PER_DAY, 1),
    video_image: num(process.env.NEXA_QUOTA_VIDEO_IMAGE_PER_DAY, 2),
    storageMb: num(process.env.NEXA_QUOTA_STORAGE_MB, 500),
  },

  providers: {
    groq: { apiKey: process.env.GROQ_API_KEY || '' },
    openrouter: { apiKey: process.env.OPENROUTER_API_KEY || '' },
    opencode_zen: { apiKey: process.env.OPENCODE_API_KEY || '', enabled: bool(process.env.NEXA_ENABLE_OPENCODE_ZEN, false) },
    tokenharbor: { apiKey: process.env.TOKENHARBOR_API_KEY || '' },
    omniroute: { baseUrl: process.env.OMNIROUTE_BASE_URL || '', apiKey: process.env.OMNIROUTE_API_KEY || '' },
    google_gemini: { apiKey: process.env.GEMINI_API_KEY || '', enabled: bool(process.env.NEXA_ENABLE_GEMINI, false) },
  },

  // NEXA Personal Assistant (stage 4). Paid telephony is OFF by default and
  // must be explicitly authorized; credentials are server-side only.
  personal: {
    enabled: bool(process.env.NEXA_PERSONAL_ENABLED, false),
    testMode: bool(process.env.NEXA_PERSONAL_TEST_MODE, false),
  },

  // Optional search provider for the Research agent (disabled unless configured).
  search: {
    baseUrl: process.env.NEXA_SEARCH_URL || '',
    apiKey: process.env.NEXA_SEARCH_KEY || '',
    queryParam: process.env.NEXA_SEARCH_QUERY_PARAM || '',
    headerName: process.env.NEXA_SEARCH_HEADER || '',
    headerPrefix: process.env.NEXA_SEARCH_PREFIX || '',
  },
  // Task engine + voice defaults.
  task: { maxAttempts: Number(process.env.NEXA_TASK_MAX_ATTEMPTS || 3) },
  voice: { language: process.env.NEXA_VOICE_LANG || 'en-US', personality: process.env.NEXA_VOICE_PERSONALITY || 'male-warm-professional' },
  // Local CRM (contacts/leads) + 3CX contact-lookup token.
  crm: { token: process.env.NEXA_CRM_TOKEN || '' },

  // 3CX (PBX) - the only telephony integration. Control-plane only.
  threecx: {
    baseUrl: process.env.THREECX_BASE_URL || '',
    apiToken: process.env.THREECX_API_TOKEN || '',
    clientId: process.env.THREECX_CLIENT_ID || '',
    clientSecret: process.env.THREECX_CLIENT_SECRET || '',
    department: process.env.THREECX_DEPARTMENT || '',
    timeoutSeconds: Number(process.env.THREECX_TIMEOUT_SECONDS || 30),
    allowInsecureLocalhost: bool(process.env.THREECX_ALLOW_INSECURE_LOCALHOST, false),
  },

  // ARTEX (external self-hosted pentest platform). CLIENT ONLY.
  artex: {
    baseUrl: process.env.ARTEX_BASE_URL || '',
    apiToken: process.env.ARTEX_API_TOKEN || '',
    timeoutSeconds: Number(process.env.ARTEX_TIMEOUT_SECONDS || 30),
    allowInsecureLocalhost: bool(process.env.ARTEX_ALLOW_INSECURE_LOCALHOST, false),
  },
};

function num(v, d) {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : d;
}
function normaliseMode(v) {
  const m = String(v || 'invite').toLowerCase();
  return ['invite', 'public', 'closed'].includes(m) ? m : 'invite';
}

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

// --- 3CX settings (base URL + credentials). Server-side, 0600, never returned. ---
const THREECX_SECRETS_FILE = path.join(config.dataDir, 'threecx-secrets.json');
export function loadThreeCxSecrets() {
  try {
    if (!fs.existsSync(THREECX_SECRETS_FILE)) return;
    const j = JSON.parse(fs.readFileSync(THREECX_SECRETS_FILE, 'utf8'));
    for (const k of ['baseUrl', 'apiToken', 'clientId', 'clientSecret', 'department']) {
      if (j[k]) config.threecx[k] = String(j[k]);
    }
    if (Number.isFinite(Number(j.timeoutSeconds))) config.threecx.timeoutSeconds = Number(j.timeoutSeconds);
    if (typeof j.allowInsecureLocalhost === 'boolean') config.threecx.allowInsecureLocalhost = j.allowInsecureLocalhost;
  } catch (e) { console.error('[config] failed to load 3CX secrets:', e.message); }
}
export function saveThreeCxSecrets() {
  const { baseUrl, apiToken, clientId, clientSecret, department, timeoutSeconds, allowInsecureLocalhost } = config.threecx;
  fs.writeFileSync(THREECX_SECRETS_FILE, JSON.stringify({ baseUrl, apiToken, clientId, clientSecret, department, timeoutSeconds, allowInsecureLocalhost }), { mode: 0o600 });
}
loadThreeCxSecrets();

// --- ARTEX settings (base URL + bearer token). Server-side, 0600, never returned. ---
const ARTEX_SECRETS_FILE = path.join(config.dataDir, 'artex-secrets.json');
export function loadArtexSecrets() {
  try {
    if (!fs.existsSync(ARTEX_SECRETS_FILE)) return;
    const j = JSON.parse(fs.readFileSync(ARTEX_SECRETS_FILE, 'utf8'));
    if (j.baseUrl) config.artex.baseUrl = String(j.baseUrl);
    if (j.apiToken) config.artex.apiToken = String(j.apiToken);
    if (Number.isFinite(Number(j.timeoutSeconds))) config.artex.timeoutSeconds = Number(j.timeoutSeconds);
    if (typeof j.allowInsecureLocalhost === 'boolean') config.artex.allowInsecureLocalhost = j.allowInsecureLocalhost;
  } catch (e) { console.error('[config] failed to load ARTEX secrets:', e.message); }
}
export function saveArtexSecrets() {
  const { baseUrl, apiToken, timeoutSeconds, allowInsecureLocalhost } = config.artex;
  fs.writeFileSync(ARTEX_SECRETS_FILE, JSON.stringify({ baseUrl, apiToken, timeoutSeconds, allowInsecureLocalhost }), { mode: 0o600 });
}
loadArtexSecrets();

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
