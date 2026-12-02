const express = require('express');
const {
  generateAccessCode,
  hashSecretAsync,
  verifySecretAsync,
  verifyConstantTimeString
} = require('../crypto');
const { drawSecretSanta } = require('../matcher');
const {
  validateAdminPasscode,
  validateSettings,
  validateParticipantName,
  normalizeNameKey
} = require('../validation');
const { normalizeRosterList, resolveRoster } = require('../roster');
const { hasConfiguredOrganizer, isOrganizerParticipant } = require('../organizer');
const { saveAvatarEntry, removeAvatarEntry } = require('../avatars-service');
const { ConflictError, resolveParticipantWishlistEditAccess } = require('../db/helpers');
const { ADMIN_COOKIE } = require('../middleware/cookies');
const { toPublicSettings, getAvatarUrlForName } = require('./auth');
const { createImageUploadHandlers } = require('./media-upload');

/**
 * Create the admin API router (mounted under the secret unguessable slug).
 * Uses sliding-window flood guards, progressive lockout, and async scrypt hashing.
 */
function createAdminRouter({
  store,
  auth,
  adminAuthFloodLimiter,
  adminGlobalFloodLimiter,
  adminBruteForceGuard,
  config,
  getActiveAdminSlug
}) {
  const router = express.Router();

  function enforceAdminAuthFlood(req, res) {
    const ipLimit = adminAuthFloodLimiter.consume(`adm-ip:${auth.getClientIp(req)}`);
    if (ipLimit.blocked) {
      res.setHeader('Retry-After', String(ipLimit.retryAfterSeconds));
      res.status(429).json({
        error: `Слишком много запросов к панели организатора. Попробуйте через ${ipLimit.retryAfterSeconds} сек.`
      });
      return false;
    }

    const globalLimit = adminGlobalFloodLimiter.consume('adm-global-auth');
    if (globalLimit.blocked) {
      res.setHeader('Retry-After', String(globalLimit.retryAfterSeconds));
      res.status(429).json({
        error: `Сервер ограничил число запросов входа. Повторите через ${globalLimit.retryAfterSeconds} сек.`
      });
      return false;
    }
    return true;
  }

  router.get('/session', async (req, res) => {
    const [settings, aSession, account] = await Promise.all([
      store.getSettings(),
      auth.resolveSession(req, ADMIN_COOKIE, 'admin'),
      auth.resolveParticipantAccount(req)
    ]);
    res.json({
      isAdmin: Boolean(aSession),
      hasAdminPasscode: Boolean(settings.adminPinHash || config.adminPasscode),
      isOrganizerUser: Boolean(account && isOrganizerParticipant(account.participant, config))
    });
  });

  router.post('/setup', async (req, res) => {
    if (!enforceAdminAuthFlood(req, res)) return;

    const settings = await store.getSettings();
    if (settings.adminPinHash || config.adminPasscode) {
      return res.status(409).json({ error: 'Пароль организатора уже задан.' });
    }

    const passcodeRes = validateAdminPasscode(req.body?.passcode);
    if (!passcodeRes.ok) {
      return res.status(400).json({ error: passcodeRes.error });
    }

    const metaRes = validateSettings(req.body);
    if (!metaRes.ok) {
      return res.status(400).json({ error: metaRes.error });
    }

    const adminPinHash = await hashSecretAsync(passcodeRes.value);
    await store.updateSettings({
      ...metaRes.value,
      adminPinHash
    });

    await auth.issueSession(req, res, { role: 'admin' });
    res.status(201).json({ ok: true });
  });

  router.post('/login', async (req, res) => {
    if (!enforceAdminAuthFlood(req, res)) return;

    const limitKey = `admin:${auth.getClientIp(req)}`;
    const lockState = adminBruteForceGuard.check(limitKey);
    if (lockState.blocked) {
      res.setHeader('Retry-After', String(lockState.retryAfterSeconds));
      return res.status(429).json({
        error: `Вход временно заблокирован. Попробуйте через ${lockState.retryAfterSeconds} сек.`
      });
    }

    const passcode = String(req.body?.passcode || '').trim();
    if (!passcode) {
      return res.status(400).json({ error: 'Введите пароль организатора.' });
    }

    const settings = await store.getSettings();
    const matchesDb =
      settings.adminPinHash && (await verifySecretAsync(passcode, settings.adminPinHash));
    const matchesEnv =
      config.adminPasscode && verifyConstantTimeString(passcode, config.adminPasscode);

    if (!matchesDb && !matchesEnv) {
      const failure = adminBruteForceGuard.recordFailure(limitKey);
      if (failure.locked && failure.retryAfterSeconds > 0) {
        res.setHeader('Retry-After', String(failure.retryAfterSeconds));
        return res.status(429).json({
          error: `Превышено число попыток. Вход заблокирован на ${failure.retryAfterSeconds} сек.`
        });
      }
      return res.status(401).json({
        error: `Неверный пароль организатора. Осталось попыток до блокировки: ${failure.remainingFreeAttempts}.`
      });
    }

    adminBruteForceGuard.reset(limitKey);
    await auth.issueSession(req, res, { role: 'admin' });
    res.json({ ok: true });
  });

  router.post('/logout', async (req, res) => {
    await auth.revokeCookieSession(req, res, ADMIN_COOKIE);
    res.json({ ok: true });
  });

  router.get('/state', auth.requireAdmin, async (req, res) => {
    const [settings, participants, exclusions, adminPath, account] = await Promise.all([
      store.getSettings(),
      store.listParticipantsAdmin(),
      store.listExclusions(),
      getActiveAdminSlug(),
      auth.resolveParticipantAccount(req)
    ]);

    res.json({
      settings: {
        ...toPublicSettings(settings, config),
        hasAdminPasscode: Boolean(settings.adminPinHash || config.adminPasscode),
        roster: resolveRoster(settings, config),
        avatars: settings.avatars || {},
        avatarPermissions: settings.avatarPermissions || {},
        wishlistEditPermissions: settings.wishlistEditPermissions || {},
        adminPath
      },
      canManageAvatarPermissions:
        !hasConfiguredOrganizer(config) ||
        Boolean(account && isOrganizerParticipant(account.participant, config)),
      participants: participants.map((p) => ({
        ...p,
        avatarUrl: getAvatarUrlForName(settings.avatars, p.name)
      })),
      exclusions
    });
  });

  router.post(
    '/avatar-media',
    auth.requireAdmin,
    ...createImageUploadHandlers({ store, config })
  );

  router.put('/avatars', auth.requireAdmin, async (req, res) => {
    const nameRes = validateParticipantName(req.body?.name);
    if (!nameRes.ok) {
      return res.status(400).json({ error: nameRes.error });
    }

    const [settings, participants] = await Promise.all([
      store.getSettings(),
      store.listParticipantsAdmin()
    ]);

    const allowedKeys = new Set(
      [...resolveRoster(settings, config), ...participants.map((p) => p.name)].map(normalizeNameKey)
    );
    if (!allowedKeys.has(normalizeNameKey(nameRes.value))) {
      return res.status(404).json({ error: 'Этот человек не найден в списке класса.' });
    }

    const saved = await saveAvatarEntry({
      store,
      body: req.body,
      targetName: nameRes.value
    });
    if (!saved.ok) {
      return res.status(saved.status).json({ error: saved.error });
    }
    res.json({ avatars: saved.avatars });
  });

  router.delete('/avatars', auth.requireAdmin, async (req, res) => {
    const rawName = req.query?.name ?? req.body?.name;
    const nameRes = validateParticipantName(rawName);
    if (!nameRes.ok) {
      return res.status(400).json({ error: nameRes.error });
    }

    const removed = await removeAvatarEntry({ store, targetName: nameRes.value });
    res.json({ avatars: removed.avatars });
  });

  router.put(
    '/avatar-permissions',
    auth.requireAdmin,
    auth.requireOrganizerParticipant,
    async (req, res) => {
      const nameRes = validateParticipantName(req.body?.name);
      if (!nameRes.ok) {
        return res.status(400).json({ error: nameRes.error });
      }
      if (typeof req.body?.allowed !== 'boolean') {
        return res.status(400).json({ error: 'Укажите флаг доступа (true или false).' });
      }

      const [settings, participants] = await Promise.all([
        store.getSettings(),
        store.listParticipantsAdmin()
      ]);

      const key = normalizeNameKey(nameRes.value);
      const allowedKeys = new Set(
        [...resolveRoster(settings, config), ...participants.map((p) => p.name)].map(normalizeNameKey)
      );
      if (!allowedKeys.has(key)) {
        return res.status(404).json({ error: 'Этот человек не найден в списке класса.' });
      }

      const nextPermissions = { ...(settings.avatarPermissions || {}) };
      if (req.body.allowed) {
        nextPermissions[key] = true;
      } else {
        delete nextPermissions[key];
      }

      const updated = await store.updateSettings({ avatarPermissions: nextPermissions });
      res.json({ avatarPermissions: updated.avatarPermissions || {} });
    }
  );

  router.put('/wishlist-access', auth.requireAdmin, async (req, res) => {
    const hasName =
      req.body?.name !== undefined &&
      req.body?.name !== null &&
      String(req.body.name).trim() !== '';

    if (hasName) {
      const nameRes = validateParticipantName(req.body.name);
      if (!nameRes.ok) {
        return res.status(400).json({ error: nameRes.error });
      }
      if (typeof req.body?.allowed !== 'boolean') {
        return res.status(400).json({ error: 'Укажите флаг доступа (true или false).' });
      }

      const [settings, participants] = await Promise.all([
        store.getSettings(),
        store.listParticipantsAdmin()
      ]);

      const key = normalizeNameKey(nameRes.value);
      const allowedKeys = new Set(
        [...resolveRoster(settings, config), ...participants.map((p) => p.name)].map(normalizeNameKey)
      );
      if (!allowedKeys.has(key)) {
        return res.status(404).json({ error: 'Этот человек не найден в списке класса.' });
      }

      let nextDefault = settings.allowWishlistEdits !== false;
      let nextPermissions = { ...(settings.wishlistEditPermissions || {}) };

      if (req.body.allowed === nextDefault) {
        delete nextPermissions[key];
      } else {
        nextPermissions[key] = req.body.allowed;
      }

      if (allowedKeys.size > 0) {
        const probeSettings = {
          allowWishlistEdits: nextDefault,
          wishlistEditPermissions: nextPermissions
        };
        let allTrue = true;
        let allFalse = true;
        for (const candidateKey of allowedKeys) {
          const canEdit = resolveParticipantWishlistEditAccess(probeSettings, candidateKey);
          if (canEdit) allFalse = false;
          else allTrue = false;
        }
        if (allTrue) {
          nextDefault = true;
          nextPermissions = {};
        } else if (allFalse) {
          nextDefault = false;
          nextPermissions = {};
        }
      }

      const updated = await store.updateSettings({
        allowWishlistEdits: nextDefault,
        wishlistEditPermissions: nextPermissions
      });
      return res.json({
        allowWishlistEdits: updated.allowWishlistEdits !== false,
        wishlistEditPermissions: updated.wishlistEditPermissions || {}
      });
    }

    if (typeof req.body?.allowWishlistEdits !== 'boolean') {
      return res.status(400).json({ error: 'Укажите флаг allowWishlistEdits (true или false).' });
    }
    const updated = await store.updateSettings({
      allowWishlistEdits: req.body.allowWishlistEdits,
      wishlistEditPermissions: {}
    });
    res.json({
      allowWishlistEdits: updated.allowWishlistEdits !== false,
      wishlistEditPermissions: updated.wishlistEditPermissions || {}
    });
  });

  router.patch('/settings', auth.requireAdmin, async (req, res) => {
    const parsed = validateSettings(req.body);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });

    let nextRoster;
    if (req.body?.roster !== undefined) {
      const rosterRes = normalizeRosterList(req.body.roster);
      if (!rosterRes.ok) {
        return res.status(400).json({ error: rosterRes.error });
      }
      nextRoster = rosterRes.value;
    }

    const settings = await store.getSettings();
    const allowRegistration =
      req.body?.allowRegistration === undefined
        ? settings.allowRegistration
        : Boolean(req.body.allowRegistration);
    const allowWishlistEdits =
      req.body?.allowWishlistEdits === undefined
        ? settings.allowWishlistEdits !== false
        : Boolean(req.body.allowWishlistEdits);

    const updated = await store.updateSettings({
      ...parsed.value,
      allowRegistration,
      allowWishlistEdits,
      ...(nextRoster !== undefined ? { roster: nextRoster } : {})
    });
    res.json({
      settings: {
        ...toPublicSettings(updated, config),
        hasAdminPasscode: Boolean(updated.adminPinHash || config.adminPasscode),
        roster: resolveRoster(updated, config),
        wishlistEditPermissions: updated.wishlistEditPermissions || {},
        adminPath: await getActiveAdminSlug()
      }
    });
  });

  router.post('/participants/:id/reset-code', auth.requireAdmin, async (req, res) => {
    const target = await store.getParticipantById(req.params.id);
    if (!target) {
      return res.status(404).json({ error: 'Ученик не найден.' });
    }

    const accessCode = generateAccessCode(6);
    await store.updateParticipantAccessCode(target.id, await hashSecretAsync(accessCode));
    res.json({
      participantId: target.id,
      name: target.name,
      accessCode
    });
  });

  // Manual mode: the organizer adds people by name and hands them their access code.
  // Works before and after the draw and ignores the roster / registration switch.
  router.post('/participants', auth.requireAdmin, async (req, res) => {
    const nameRes = validateParticipantName(req.body?.name);
    if (!nameRes.ok) {
      return res.status(400).json({ error: nameRes.error });
    }
    const name = nameRes.value;
    const nameNorm = normalizeNameKey(name);
    if (await store.getParticipantByName(nameNorm)) {
      return res.status(409).json({ error: `Участник «${name}» уже есть в списке.` });
    }

    const accessCode = generateAccessCode(6);
    let participant;
    try {
      participant = await store.createParticipant({
        name,
        nameNorm,
        accessCodeHash: await hashSecretAsync(accessCode)
      });
    } catch (err) {
      if (err instanceof ConflictError) {
        return res.status(409).json({ error: `Участник «${name}» уже есть в списке.` });
      }
      throw err;
    }
    res.status(201).json({
      participantId: participant.id,
      name: participant.name,
      accessCode
    });
  });

  // Manual mode: set (or clear with null) whom a participant gives a gift to.
  router.put('/participants/:id/recipient', auth.requireAdmin, async (req, res) => {
    const giver = await store.getParticipantById(req.params.id);
    if (!giver) {
      return res.status(404).json({ error: 'Участник не найден.' });
    }

    const rawRecipient = req.body?.recipientId;
    const recipientId =
      rawRecipient === null || rawRecipient === undefined || String(rawRecipient).trim() === ''
        ? null
        : String(rawRecipient).trim();

    if (recipientId) {
      if (recipientId === giver.id) {
        return res.status(400).json({ error: 'Нельзя дарить подарок самому себе.' });
      }
      const recipient = await store.getParticipantById(recipientId);
      if (!recipient) {
        return res.status(404).json({ error: 'Получатель не найден.' });
      }
      const holder = await store.findSantaForRecipient(recipientId);
      if (holder && holder.id !== giver.id) {
        return res.status(409).json({
          error: `«${recipient.name}» уже получает подарок от «${holder.name}». Сначала снимите ту пару.`
        });
      }
    }

    await store.setRecipient(giver.id, recipientId);
    res.json({ participantId: giver.id, recipientId });
  });

  router.delete('/participants/:id', auth.requireAdmin, async (req, res) => {
    const deleted = await store.removeParticipant(req.params.id);
    if (!deleted) {
      return res.status(404).json({ error: 'Ученик не найден.' });
    }
    res.json({ ok: true });
  });

  router.post('/exclusions', auth.requireAdmin, async (req, res) => {
    const settings = await store.getSettings();
    if (settings.drawnAt) {
      return res.status(409).json({ error: 'Исключения настраиваются до жеребьёвки.' });
    }

    const giverId = String(req.body?.giverId || '').trim();
    const receiverId = String(req.body?.receiverId || '').trim();
    const mutual = Boolean(req.body?.mutual);

    if (!giverId || !receiverId || giverId === receiverId) {
      return res.status(400).json({ error: 'Выберите двух разных учеников.' });
    }

    const [giver, receiver] = await Promise.all([
      store.getParticipantById(giverId),
      store.getParticipantById(receiverId)
    ]);
    if (!giver || !receiver) {
      return res.status(404).json({ error: 'Один из учеников не найден.' });
    }

    await store.addExclusion({ giverId, receiverId });
    if (mutual) {
      await store.addExclusion({ giverId: receiverId, receiverId: giverId });
    }

    const exclusions = await store.listExclusions();
    res.status(201).json({ exclusions });
  });

  router.delete('/exclusions/:id', auth.requireAdmin, async (req, res) => {
    const settings = await store.getSettings();
    if (settings.drawnAt) {
      return res.status(409).json({ error: 'Сначала сбросьте жеребьёвку.' });
    }
    const deleted = await store.removeExclusion(req.params.id);
    if (!deleted) {
      return res.status(404).json({ error: 'Правило не найдено.' });
    }
    res.json({ ok: true });
  });

  router.post('/draw', auth.requireAdmin, async (_req, res) => {
    const settings = await store.getSettings();
    if (settings.drawnAt) {
      return res.status(409).json({ error: 'Жеребьёвка уже проведена.' });
    }

    const [participants, exclusions] = await Promise.all([
      store.listParticipantsAdmin(),
      store.listExclusions()
    ]);

    let pairs;
    try {
      pairs = drawSecretSanta(participants, exclusions);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }

    const drawnAt = new Date().toISOString();
    await store.saveDrawResults(pairs, drawnAt);

    // Deliberately return summary only — never pairs.
    res.json({
      drawnAt,
      participantCount: participants.length
    });
  });

  // Manual mode: open the assigned pairs to participants without running the random draw.
  router.post('/draw/publish', auth.requireAdmin, async (_req, res) => {
    const settings = await store.getSettings();
    if (settings.drawnAt) {
      return res.status(409).json({ error: 'Пары уже открыты участникам.' });
    }
    const participants = await store.listParticipantsAdmin();
    if (!participants.some((p) => p.recipientId)) {
      return res.status(400).json({ error: 'Сначала назначьте хотя бы одну пару.' });
    }
    const drawnAt = new Date().toISOString();
    await store.updateSettings({ drawnAt, allowRegistration: false });
    res.json({ drawnAt });
  });

  router.post('/draw/reset', auth.requireAdmin, async (_req, res) => {
    await store.resetDraw();
    res.json({ ok: true });
  });

  return router;
}

module.exports = { createAdminRouter };
