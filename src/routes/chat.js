const express = require('express');
const { validateChatMessage } = require('../validation');
const { getAvatarUrlForName } = require('./auth');

function formatReplyTo(replyTo) {
  if (!replyTo) return null;
  return {
    id: replyTo.id,
    anonymous: Boolean(replyTo.anonymous),
    authorName: replyTo.anonymous ? 'Аноним' : replyTo.authorName || 'Участник',
    bodySnippet: replyTo.bodySnippet || ''
  };
}

function toPublicChatMessage(row, viewerId, avatars) {
  const anonymous = Boolean(row.anonymous);
  const resolvedName = anonymous ? 'Аноним' : row.authorName || 'Участник';
  return {
    id: row.id,
    body: row.body,
    anonymous,
    authorName: resolvedName,
    avatarUrl: anonymous ? '' : getAvatarUrlForName(avatars, resolvedName),
    isMine: row.participantId === viewerId,
    createdAt: row.createdAt,
    replyTo: formatReplyTo(row.replyTo)
  };
}

function createChatRouter({ store, auth, chatPostLimiter }) {
  const router = express.Router();

  router.get('/chat', auth.requireParticipant, async (req, res) => {
    const rawAfter = typeof req.query?.after === 'string' ? req.query.after.trim() : '';
    const after = rawAfter.length <= 40 ? rawAfter : '';
    const rawAfterId = typeof req.query?.afterId === 'string' ? req.query.afterId.trim() : '';
    const afterId = /^[0-9a-f-]{36}$/i.test(rawAfterId) ? rawAfterId.toLowerCase() : '';

    const rows = await store.listChatMessages({ after, afterId });
    if (rows.length === 0) {
      return res.json({ messages: [] });
    }

    const needsAvatars = rows.some((row) => !row.anonymous);
    const avatars = needsAvatars ? (await store.getSettings()).avatars || {} : {};
    res.json({
      messages: rows.map((row) => toPublicChatMessage(row, req.participant.id, avatars))
    });
  });

  router.post('/chat', auth.requireParticipant, async (req, res) => {
    if (chatPostLimiter) {
      const limit = chatPostLimiter.consume(`chat:${req.participant.id}`);
      if (limit.blocked) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        return res.status(429).json({
          error: `Слишком частая отправка сообщений. Подожди ${limit.retryAfterSeconds} сек.`
        });
      }
    }

    const parsed = validateChatMessage(req.body);
    if (!parsed.ok) {
      return res.status(400).json({ error: parsed.error });
    }

    const created = await store.addChatMessage({
      participantId: req.participant.id,
      body: parsed.value.body,
      anonymous: parsed.value.anonymous,
      replyToId: parsed.value.replyToId
    });
    const avatars = created.anonymous ? {} : (await store.getSettings()).avatars || {};

    res.status(201).json({
      message: toPublicChatMessage(created, req.participant.id, avatars)
    });
  });

  return router;
}

module.exports = { createChatRouter };
