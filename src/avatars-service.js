const { validateAvatarPayload, normalizeNameKey } = require('./validation');
const { extractMediaIdFromUrl, collectOrphanedAvatarMediaIds } = require('./db/helpers');

async function verifyParticipantMediaOwnership({ store, avatar, prevEntry, participantId }) {
  const inheritedUrls = new Set([prevEntry?.url || '', prevEntry?.sourceUrl || ''].filter(Boolean));
  const candidateUrls = [avatar.url, avatar.sourceUrl].filter(Boolean);

  for (const rawUrl of candidateUrls) {
    if (inheritedUrls.has(rawUrl)) continue;
    const mediaId = extractMediaIdFromUrl(rawUrl);
    if (!mediaId) {
      return false;
    }
    const meta =
      typeof store.getMediaMeta === 'function' ? await store.getMediaMeta(mediaId) : null;
    if (!meta || meta.participantId !== participantId) {
      return false;
    }
  }
  return true;
}

async function cleanupOrphanedAvatarBlobs({ store, prevEntry, nextAvatars, ownerParticipantId = null }) {
  const orphanIds = collectOrphanedAvatarMediaIds(prevEntry, nextAvatars);
  if (orphanIds.length === 0 || typeof store.deleteMedia !== 'function') return;

  await Promise.all(
    orphanIds.map(async (id) => {
      try {
        if (ownerParticipantId && typeof store.getMediaMeta === 'function') {
          const meta = await store.getMediaMeta(id);
          if (meta && meta.participantId && meta.participantId !== ownerParticipantId) {
            return;
          }
        }
        await store.deleteMedia(id);
      } catch {
        // Ignore non-critical blob cleanup error.
      }
    })
  );
}

/**
 * Validate and persist an avatar update for a participant key, cleaning up orphaned media blobs.
 */
async function saveAvatarEntry({ store, body, targetName, ownerParticipantId = null }) {
  const parsed = validateAvatarPayload({ ...body, name: targetName });
  if (!parsed.ok) {
    return { ok: false, status: 400, error: parsed.error };
  }

  const settings = await store.getSettings();
  const prevAvatars = settings.avatars || {};
  const prevEntry = prevAvatars[parsed.value.nameNorm];

  if (ownerParticipantId) {
    const allowed = await verifyParticipantMediaOwnership({
      store,
      avatar: parsed.value.avatar,
      prevEntry,
      participantId: ownerParticipantId
    });
    if (!allowed) {
      return {
        ok: false,
        status: 403,
        error: 'Можно использовать только свои загруженные фото или текущий аватар.'
      };
    }
  }

  const nextAvatars = {
    ...prevAvatars,
    [parsed.value.nameNorm]: parsed.value.avatar
  };

  const updated = await store.updateSettings({ avatars: nextAvatars });
  await cleanupOrphanedAvatarBlobs({
    store,
    prevEntry,
    nextAvatars,
    ownerParticipantId
  });

  const savedAvatars = updated.avatars || {};
  return {
    ok: true,
    avatars: savedAvatars,
    avatar: savedAvatars[parsed.value.nameNorm] || null
  };
}

/**
 * Remove an avatar entry by name and clean up orphaned media blobs safely.
 */
async function removeAvatarEntry({ store, targetName, ownerParticipantId = null }) {
  const key = normalizeNameKey(targetName);
  const settings = await store.getSettings();
  const prevAvatars = settings.avatars || {};
  if (!prevAvatars[key]) {
    return { ok: true, avatars: prevAvatars, avatar: null };
  }

  const prevEntry = prevAvatars[key];
  const nextAvatars = { ...prevAvatars };
  delete nextAvatars[key];

  const updated = await store.updateSettings({ avatars: nextAvatars });
  await cleanupOrphanedAvatarBlobs({
    store,
    prevEntry,
    nextAvatars,
    ownerParticipantId
  });

  return {
    ok: true,
    avatars: updated.avatars || {},
    avatar: null
  };
}

module.exports = { saveAvatarEntry, removeAvatarEntry };
