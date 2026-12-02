const path = require('node:path');
const { DEFAULT_CLASS_ROSTER } = require('./roster');
const { normalizeAdminSlug, validateAdminSlug } = require('./validation');

const ROOT_DIR = path.resolve(__dirname, '..');

/**
 * Resolve optional ADMIN_PATH / ADMIN_SLUG from environment variables.
 * @returns {string} Validated slug or empty string when auto-managed in DB.
 */
function resolveConfiguredAdminPath() {
  const raw = process.env.ADMIN_PATH || process.env.ADMIN_SLUG || '';
  const cleaned = normalizeAdminSlug(raw);
  if (!cleaned) return '';

  const check = validateAdminSlug(cleaned);
  if (!check.ok) {
    throw new Error(`Некорректный ADMIN_PATH: ${check.error}`);
  }
  return check.value;
}

/**
 * Load application runtime configuration from environment variables.
 * @returns {object} Immutable configuration object.
 */
function loadConfig() {
  const port = Number.parseInt(process.env.PORT || '3000', 10);
  const isServerless = Boolean(process.env.VERCEL);
  const trustProxy =
    process.env.TRUST_PROXY === '1' ||
    isServerless ||
    Boolean(process.env.RENDER || process.env.RAILWAY_ENVIRONMENT);

  return Object.freeze({
    port: Number.isFinite(port) && port > 0 ? port : 3000,
    host: process.env.HOST || '0.0.0.0',
    isServerless,
    trustProxy,
    sqlitePath: process.env.SQLITE_PATH
      ? path.resolve(process.env.SQLITE_PATH)
      : path.join(ROOT_DIR, 'data', 'santa.db'),
    databaseUrl: (process.env.DATABASE_URL || '').trim(),
    adminPasscode: (process.env.ADMIN_PASSCODE || '').trim(),
    adminPath: resolveConfiguredAdminPath(),
    organizerName: (process.env.ORGANIZER_NAME || '').trim(),
    organizerAccessCode: (process.env.ORGANIZER_ACCESS_CODE || '').trim(),
    telegramBotToken: (process.env.TELEGRAM_BOT_TOKEN || '').trim(),
    telegramBotUsername: (process.env.TELEGRAM_BOT_USERNAME || '').trim().replace(/^@/, ''),
    telegramWebhookSecret: (process.env.TELEGRAM_WEBHOOK_SECRET || '').trim(),
    telegramAdminChatId: (
      process.env.ADMIN_TELEGRAM_ID ||
      process.env.TELEGRAM_ADMIN_ID ||
      ''
    ).trim(),
    telegramLinkTtlMinutes: 15,
    defaultRoster: DEFAULT_CLASS_ROSTER,
    sessionTtlDays: 120,
    adminSessionTtlHours: 12,
    rateLimitWindowMs: 15 * 60 * 1000,
    maxAuthAttempts: 12,
    adminFloodWindowMs: 60 * 1000,
    maxAdminRequestsPerIp: 60,
    maxAdminAuthRequestsPerIp: 10,
    maxAdminAuthRequestsGlobal: 30,
    maxProbeRequestsPerIp: 25,
    maxImageBytes: 3 * 1024 * 1024
  });
}

module.exports = { loadConfig, ROOT_DIR };
