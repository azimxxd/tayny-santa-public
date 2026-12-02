/**
 * Shared row mappers and error helpers for SQLite and PostgreSQL stores.
 */
const { AVATAR_MAX_ZOOM, AVATAR_MAX_OFFSET, normalizeNameKey } = require('../validation');

class ConflictError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConflictError';
    this.status = 409;
  }
}

function mapParticipantRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    nameNorm: row.name_norm,
    accessCodeHash: row.access_code_hash,
    accessCodeHint: row.access_code_hint || '',
    about: row.about || '',
    recipientId: row.recipient_id || null,
    revealedAt: row.revealed_at || null,
    wishlistUpdatedAt: row.wishlist_updated_at || null,
    telegramChatId: row.telegram_chat_id || null,
    telegramUserId: row.telegram_user_id || null,
    telegramUsername: row.telegram_username || '',
    telegramEnabled: row.telegram_enabled !== 0 && row.telegram_enabled !== false,
    telegramStyle: row.telegram_style || 'classic',
    telegramLinkedAt: row.telegram_linked_at || null,
    telegramPendingUsername: row.telegram_pending_username || '',
    telegramLinkToken: row.telegram_link_token || '',
    telegramLinkExpiresAt: row.telegram_link_expires_at || null,
    createdAt: row.created_at
  };
}

function mapTelegramStatusRow(row, nowIso = new Date().toISOString()) {
  if (!row) return null;
  const hasPending = Boolean(
    row.telegram_pending_username &&
      row.telegram_link_expires_at &&
      row.telegram_link_expires_at > nowIso
  );
  return {
    id: row.id,
    name: row.name,
    linked: Boolean(row.telegram_chat_id),
    username: row.telegram_username || '',
    enabled: row.telegram_enabled !== 0 && row.telegram_enabled !== false,
    style: row.telegram_style || 'classic',
    linkedAt: row.telegram_linked_at || null,
    pendingUsername: hasPending ? row.telegram_pending_username : ''
  };
}

function parseImagesJson(rawJson, fallbackUrl) {
  let list = [];
  if (typeof rawJson === 'string' && rawJson.trim()) {
    try {
      const parsed = JSON.parse(rawJson);
      if (Array.isArray(parsed)) {
        list = parsed.filter((item) => typeof item === 'string' && item.trim().length > 0);
      }
    } catch {
      list = [];
    }
  }
  const seen = new Set(list);
  if (typeof fallbackUrl === 'string' && fallbackUrl.trim() && !seen.has(fallbackUrl)) {
    list = [fallbackUrl, ...list];
  }
  return list;
}

function mapWishlistItemRow(row) {
  if (!row) return null;
  const images = parseImagesJson(row.images_json, row.image_url || '');
  return {
    id: row.id,
    participantId: row.participant_id,
    title: row.title,
    description: row.description || '',
    url: row.url || '',
    imageUrl: images[0] || row.image_url || '',
    images,
    sortOrder: Number(row.sort_order || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function normalizeItemImages(imageUrl, images) {
  const list = Array.isArray(images)
    ? images.filter((entry) => typeof entry === 'string' && entry.trim().length > 0)
    : [];
  const primary = typeof imageUrl === 'string' ? imageUrl.trim() : '';
  if (list.length === 0 && primary) {
    list.push(primary);
  }
  return {
    primaryImage: list[0] || '',
    imagesJson: JSON.stringify(list)
  };
}

function mapExclusionRow(row) {
  return {
    id: row.id,
    giverId: row.giver_id,
    receiverId: row.receiver_id,
    giverName: row.giver_name,
    receiverName: row.receiver_name
  };
}

function mapSessionRow(row) {
  if (!row) return null;
  return {
    tokenHash: row.token_hash,
    participantId: row.participant_id || null,
    role: row.role,
    createdAt: row.created_at,
    expiresAt: row.expires_at
  };
}

/**
 * Assert draw pair integrity and roster consistency inside a storage transaction.
 * @param {readonly { giverId: string, receiverId: string }[]} pairs
 * @param {readonly string[]} existingIds
 */
function assertValidDrawStorage(pairs, existingIds) {
  if (!Array.isArray(pairs) || pairs.length < 3) {
    throw new Error('Для сохранения жеребьёвки нужно минимум 3 участника.');
  }
  const existingSet = new Set(existingIds.map(String));
  if (existingSet.size !== pairs.length) {
    throw new ConflictError('Состав участников изменился во время жеребьёвки. Попробуйте ещё раз.');
  }
  const givers = new Set();
  const receivers = new Set();
  for (const pair of pairs) {
    const giverId = String(pair?.giverId || '');
    const receiverId = String(pair?.receiverId || '');
    if (!giverId || !receiverId || giverId === receiverId) {
      throw new Error('Обнаружена недопустимая пара в жеребьёвке (участник не может выпасть сам себе).');
    }
    if (!existingSet.has(giverId) || !existingSet.has(receiverId)) {
      throw new ConflictError('Состав участников изменился во время жеребьёвки. Попробуйте ещё раз.');
    }
    givers.add(giverId);
    receivers.add(receiverId);
  }
  if (givers.size !== existingSet.size || receivers.size !== existingSet.size) {
    throw new Error('Нарушена однозначность пар жеребьёвки.');
  }
}

function extractMediaIdFromUrl(url) {
  if (typeof url !== 'string') return null;
  const match = url.trim().match(/^\/api\/media\/([0-9a-f-]{36})$/i);
  return match ? match[1] : null;
}

function parseAvatarsJson(rawJson) {
  const result = Object.create(null);
  if (typeof rawJson !== 'string' || !rawJson.trim()) return result;

  let parsed;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return result;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return result;

  for (const [key, entry] of Object.entries(parsed)) {
    if (!key || !entry || typeof entry !== 'object' || typeof entry.url !== 'string' || !entry.url.trim()) {
      continue;
    }
    const zoom = Number(entry.zoom);
    const offsetX = Number(entry.offsetX);
    const offsetY = Number(entry.offsetY);
    const rotation = Number(entry.rotation);
    result[key] = {
      url: entry.url.trim(),
      sourceUrl: typeof entry.sourceUrl === 'string' ? entry.sourceUrl.trim() : '',
      zoom: Number.isFinite(zoom) && zoom >= 1 && zoom <= AVATAR_MAX_ZOOM ? zoom : 1,
      offsetX: Number.isFinite(offsetX) && Math.abs(offsetX) <= AVATAR_MAX_OFFSET ? offsetX : 0,
      offsetY: Number.isFinite(offsetY) && Math.abs(offsetY) <= AVATAR_MAX_OFFSET ? offsetY : 0,
      rotation: rotation === 90 || rotation === 180 || rotation === 270 ? rotation : 0
    };
  }
  return result;
}

function collectOrphanedAvatarMediaIds(prevEntry, nextAvatarsMap) {
  if (!prevEntry) return [];
  const stillReferenced = new Set();
  for (const entry of Object.values(nextAvatarsMap || {})) {
    const idMain = extractMediaIdFromUrl(entry?.url);
    const idSource = extractMediaIdFromUrl(entry?.sourceUrl);
    if (idMain) stillReferenced.add(idMain);
    if (idSource) stillReferenced.add(idSource);
  }

  const candidates = [
    extractMediaIdFromUrl(prevEntry.url),
    extractMediaIdFromUrl(prevEntry.sourceUrl)
  ].filter(Boolean);

  return [...new Set(candidates.filter((id) => !stillReferenced.has(id)))];
}

function parseAvatarPermissionsJson(rawJson) {
  const result = Object.create(null);
  if (typeof rawJson !== 'string' || !rawJson.trim()) return result;

  let parsed;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return result;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return result;

  for (const [key, allowed] of Object.entries(parsed)) {
    const cleanKey = typeof key === 'string' ? key.trim() : '';
    if (cleanKey && allowed === true) {
      result[cleanKey] = true;
    }
  }
  return result;
}

function parseWishlistEditPermissionsJson(rawJson) {
  const result = Object.create(null);
  if (typeof rawJson !== 'string' || !rawJson.trim()) return result;

  let parsed;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return result;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return result;

  for (const [key, allowed] of Object.entries(parsed)) {
    const cleanKey = typeof key === 'string' ? key.trim() : '';
    if (cleanKey && typeof allowed === 'boolean') {
      result[cleanKey] = allowed;
    }
  }
  return result;
}

/**
 * Resolve effective wishlist editing permission for a specific participant.
 * Falls back to the global default (`settings.allowWishlistEdits !== false`)
 * when no per-participant override is stored.
 * @param {object|null|undefined} settings
 * @param {string|null|undefined} nameOrKey
 * @returns {boolean}
 */
function resolveParticipantWishlistEditAccess(settings, nameOrKey) {
  const defaultAllowed = settings?.allowWishlistEdits !== false;
  const key = normalizeNameKey(nameOrKey);
  const overrides = settings?.wishlistEditPermissions;
  if (key && overrides && typeof overrides === 'object' && typeof overrides[key] === 'boolean') {
    return overrides[key];
  }
  return defaultAllowed;
}

const CHAT_MESSAGE_BASE_SELECT = `
  SELECT m.id, m.participant_id, m.body, m.is_anonymous, m.reply_to_id, m.created_at,
         p.name AS author_name,
         r.body AS reply_body, r.is_anonymous AS reply_is_anonymous, rp.name AS reply_author_name
  FROM chat_messages m
  JOIN participants p ON p.id = m.participant_id
  LEFT JOIN chat_messages r ON r.id = m.reply_to_id
  LEFT JOIN participants rp ON rp.id = r.participant_id
`;

function mapChatMessageRow(row) {
  if (!row) return null;
  const replyBody = typeof row.reply_body === 'string' ? row.reply_body : '';
  const replySnippet =
    replyBody.length > 90 ? `${replyBody.slice(0, 87).trimEnd()}...` : replyBody;
  return {
    id: row.id,
    participantId: row.participant_id,
    body: row.body,
    anonymous: row.is_anonymous === 1 || row.is_anonymous === true,
    createdAt: row.created_at,
    authorName: row.author_name || '',
    replyTo:
      row.reply_to_id && replyBody
        ? {
            id: row.reply_to_id,
            anonymous: row.reply_is_anonymous === 1 || row.reply_is_anonymous === true,
            authorName: row.reply_author_name || '',
            bodySnippet: replySnippet
          }
        : null
  };
}

module.exports = {
  ConflictError,
  assertValidDrawStorage,
  normalizeItemImages,
  parseAvatarsJson,
  parseAvatarPermissionsJson,
  parseWishlistEditPermissionsJson,
  resolveParticipantWishlistEditAccess,
  extractMediaIdFromUrl,
  collectOrphanedAvatarMediaIds,
  CHAT_MESSAGE_BASE_SELECT,
  mapParticipantRow,
  mapTelegramStatusRow,
  mapChatMessageRow,
  mapWishlistItemRow,
  mapExclusionRow,
  mapSessionRow
};
