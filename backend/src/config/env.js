const crypto = require('crypto');
const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const nodeEnv = process.env.NODE_ENV || 'development';
const isProd = nodeEnv === 'production';

const jwtSecret =
  process.env.JWT_SECRET || (isProd ? '' : 'dev-only-krikbuzz-secret-change-in-production-min-32');

const WEAK_JWT_PATTERNS = /change-this|replace-with|local-dev|dev-only|secret123/i;
if (isProd) {
  if (!jwtSecret || jwtSecret.length < 32 || WEAK_JWT_PATTERNS.test(jwtSecret)) {
    throw new Error(
      'Production security error: JWT_SECRET must be a strong random value of at least 32 characters.'
    );
  }
}

const databaseUrl = (process.env.DATABASE_URL || '').trim();
const isSupabaseUrl = /supabase\.(co|com)/i.test(databaseUrl);
const databaseSsl =
  process.env.DATABASE_SSL === 'true' ||
  (process.env.DATABASE_SSL !== 'false' && isSupabaseUrl);

const usePglite =
  process.env.USE_PGLITE === 'true' ||
  (!databaseUrl && !isProd);

if (isProd && usePglite) {
  console.warn(
    '[WARN] USE_PGLITE=true in production is NOT recommended. Set USE_PGLITE=false and configure Supabase DATABASE_URL.'
  );
}

const rawCors = process.env.CORS_ORIGIN || (isProd ? '' : 'http://localhost:5173');
const corsOrigins = rawCors
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);

if (isProd) {
  if (corsOrigins.length === 0) {
    console.warn('[WARN] CORS_ORIGIN is empty in production. Set it to your exact Vercel URL.');
  } else if (corsOrigins.includes('*') || corsOrigins.some((o) => /localhost|127\.0\.0\.1/i.test(o))) {
    console.warn('[WARN] CORS_ORIGIN contains wildcard or localhost in production:', corsOrigins);
  }
}

const adminPassword = (process.env.ADMIN_PASSWORD || '').trim();
const WEAK_ADMIN_PASSWORD_PATTERNS = /replace-with|changeme|change-me|change-this|^(password|admin123|qwerty|letmein)/i;
const DISALLOWED_ADMIN_PASSWORD_HASHES = new Set([
  '66a7fa20a69806bfe884d601758ac62a9fa51e93ea3b839873aee0713e1a279e',
  'b13014929772f387b966be631b2aeb97f13692e0f5b37dba38a9b0fac6e1510c',
]);
if (isProd) {
  const adminPwHash = adminPassword
    ? crypto.createHash('sha256').update(adminPassword).digest('hex')
    : '';
  if (
    !adminPassword ||
    adminPassword.length < 12 ||
    WEAK_ADMIN_PASSWORD_PATTERNS.test(adminPassword) ||
    DISALLOWED_ADMIN_PASSWORD_HASHES.has(adminPwHash)
  ) {
    throw new Error(
      'Production security error: ADMIN_PASSWORD must be configured with at least 12 characters and must not use a default or placeholder value.'
    );
  }
}

module.exports = {
  nodeEnv,
  isProd,
  isTest: nodeEnv === 'test',
  port: Number(process.env.PORT || 5000),
  databaseUrl,
  databaseSsl,
  isSupabaseUrl,
  usePglite,
  pgliteDataDir: process.env.PGLITE_DATA_DIR || path.resolve(__dirname, '../../data/pglite'),
  jwtSecret,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  corsOrigins,
  demoMatchOvers: Number(process.env.DEMO_MATCH_OVERS || 5),
  simulatorIntervalMs: Number(process.env.SIMULATOR_INTERVAL_MS || 3000),
  adminSeed: {
    name: process.env.ADMIN_NAME || 'Krikbuzz Admin',
    email: (process.env.ADMIN_EMAIL || 'admin@krikbuzz.live').toLowerCase().trim(),
    password: adminPassword,
  },
  geminiApiKey: (process.env.GEMINI_API_KEY || '').trim(),
  geminiModel: (process.env.GEMINI_MODEL || 'gemini-flash-lite-latest').trim(),
  aiCommentaryMode: (process.env.AI_COMMENTARY_MODE || 'smart').trim().toLowerCase(),
  aiCommentaryEveryNBalls: Math.max(1, Number(process.env.AI_COMMENTARY_EVERY_N_BALLS || 6)),
  aiCommentaryMinIntervalMs: Math.max(0, Number(process.env.AI_COMMENTARY_MIN_INTERVAL_MS || 15000)),
  aiBackoffBaseMs: Math.max(10, Number(process.env.AI_BACKOFF_BASE_MS || 1000)),
  aiCooldownOn429Ms: Math.max(0, Number(process.env.AI_COOLDOWN_ON_429_MS || 30000)),
  chatBotEnabled: process.env.CHAT_BOT_ENABLED !== 'false',
  chatBotName: (process.env.CHAT_BOT_NAME || 'Aarav · Krikbuzz').trim(),
};
