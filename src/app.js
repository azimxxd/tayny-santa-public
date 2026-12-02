const express = require('express');
const path = require('node:path');
const { generateAdminSlug, verifyConstantTimeString } = require('./crypto');
const { validateAdminSlug } = require('./validation');
const { RateLimiter, ProgressiveAuthGuard } = require('./rate-limit');
const { hasConfiguredOrganizer, isOrganizerParticipant } = require('./organizer');
const { makeAuthMiddleware } = require('./middleware/auth');
const { createAuthRouter } = require('./routes/auth');
const { createParticipantsRouter } = require('./routes/participants');
const { createWishlistRouter } = require('./routes/wishlist');
const { createChatRouter } = require('./routes/chat');
const { createAdminRouter } = require('./routes/admin');
const { createTelegramService } = require('./telegram');
const { ConflictError } = require('./db');

function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (req.secure) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com",
      "img-src 'self' data: blob: https: http:",
      "connect-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'none'"
    ].join('; ')
  );
  next();
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function makeSameOriginGuard(config) {
  return function enforceSameOriginForMutations(req, res, next) {
    if (!MUTATING_METHODS.has(req.method)) return next();
    if (req.path.replace(/\/+$/, '') === '/api/telegram/webhook') return next();

    const secFetchSite = String(req.get('sec-fetch-site') || '').trim().toLowerCase();
    if (secFetchSite === 'cross-site') {
      return res.status(403).json({ error: 'Запрос отклонён политикой безопасности.' });
    }

    const origin = req.get('origin');
    if (origin !== undefined) {
      if (origin === 'null') {
        return res.status(403).json({ error: 'Запрос отклонён политикой безопасности.' });
      }
      try {
        const parsedOrigin = new URL(origin);
        const forwardedHost = config?.trustProxy
          ? String(req.get('x-forwarded-host') || '').split(',')[0].trim()
          : '';
        const reqHost = String(forwardedHost || req.get('host') || '').trim().toLowerCase();
        if (!reqHost || parsedOrigin.host.toLowerCase() !== reqHost) {
          return res.status(403).json({ error: 'Запрос отклонён политикой безопасности.' });
        }
        if (req.secure && parsedOrigin.protocol !== 'https:') {
          return res.status(403).json({ error: 'Запрос отклонён политикой безопасности.' });
        }
      } catch {
        return res.status(403).json({ error: 'Запрос отклонён политикой безопасности.' });
      }
    }

    next();
  };
}

function createAdminSlugResolver(store, config) {
  let cachedSlug = config.adminPath || '';
  let pending = null;

  return async function getActiveAdminSlug() {
    if (cachedSlug) return cachedSlug;
    if (pending) return pending;

    pending = (async () => {
      const settings = await store.getSettings();
      if (settings.adminPath && validateAdminSlug(settings.adminPath).ok) {
        cachedSlug = settings.adminPath;
        return cachedSlug;
      }
      const nextSlug = generateAdminSlug();
      await store.updateSettings({ adminPath: nextSlug });
      cachedSlug = nextSlug;
      return cachedSlug;
    })();

    try {
      return await pending;
    } finally {
      pending = null;
    }
  };
}

function createFloodRejectHelper(limiter, auth, prefix, errorMessage) {
  return function checkFlood(req, res) {
    const state = limiter.consume(`${prefix}:${auth.getClientIp(req)}`);
    if (!state.blocked) return false;
    res.setHeader('Retry-After', String(state.retryAfterSeconds));
    res.status(429).json({
      error: `${errorMessage} Попробуйте через ${state.retryAfterSeconds} сек.`
    });
    return true;
  };
}

function createApp({ store, config, telegramService = null }) {
  const app = express();
  app.set('trust proxy', config.trustProxy ? 1 : false);
  app.disable('x-powered-by');

  app.use(securityHeaders);
  app.use(makeSameOriginGuard(config));
  app.use(express.json({ limit: '256kb' }));

  const resolvedTelegram = telegramService || createTelegramService({ store, config });
  app.locals.telegramService = resolvedTelegram;

  const auth = makeAuthMiddleware(store, config);
  const rateLimiter = new RateLimiter(config.rateLimitWindowMs, config.maxAuthAttempts);
  const registerLimiter = new RateLimiter(config.rateLimitWindowMs, 30);
  const telegramLinkLimiter = new RateLimiter(config.rateLimitWindowMs, 15);
  const chatPostLimiter = new RateLimiter(60 * 1000, 20);
  const adminFloodLimiter = new RateLimiter(
    config.adminFloodWindowMs,
    config.maxAdminRequestsPerIp
  );
  const adminAuthFloodLimiter = new RateLimiter(
    config.adminFloodWindowMs,
    config.maxAdminAuthRequestsPerIp
  );
  const adminGlobalFloodLimiter = new RateLimiter(
    config.adminFloodWindowMs,
    config.maxAdminAuthRequestsGlobal
  );
  const probeFloodLimiter = new RateLimiter(
    config.adminFloodWindowMs,
    config.maxProbeRequestsPerIp
  );
  const adminBruteForceGuard = new ProgressiveAuthGuard({
    windowMs: config.rateLimitWindowMs
  });

  const getActiveAdminSlug = createAdminSlugResolver(store, config);
  app.locals.getAdminSlug = getActiveAdminSlug;

  const rejectAdminFlood = createFloodRejectHelper(
    adminFloodLimiter,
    auth,
    'adm-req',
    'Слишком много запросов к панели организатора.'
  );
  const rejectProbeFlood = createFloodRejectHelper(
    probeFloodLimiter,
    auth,
    'probe',
    'Слишком много запросов.'
  );

  const storageKind = config.databaseUrl ? 'postgres' : 'sqlite';
  const adminRouter = createAdminRouter({
    store,
    auth,
    adminAuthFloodLimiter,
    adminGlobalFloodLimiter,
    adminBruteForceGuard,
    config,
    getActiveAdminSlug
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, storage: storageKind });
  });

  app.post('/api/telegram/webhook', async (req, res) => {
    if (!resolvedTelegram || !resolvedTelegram.isEnabled()) {
      return res.status(404).json({ error: 'Not found' });
    }
    const expectedSecret =
      typeof resolvedTelegram.getWebhookSecret === 'function'
        ? String(resolvedTelegram.getWebhookSecret() || '')
        : '';
    const providedSecret = String(req.get('x-telegram-bot-api-secret-token') || '');
    if (!expectedSecret || !verifyConstantTimeString(providedSecret, expectedSecret)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      return res.status(400).json({ error: 'Invalid update payload' });
    }
    await resolvedTelegram.handleUpdate(req.body);
    return res.json({ ok: true });
  });

  app.use('/api', createAuthRouter({
    store,
    auth,
    rateLimiter,
    registerLimiter,
    config,
    getActiveAdminSlug
  }));
  app.use('/api', createParticipantsRouter({ store, auth }));
  app.use(
    '/api',
    createWishlistRouter({
      store,
      auth,
      config,
      telegramService: resolvedTelegram,
      telegramLinkLimiter
    })
  );
  app.use('/api', createChatRouter({ store, auth, chatPostLimiter }));

  async function isNonOrganizerParticipantRequest(req) {
    if (!hasConfiguredOrganizer(config)) return false;
    const account = await auth.resolveParticipantAccount(req);
    return Boolean(account && !isOrganizerParticipant(account.participant, config));
  }

  app.use('/api/:candidateSlug', async (req, res, next) => {
    const activeSlug = await getActiveAdminSlug();
    if (!verifyConstantTimeString(req.params.candidateSlug, activeSlug)) {
      return next();
    }
    if (await isNonOrganizerParticipantRequest(req)) {
      return next();
    }
    if (rejectAdminFlood(req, res)) return;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    return adminRouter(req, res, next);
  });

  app.use('/api', (req, res) => {
    if (rejectProbeFlood(req, res)) return;
    return res.status(404).json({ error: 'API-метод не найден.' });
  });

  const publicDir = path.resolve(__dirname, '..', 'public');
  app.use(
    express.static(publicDir, {
      index: 'index.html',
      setHeaders: (res) => {
        res.setHeader('Cache-Control', 'no-cache');
      }
    })
  );

  app.get('/:candidateSlug', async (req, res, next) => {
    const activeSlug = await getActiveAdminSlug();
    if (!verifyConstantTimeString(req.params.candidateSlug, activeSlug)) {
      return next();
    }
    if (await isNonOrganizerParticipantRequest(req)) {
      return next();
    }
    if (rejectAdminFlood(req, res)) return;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    return res.sendFile('index.html', { root: publicDir });
  });

  app.use((req, res) => {
    if (rejectProbeFlood(req, res)) return;
    return res.status(404).type('text/plain').send('Not Found');
  });

  app.use((err, _req, res, _next) => {
    if (err && err.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Файл или запрос слишком большой (максимум 3 МБ).' });
    }
    if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
      return res.status(400).json({ error: 'Некорректный JSON в теле запроса.' });
    }
    if (err instanceof ConflictError || err.status === 409) {
      return res.status(409).json({ error: err.message });
    }
    console.error('[Server error]', err);
    res.status(500).json({ error: 'Внутренняя ошибка сервера.' });
  });

  return app;
}

module.exports = { createApp };
