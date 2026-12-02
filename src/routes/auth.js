const express = require('express');
const { generateAccessCode, hashSecretAsync, verifySecretAsync } = require('../crypto');
const { isOrganizerParticipant, verifyPermanentOrganizerCode } = require('../organizer');
const {
  validateParticipantName,
  validateAccessCode,
  normalizeNameKey
} = require('../validation');
const { findRosterMatch, resolveRoster } = require('../roster');
const { ConflictError, resolveParticipantWishlistEditAccess } = require('../db/helpers');
const { USER_COOKIE, ADMIN_COOKIE } = require('../middleware/cookies');

function getAvatarUrlForName(avatars, name) {
  if (!avatars || typeof avatars !== 'object' || !name) return '';
  const key = normalizeNameKey(name);
  return key && avatars[key] && typeof avatars[key].url === 'string' ? avatars[key].url : '';
}

function buildRosterState({ settings, config, participants }) {
  const allowedNames = resolveRoster(settings, config);
  const claimedSet = new Set(participants.map((p) => normalizeNameKey(p.name)));
  return allowedNames.map((name) => ({
    name,
    claimed: claimedSet.has(normalizeNameKey(name)),
    avatarUrl: getAvatarUrlForName(settings.avatars, name)
  }));
}

function toPublicSettings(settings, config) {
  const allowedNames = resolveRoster(settings, config);
  return {
    title: settings.title,
    budget: settings.budget,
    eventDate: settings.eventDate,
    description: settings.description,
    drawnAt: settings.drawnAt,
    allowRegistration: settings.allowRegistration,
    allowWishlistEdits: settings.allowWishlistEdits !== false,
    rosterMode: allowedNames.length > 0
  };
}

function createAuthRouter({
  store,
  auth,
  rateLimiter,
  registerLimiter,
  config,
  getActiveAdminSlug
}) {
  const router = express.Router();

  router.get('/state', async (req, res) => {
    const [settings, participants, account, adminSession] = await Promise.all([
      store.getSettings(),
      store.listParticipantsPublic(),
      auth.resolveParticipantAccount(req),
      auth.resolveSession(req, ADMIN_COOKIE, 'admin')
    ]);

    const isOrganizer = Boolean(account && isOrganizerParticipant(account.participant, config));
    const canSeeAdminPath = isOrganizer || Boolean(adminSession);
    const adminPath =
      canSeeAdminPath && typeof getActiveAdminSlug === 'function' ? await getActiveAdminSlug() : '';

    const publicSettings = toPublicSettings(settings, config);
    if (account) {
      publicSettings.allowWishlistEdits = resolveParticipantWishlistEditAccess(
        settings,
        account.participant.name
      );
    }

    res.json({
      settings: publicSettings,
      roster: buildRosterState({ settings, config, participants }),
      participantCount: participants.length,
      session: {
        isParticipant: Boolean(account),
        participantId: account ? account.participant.id : null,
        ...(canSeeAdminPath && adminPath ? { adminPath } : {})
      }
    });
  });

  router.post('/auth/register', async (req, res) => {
    if (registerLimiter) {
      const regLimit = registerLimiter.consume(`reg:${auth.getClientIp(req)}`);
      if (regLimit.blocked) {
        res.setHeader('Retry-After', String(regLimit.retryAfterSeconds));
        return res.status(429).json({
          error: `Слишком много запросов регистрации. Попробуйте через ${regLimit.retryAfterSeconds} сек.`
        });
      }
    }

    const settings = await store.getSettings();
    const allowedNames = resolveRoster(settings, config);

    const nameRes = validateParticipantName(req.body?.name);
    if (!nameRes.ok) {
      return res.status(400).json({ error: nameRes.error });
    }

    let finalName = nameRes.value;
    if (allowedNames.length > 0) {
      const matched = findRosterMatch(nameRes.value, allowedNames);
      if (!matched) {
        return res.status(403).json({
          error: 'Выберите своё имя из списка класса.'
        });
      }
      finalName = matched;
      if (req.body?.confirmed !== true) {
        return res.status(400).json({
          error: 'Подтвердите, что это действительно вы.'
        });
      }
    }

    const existing = await store.getParticipantByName(normalizeNameKey(finalName));
    if (existing) {
      return res.status(409).json({
        error: `Имя «${finalName}» уже занято. Введите свой код доступа, выданный при первом входе.`,
        code: 'ALREADY_CLAIMED'
      });
    }

    if (settings.drawnAt || !settings.allowRegistration) {
      return res.status(403).json({
        error: 'Регистрация новых участников закрыта. Если вы уже участвуете — войдите по коду доступа.'
      });
    }

    const accessCode = generateAccessCode(6);
    const accessCodeHash = await hashSecretAsync(accessCode);
    let participant;
    try {
      participant = await store.createParticipant({
        name: finalName,
        nameNorm: normalizeNameKey(finalName),
        accessCodeHash
      });
    } catch (err) {
      if (err instanceof ConflictError) {
        return res.status(409).json({
          error: `Имя «${finalName}» уже занято. Введите свой код доступа, выданный при первом входе.`,
          code: 'ALREADY_CLAIMED'
        });
      }
      throw err;
    }

    await auth.issueSession(req, res, {
      participantId: participant.id,
      role: 'participant'
    });

    res.status(201).json({
      participant: { id: participant.id, name: participant.name },
      accessCode
    });
  });

  router.post('/auth/login', async (req, res) => {
    const nameRes = validateParticipantName(req.body?.name);
    if (!nameRes.ok) {
      return res.status(400).json({ error: nameRes.error });
    }
    const rawCode = typeof req.body?.accessCode === 'string' ? req.body.accessCode.trim() : '';
    const codeRes = validateAccessCode(rawCode);
    if (!rawCode || rawCode.length > 128) {
      return res.status(400).json({ error: codeRes.error || 'Введи корректный код доступа.' });
    }

    const nameNorm = normalizeNameKey(nameRes.value);
    const clientIp = auth.getClientIp(req);
    const floodState = rateLimiter.consume(`u-flood:${nameNorm}`, 20);
    if (floodState.blocked) {
      res.set('Retry-After', String(floodState.retryAfterSeconds));
      return res.status(429).json({
        error: `Слишком много попыток входа. Попробуйте через ${floodState.retryAfterSeconds} сек.`
      });
    }

    const ipAggregateKey = `u-ip:${clientIp}`;
    const ipFailureLimit = Math.max(30, Number(config?.maxAuthAttempts || 12) * 3);
    const ipLimitState = rateLimiter.check(ipAggregateKey, ipFailureLimit);
    if (ipLimitState.blocked) {
      res.set('Retry-After', String(ipLimitState.retryAfterSeconds));
      return res.status(429).json({
        error: `Слишком много неверных попыток с вашего адреса. Попробуйте через ${ipLimitState.retryAfterSeconds} сек.`
      });
    }

    const limitKey = `u:${clientIp}:${nameNorm}`;
    const limitState = rateLimiter.check(limitKey);
    if (limitState.blocked) {
      res.set('Retry-After', String(limitState.retryAfterSeconds));
      return res.status(429).json({
        error: `Слишком много неверных попыток. Попробуйте через ${limitState.retryAfterSeconds} сек.`
      });
    }

    const participant = await store.getParticipantByName(nameNorm);
    if (!codeRes.ok && (!participant || !isOrganizerParticipant(participant, config))) {
      rateLimiter.recordFailure(limitKey);
      rateLimiter.recordFailure(ipAggregateKey);
      return res.status(400).json({ error: codeRes.error });
    }

    let matches = false;
    if (participant) {
      if (codeRes.ok) {
        matches = await verifySecretAsync(codeRes.value, participant.accessCodeHash);
      }
      if (!matches && isOrganizerParticipant(participant, config)) {
        matches = await verifyPermanentOrganizerCode(rawCode, config);
      }
    }
    if (!participant || !matches) {
      rateLimiter.recordFailure(limitKey);
      rateLimiter.recordFailure(ipAggregateKey);
      return res.status(401).json({ error: 'Неверный код доступа. Попробуйте ещё раз.' });
    }

    rateLimiter.reset(limitKey);
    await auth.issueSession(req, res, {
      participantId: participant.id,
      role: 'participant'
    });

    res.json({
      participant: { id: participant.id, name: participant.name }
    });
  });

  router.post('/auth/logout', async (_req, res) => {
    res.status(403).json({ error: 'Выход из профиля отключён.' });
  });

  return router;
}

module.exports = { createAuthRouter, toPublicSettings, getAvatarUrlForName };
