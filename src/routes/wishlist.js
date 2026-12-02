const express = require('express');
const { generateAccessCode, generateTelegramLinkToken, hashSecretAsync } = require('../crypto');
const {
  validateWishlistItem,
  validateAboutNote,
  validateTelegramUsername,
  validateTelegramStyle,
  normalizeNameKey
} = require('../validation');
const { isOrganizerParticipant } = require('../organizer');
const { saveAvatarEntry, removeAvatarEntry } = require('../avatars-service');
const { resolveParticipantWishlistEditAccess } = require('../db/helpers');
const { toPublicSettings, getAvatarUrlForName } = require('./auth');
const { createImageUploadHandlers } = require('./media-upload');

function waitBounded(promise, timeoutMs = 3500) {
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([Promise.resolve(promise).catch(() => {}), timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function scheduleBackgroundWork(promise, isServerless) {
  const ctx = process[Symbol.for('@vercel/request-context')]?.get?.();
  if (ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(Promise.resolve(promise).catch(() => {}));
    return Promise.resolve();
  }
  if (isServerless) {
    return waitBounded(promise, 3500);
  }
  void promise;
  return Promise.resolve();
}

function buildTelegramClientState(participant, config, telegramService) {
  const now = new Date().toISOString();
  const hasPending = Boolean(
    participant.telegramPendingUsername &&
      participant.telegramLinkExpiresAt &&
      participant.telegramLinkExpiresAt > now
  );
  const botUsername =
    (telegramService && telegramService.getBotUsername()) || config.telegramBotUsername || '';

  return {
    available: Boolean(telegramService && telegramService.isEnabled()),
    botUsername,
    linked: Boolean(participant.telegramChatId),
    username: participant.telegramUsername || '',
    pendingUsername: hasPending ? participant.telegramPendingUsername : '',
    enabled: Boolean(participant.telegramEnabled),
    style: participant.telegramStyle || 'classic'
  };
}

function createWishlistRouter({ store, auth, config, telegramService = null, telegramLinkLimiter = null }) {
  const router = express.Router();

  router.get('/me', auth.requireParticipant, async (req, res) => {
    const me = req.participant;
    const [settings, myWishlist] = await Promise.all([
      store.getSettings(),
      store.listWishlistItems(me.id)
    ]);

    if (telegramService && telegramService.isEnabled() && !telegramService.getBotUsername()) {
      await telegramService.ensureBotUsername();
    }

    let target = null;
    if (settings.drawnAt && me.recipientId && me.recipientId !== me.id) {
      const recipient = await store.getParticipantById(me.recipientId);
      if (recipient) {
        const targetWishlist = await store.listWishlistItems(recipient.id);
        target = {
          id: recipient.id,
          name: recipient.name,
          about: recipient.about,
          wishlistUpdatedAt: recipient.wishlistUpdatedAt,
          avatarUrl: getAvatarUrlForName(settings.avatars, recipient.name),
          wishlist: targetWishlist
        };
      }
    }

    const meKey = normalizeNameKey(me.name);
    const canEditWishlist = resolveParticipantWishlistEditAccess(settings, me.name);
    res.json({
      settings: {
        ...toPublicSettings(settings, config),
        allowWishlistEdits: canEditWishlist
      },
      participant: {
        id: me.id,
        name: me.name,
        about: me.about,
        revealedAt: me.revealedAt,
        wishlistUpdatedAt: me.wishlistUpdatedAt,
        avatarUrl: getAvatarUrlForName(settings.avatars, me.name),
        avatar: settings.avatars?.[meKey] || null,
        canEditAvatar: Boolean(settings.avatarPermissions?.[meKey]),
        canEditWishlist,
        isOrganizer: isOrganizerParticipant(me, config)
      },
      telegram: buildTelegramClientState(me, config, telegramService),
      myWishlist,
      target
    });
  });

  async function requireSelfAvatarPermission(req, res, next) {
    const settings = await store.getSettings();
    const key = normalizeNameKey(req.participant.name);
    if (!settings.avatarPermissions || settings.avatarPermissions[key] !== true) {
      return res.status(403).json({
        error: 'Организатор ещё не выдал вам доступ к смене аватара.'
      });
    }
    next();
  }

  async function requireWishlistEditable(req, res, next) {
    const settings = await store.getSettings();
    if (!resolveParticipantWishlistEditAccess(settings, req.participant?.name)) {
      return res.status(403).json({
        error: 'Редактирование вишлистов закрыто организатором.'
      });
    }
    next();
  }

  router.post(
    '/me/avatar-media',
    auth.requireParticipant,
    requireSelfAvatarPermission,
    ...createImageUploadHandlers({
      store,
      config,
      getParticipantId: (req) => req.participant.id
    })
  );

  router.put('/me/avatar', auth.requireParticipant, requireSelfAvatarPermission, async (req, res) => {
    const saved = await saveAvatarEntry({
      store,
      body: req.body,
      targetName: req.participant.name,
      ownerParticipantId: req.participant.id
    });
    if (!saved.ok) {
      return res.status(saved.status).json({ error: saved.error });
    }
    res.json({ avatar: saved.avatar });
  });

  router.delete('/me/avatar', auth.requireParticipant, requireSelfAvatarPermission, async (req, res) => {
    const removed = await removeAvatarEntry({
      store,
      targetName: req.participant.name,
      ownerParticipantId: req.participant.id
    });
    res.json({ avatar: removed.avatar });
  });

  router.post('/reveal', auth.requireParticipant, async (req, res) => {
    const settings = await store.getSettings();
    if (!settings.drawnAt) {
      return res.status(400).json({ error: 'Жеребьёвка ещё не проведена.' });
    }
    const revealedAt = req.participant.revealedAt || new Date().toISOString();
    if (!req.participant.revealedAt) {
      await store.markRevealed(req.participant.id, revealedAt);
    }
    res.json({ revealedAt });
  });

  router.patch('/me/about', auth.requireParticipant, requireWishlistEditable, async (req, res) => {
    const parsed = validateAboutNote(req.body?.about);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });

    const updated = await store.updateParticipantAbout(req.participant.id, parsed.value);
    res.json({
      about: updated.about,
      wishlistUpdatedAt: updated.wishlistUpdatedAt
    });
  });

  router.post('/me/access-code', auth.requireParticipant, async (req, res) => {
    const accessCode = generateAccessCode(6);
    await store.updateParticipantAccessCode(req.participant.id, await hashSecretAsync(accessCode));
    await auth.issueSession(req, res, {
      participantId: req.participant.id,
      role: 'participant'
    });
    res.json({ accessCode });
  });

  router.post(
    '/media',
    auth.requireParticipant,
    requireWishlistEditable,
    ...createImageUploadHandlers({
      store,
      config,
      getParticipantId: (req) => req.participant.id
    })
  );

  router.get('/media/:id', async (req, res) => {
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) {
      return res.status(404).end();
    }
    const media = await store.getMedia(req.params.id);
    if (!media) {
      return res.status(404).end();
    }
    res.setHeader('Content-Type', media.mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.send(media.buffer);
  });

  router.post('/wishlist', auth.requireParticipant, requireWishlistEditable, async (req, res) => {
    const parsed = validateWishlistItem(req.body);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });

    const item = await store.addWishlistItem({
      participantId: req.participant.id,
      ...parsed.value
    });
    if (telegramService) {
      await scheduleBackgroundWork(
        telegramService.notifyRecipientWishlistAdded(req.participant.id),
        Boolean(config?.isServerless)
      );
    }
    res.status(201).json({ item });
  });

  router.post('/me/telegram/link', auth.requireParticipant, async (req, res) => {
    if (telegramLinkLimiter) {
      const limit = telegramLinkLimiter.consume(`tg-link:${req.participant.id}`);
      if (limit.blocked) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        return res.status(429).json({
          error: `Слишком частые запросы кода. Попробуйте через ${limit.retryAfterSeconds} сек.`
        });
      }
    }

    if (!telegramService || !telegramService.isEnabled()) {
      return res.status(503).json({ error: 'Telegram-бот сейчас не подключён на сервере.' });
    }

    const usernameRes = validateTelegramUsername(req.body?.username);
    if (!usernameRes.ok) {
      return res.status(400).json({ error: usernameRes.error });
    }

    const botUsername = await telegramService.ensureBotUsername();
    if (!botUsername) {
      return res.status(502).json({
        error: 'Не удалось получить адрес Telegram-бота. Попробуйте через несколько секунд.'
      });
    }

    const token = generateTelegramLinkToken();
    const ttlMinutes = Number(config.telegramLinkTtlMinutes || 15);
    const expiresAt = new Date(Date.now() + ttlMinutes * 60 * 1000).toISOString();

    await store.saveTelegramLinkRequest({
      participantId: req.participant.id,
      username: usernameRes.value,
      token,
      expiresAt
    });

    res.json({
      ok: true,
      username: usernameRes.value,
      botUsername,
      token,
      deepLink: `https://t.me/${botUsername}?start=${token}`,
      expiresAt
    });
  });

  router.patch('/me/telegram', auth.requireParticipant, async (req, res) => {
    if (!req.participant.telegramChatId) {
      return res.status(400).json({ error: 'Сначала привяжите аккаунт Telegram через бота.' });
    }

    const patch = {};
    if (req.body?.enabled !== undefined) {
      if (typeof req.body.enabled !== 'boolean') {
        return res.status(400).json({ error: 'Параметр enabled должен быть true или false.' });
      }
      patch.enabled = req.body.enabled;
    }
    if (req.body?.style !== undefined) {
      const styleRes = validateTelegramStyle(req.body.style);
      if (!styleRes.ok) {
        return res.status(400).json({ error: styleRes.error });
      }
      patch.style = styleRes.value;
    }

    if (patch.enabled === undefined && patch.style === undefined) {
      return res.status(400).json({ error: 'Нечего обновлять.' });
    }

    const updated = await store.updateTelegramPreferences({
      participantId: req.participant.id,
      ...patch
    });
    if (!updated) {
      return res.status(400).json({ error: 'Сначала привяжите аккаунт Telegram через бота.' });
    }
    res.json({ telegram: buildTelegramClientState(updated, config, telegramService) });
  });

  router.delete('/me/telegram', auth.requireParticipant, async (req, res) => {
    const previous = req.participant;
    const updated = await store.unlinkTelegram(previous.id);
    if (
      telegramService &&
      previous.telegramChatId &&
      typeof telegramService.notifyAdminParticipantUnlinked === 'function'
    ) {
      await scheduleBackgroundWork(
        telegramService.notifyAdminParticipantUnlinked(previous),
        Boolean(config?.isServerless)
      );
    }
    res.json({ telegram: buildTelegramClientState(updated, config, telegramService) });
  });

  router.patch('/wishlist/:itemId', auth.requireParticipant, requireWishlistEditable, async (req, res) => {
    const parsed = validateWishlistItem(req.body);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });

    const item = await store.updateWishlistItem({
      participantId: req.participant.id,
      itemId: req.params.itemId,
      ...parsed.value
    });
    if (!item) {
      return res.status(404).json({ error: 'Товар не найден.' });
    }
    res.json({ item });
  });

  router.delete('/wishlist/:itemId', auth.requireParticipant, requireWishlistEditable, async (req, res) => {
    const deleted = await store.deleteWishlistItem({
      participantId: req.participant.id,
      itemId: req.params.itemId
    });
    if (!deleted) {
      return res.status(404).json({ error: 'Товар не найден.' });
    }
    res.json({ ok: true });
  });

  return router;
}

module.exports = { createWishlistRouter };
