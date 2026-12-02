const express = require('express');
const { getAvatarUrlForName } = require('./auth');

function createParticipantsRouter({ store, auth }) {
  const router = express.Router();

  router.get('/participants', auth.requireParticipant, async (_req, res) => {
    const [settings, participants] = await Promise.all([
      store.getSettings(),
      store.listParticipantsPublic()
    ]);
    res.json({
      participants: participants.map((p) => ({
        ...p,
        avatarUrl: getAvatarUrlForName(settings.avatars, p.name)
      }))
    });
  });

  router.get('/participants/:id', auth.requireParticipant, async (req, res) => {
    const target = await store.getParticipantById(req.params.id);
    if (!target) {
      return res.status(404).json({ error: 'Ученик не найден.' });
    }

    const [settings, wishlist] = await Promise.all([
      store.getSettings(),
      store.listWishlistItems(target.id)
    ]);
    res.json({
      participant: {
        id: target.id,
        name: target.name,
        about: target.about,
        wishlistUpdatedAt: target.wishlistUpdatedAt,
        avatarUrl: getAvatarUrlForName(settings.avatars, target.name)
      },
      wishlist
    });
  });

  return router;
}

module.exports = { createParticipantsRouter };
