const crypto = require('node:crypto');
const { Pool } = require('pg');
const {
  ConflictError,
  assertValidDrawStorage,
  normalizeItemImages,
  parseAvatarsJson,
  parseAvatarPermissionsJson,
  parseWishlistEditPermissionsJson,
  CHAT_MESSAGE_BASE_SELECT,
  mapParticipantRow,
  mapTelegramStatusRow,
  mapChatMessageRow,
  mapWishlistItemRow,
  mapExclusionRow,
  mapSessionRow
} = require('./helpers');

const SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS participants (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    name_norm TEXT NOT NULL UNIQUE,
    access_code_hash TEXT NOT NULL,
    about TEXT NOT NULL DEFAULT '',
    recipient_id TEXT REFERENCES participants(id) ON DELETE SET NULL,
    revealed_at TEXT,
    wishlist_updated_at TEXT,
    telegram_chat_id TEXT,
    telegram_user_id TEXT,
    telegram_username TEXT NOT NULL DEFAULT '',
    telegram_enabled INTEGER NOT NULL DEFAULT 1,
    telegram_style TEXT NOT NULL DEFAULT 'classic',
    telegram_linked_at TEXT,
    telegram_pending_username TEXT NOT NULL DEFAULT '',
    telegram_link_token TEXT NOT NULL DEFAULT '',
    telegram_link_expires_at TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS wishlist_items (
    id TEXT PRIMARY KEY,
    participant_id TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    url TEXT NOT NULL DEFAULT '',
    image_url TEXT NOT NULL DEFAULT '',
    images_json TEXT NOT NULL DEFAULT '[]',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS media (
    id TEXT PRIMARY KEY,
    participant_id TEXT REFERENCES participants(id) ON DELETE CASCADE,
    mime_type TEXT NOT NULL,
    data BYTEA NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS exclusions (
    id TEXT PRIMARY KEY,
    giver_id TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
    receiver_id TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    UNIQUE(giver_id, receiver_id)
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    participant_id TEXT REFERENCES participants(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS chat_messages (
    id TEXT PRIMARY KEY,
    participant_id TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    is_anonymous INTEGER NOT NULL DEFAULT 0,
    reply_to_id TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_wishlist_participant ON wishlist_items(participant_id)`,
  `CREATE INDEX IF NOT EXISTS idx_media_participant ON media(participant_id)`,
  `CREATE INDEX IF NOT EXISTS idx_chat_messages_created ON chat_messages(created_at ASC, id ASC)`
];

function normalizePgDatabaseUrl(databaseUrl) {
  if (!databaseUrl || process.env.DB_SSL_INSECURE === '1') return databaseUrl;
  try {
    const parsed = new URL(databaseUrl);
    if (/localhost|127\.0\.0\.1/.test(parsed.hostname)) return databaseUrl;
    const sslmode = (parsed.searchParams.get('sslmode') || '').toLowerCase();
    const compat = (parsed.searchParams.get('uselibpqcompat') || '').toLowerCase();
    if ((sslmode === 'require' || sslmode === 'prefer' || sslmode === 'verify-ca') && compat !== 'true') {
      parsed.searchParams.set('sslmode', 'verify-full');
      return parsed.toString();
    }
  } catch {
    // Keep original URL if it cannot be parsed cleanly.
  }
  return databaseUrl;
}

function buildPgSslOption(databaseUrl) {
  if (/localhost|127\.0\.0\.1/.test(databaseUrl)) {
    return false;
  }
  if (process.env.DB_SSL_INSECURE === '1') {
    return { rejectUnauthorized: false };
  }
  return { rejectUnauthorized: true };
}

/**
 * PostgreSQL-backed repository for cloud PaaS hosts with ephemeral filesystems.
 */
class PgStore {
  constructor(databaseUrl, { logger = console } = {}) {
    const normalizedUrl = normalizePgDatabaseUrl(databaseUrl);
    const poolMax = Number.parseInt(process.env.PG_POOL_MAX || '5', 10);
    this.pool = new Pool({
      connectionString: normalizedUrl,
      ssl: buildPgSslOption(normalizedUrl),
      max: Number.isFinite(poolMax) && poolMax > 0 ? poolMax : 5,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 10000
    });
    this.pool.on('error', (err) => {
      logger.warn('[PostgreSQL] Ошибка фонового соединения пула:', err?.message || err);
    });
  }

  async init() {
    const schemaCheck = await this.pool.query(`
      SELECT
        EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = current_schema()
            AND table_name = 'participants'
            AND column_name = 'telegram_link_token'
        ) AS has_tg,
        EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = current_schema()
            AND table_name = 'wishlist_items'
            AND column_name = 'images_json'
        ) AS has_images,
        EXISTS (
          SELECT 1 FROM information_schema.tables
          WHERE table_schema = current_schema()
            AND table_name = 'media'
        ) AS has_media,
        EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = current_schema()
            AND table_name = 'media'
            AND column_name = 'participant_id'
            AND is_nullable = 'YES'
        ) AS media_nullable,
        EXISTS (
          SELECT 1 FROM information_schema.tables
          WHERE table_schema = current_schema()
            AND table_name = 'chat_messages'
        ) AS has_chat
    `);
    const row = schemaCheck.rows[0];
    if (row?.has_tg && row?.has_images && row?.has_media && row?.media_nullable && row?.has_chat) {
      return;
    }

    for (const sql of SCHEMA_STATEMENTS) {
      await this.pool.query(sql);
    }
    await this.pool.query(
      "ALTER TABLE wishlist_items ADD COLUMN IF NOT EXISTS images_json TEXT NOT NULL DEFAULT '[]'"
    );
    const tgMigrations = [
      'ALTER TABLE participants ADD COLUMN IF NOT EXISTS telegram_chat_id TEXT',
      'ALTER TABLE participants ADD COLUMN IF NOT EXISTS telegram_user_id TEXT',
      "ALTER TABLE participants ADD COLUMN IF NOT EXISTS telegram_username TEXT NOT NULL DEFAULT ''",
      'ALTER TABLE participants ADD COLUMN IF NOT EXISTS telegram_enabled INTEGER NOT NULL DEFAULT 1',
      "ALTER TABLE participants ADD COLUMN IF NOT EXISTS telegram_style TEXT NOT NULL DEFAULT 'classic'",
      'ALTER TABLE participants ADD COLUMN IF NOT EXISTS telegram_linked_at TEXT',
      "ALTER TABLE participants ADD COLUMN IF NOT EXISTS telegram_pending_username TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE participants ADD COLUMN IF NOT EXISTS telegram_link_token TEXT NOT NULL DEFAULT ''",
      'ALTER TABLE participants ADD COLUMN IF NOT EXISTS telegram_link_expires_at TEXT',
      'CREATE INDEX IF NOT EXISTS idx_participants_recipient ON participants(recipient_id)',
      'CREATE INDEX IF NOT EXISTS idx_participants_tg_chat ON participants(telegram_chat_id)',
      'CREATE INDEX IF NOT EXISTS idx_participants_tg_token ON participants(telegram_link_token)',
      'ALTER TABLE media ALTER COLUMN participant_id DROP NOT NULL'
    ];
    for (const stmt of tgMigrations) {
      await this.pool.query(stmt);
    }
  }

  async close() {
    await this.pool.end();
  }

  async #inTransaction(fn) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async getSettings() {
    const { rows } = await this.pool.query('SELECT key, value FROM settings');
    const map = Object.create(null);
    for (const row of rows) {
      map[row.key] = row.value;
    }
    let roster = null;
    if (map.roster_json) {
      try {
        const parsed = JSON.parse(map.roster_json);
        if (Array.isArray(parsed)) roster = parsed;
      } catch {
        roster = null;
      }
    }

    return {
      title: map.title || 'Тайный Санта',
      budget: map.budget || '',
      eventDate: map.event_date || '',
      description: map.description || '',
      adminPinHash: map.admin_pin_hash || '',
      adminPath: map.admin_path || '',
      drawnAt: map.drawn_at || null,
      allowRegistration: map.allow_registration !== '0',
      allowWishlistEdits: map.allow_wishlist_edits !== '0',
      roster,
      avatars: parseAvatarsJson(map.avatars_json),
      avatarPermissions: parseAvatarPermissionsJson(map.avatar_permissions_json),
      wishlistEditPermissions: parseWishlistEditPermissionsJson(map.wishlist_edit_permissions_json)
    };
  }

  async updateSettings(patch) {
    const entries = [];
    if (patch.title !== undefined) entries.push(['title', String(patch.title)]);
    if (patch.budget !== undefined) entries.push(['budget', String(patch.budget)]);
    if (patch.eventDate !== undefined) entries.push(['event_date', String(patch.eventDate)]);
    if (patch.description !== undefined) entries.push(['description', String(patch.description)]);
    if (patch.adminPinHash !== undefined) entries.push(['admin_pin_hash', String(patch.adminPinHash)]);
    if (patch.adminPath !== undefined) entries.push(['admin_path', String(patch.adminPath)]);
    if (patch.drawnAt !== undefined) entries.push(['drawn_at', patch.drawnAt || '']);
    if (patch.allowRegistration !== undefined) {
      entries.push(['allow_registration', patch.allowRegistration ? '1' : '0']);
    }
    if (patch.allowWishlistEdits !== undefined) {
      entries.push(['allow_wishlist_edits', patch.allowWishlistEdits ? '1' : '0']);
    }
    if (patch.roster !== undefined) {
      entries.push(['roster_json', Array.isArray(patch.roster) ? JSON.stringify(patch.roster) : '']);
    }
    if (patch.avatars !== undefined) {
      entries.push([
        'avatars_json',
        patch.avatars && typeof patch.avatars === 'object' ? JSON.stringify(patch.avatars) : '{}'
      ]);
    }
    if (patch.avatarPermissions !== undefined) {
      entries.push([
        'avatar_permissions_json',
        patch.avatarPermissions && typeof patch.avatarPermissions === 'object'
          ? JSON.stringify(patch.avatarPermissions)
          : '{}'
      ]);
    }
    if (patch.wishlistEditPermissions !== undefined) {
      entries.push([
        'wishlist_edit_permissions_json',
        patch.wishlistEditPermissions && typeof patch.wishlistEditPermissions === 'object'
          ? JSON.stringify(patch.wishlistEditPermissions)
          : '{}'
      ]);
    }

    await this.#inTransaction(async (client) => {
      for (const [k, v] of entries) {
        await client.query(
          `INSERT INTO settings (key, value) VALUES ($1, $2)
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
          [k, v]
        );
      }
    });
    return this.getSettings();
  }

  async listParticipantsPublic() {
    const { rows: participants } = await this.pool.query(
      `SELECT p.id, p.name, p.about, p.wishlist_updated_at, p.created_at,
              COUNT(w.id) AS wish_count
       FROM participants p
       LEFT JOIN wishlist_items w ON w.participant_id = p.id
       GROUP BY p.id
       ORDER BY p.name ASC`
    );

    const { rows: imageRows } = await this.pool.query(
      `SELECT participant_id, image_url
       FROM wishlist_items
       WHERE length(trim(image_url)) > 0
       ORDER BY sort_order ASC, created_at ASC`
    );

    const previewsByUser = new Map();
    for (const row of imageRows) {
      const list = previewsByUser.get(row.participant_id) || [];
      if (list.length < 3) {
        list.push(row.image_url);
        previewsByUser.set(row.participant_id, list);
      }
    }

    return participants.map((p) => ({
      id: p.id,
      name: p.name,
      aboutFilled: Boolean(p.about && p.about.trim().length > 0),
      wishCount: Number(p.wish_count || 0),
      wishlistUpdatedAt: p.wishlist_updated_at || null,
      previewImages: previewsByUser.get(p.id) || [],
      createdAt: p.created_at
    }));
  }

  async listParticipantsAdmin() {
    const { rows } = await this.pool.query(
      `SELECT p.id, p.name, p.recipient_id, p.revealed_at, p.created_at,
              COUNT(w.id) AS wish_count
       FROM participants p
       LEFT JOIN wishlist_items w ON w.participant_id = p.id
       GROUP BY p.id
       ORDER BY p.name ASC`
    );
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      wishCount: Number(row.wish_count || 0),
      recipientId: row.recipient_id || null,
      revealedAt: row.revealed_at || null,
      createdAt: row.created_at
    }));
  }

  async getParticipantById(id) {
    const { rows } = await this.pool.query('SELECT * FROM participants WHERE id = $1', [id]);
    return mapParticipantRow(rows[0]);
  }

  async getParticipantByName(nameNorm) {
    const { rows } = await this.pool.query('SELECT * FROM participants WHERE name_norm = $1', [
      nameNorm
    ]);
    return mapParticipantRow(rows[0]);
  }

  async createParticipant({ name, nameNorm, accessCodeHash }) {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    try {
      await this.pool.query(
        `INSERT INTO participants (id, name, name_norm, access_code_hash, about, created_at)
         VALUES ($1, $2, $3, $4, '', $5)`,
        [id, name, nameNorm, accessCodeHash, now]
      );
    } catch (err) {
      if (err.code === '23505') {
        throw new ConflictError(
          `Имя «${name}» уже занято. Если это вы — войдите по коду доступа, или добавьте фамилию.`
        );
      }
      throw err;
    }
    return this.getParticipantById(id);
  }

  async updateParticipantAccessCode(participantId, accessCodeHash) {
    await this.#inTransaction(async (client) => {
      await client.query('UPDATE participants SET access_code_hash = $1 WHERE id = $2', [
        accessCodeHash,
        participantId
      ]);
      await client.query('DELETE FROM sessions WHERE participant_id = $1', [participantId]);
    });
  }

  async updateParticipantAbout(participantId, about) {
    const now = new Date().toISOString();
    await this.pool.query(
      'UPDATE participants SET about = $1, wishlist_updated_at = $2 WHERE id = $3',
      [about, now, participantId]
    );
    return this.getParticipantById(participantId);
  }

  async removeParticipant(participantId) {
    const res = await this.pool.query('DELETE FROM participants WHERE id = $1', [participantId]);
    return res.rowCount > 0;
  }

  async listWishlistItems(participantId) {
    const { rows } = await this.pool.query(
      `SELECT * FROM wishlist_items
       WHERE participant_id = $1
       ORDER BY sort_order ASC, created_at ASC`,
      [participantId]
    );
    return rows.map(mapWishlistItemRow);
  }

  async addWishlistItem({ participantId, title, description, url, imageUrl, images }) {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const { primaryImage, imagesJson } = normalizeItemImages(imageUrl, images);
    return this.#inTransaction(async (client) => {
      const maxRes = await client.query(
        'SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM wishlist_items WHERE participant_id = $1',
        [participantId]
      );
      const nextOrder = Number(maxRes.rows[0]?.max_order || 0) + 1;

      await client.query(
        `INSERT INTO wishlist_items (id, participant_id, title, description, url, image_url, images_json, sort_order, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          id,
          participantId,
          title,
          description || '',
          url || '',
          primaryImage,
          imagesJson,
          nextOrder,
          now,
          now
        ]
      );
      await client.query('UPDATE participants SET wishlist_updated_at = $1 WHERE id = $2', [
        now,
        participantId
      ]);
      const { rows } = await client.query('SELECT * FROM wishlist_items WHERE id = $1', [id]);
      return mapWishlistItemRow(rows[0]);
    });
  }

  async updateWishlistItem({ participantId, itemId, title, description, url, imageUrl, images }) {
    const now = new Date().toISOString();
    const { primaryImage, imagesJson } = normalizeItemImages(imageUrl, images);
    return this.#inTransaction(async (client) => {
      const res = await client.query(
        `UPDATE wishlist_items
         SET title = $1, description = $2, url = $3, image_url = $4, images_json = $5, updated_at = $6
         WHERE id = $7 AND participant_id = $8`,
        [title, description || '', url || '', primaryImage, imagesJson, now, itemId, participantId]
      );
      if (res.rowCount === 0) return null;

      await client.query('UPDATE participants SET wishlist_updated_at = $1 WHERE id = $2', [
        now,
        participantId
      ]);
      const { rows } = await client.query('SELECT * FROM wishlist_items WHERE id = $1', [itemId]);
      return mapWishlistItemRow(rows[0]);
    });
  }

  async deleteWishlistItem({ participantId, itemId }) {
    const now = new Date().toISOString();
    return this.#inTransaction(async (client) => {
      const res = await client.query(
        'DELETE FROM wishlist_items WHERE id = $1 AND participant_id = $2',
        [itemId, participantId]
      );
      if (res.rowCount === 0) return false;

      await client.query('UPDATE participants SET wishlist_updated_at = $1 WHERE id = $2', [
        now,
        participantId
      ]);
      return true;
    });
  }

  async saveMedia({ participantId = null, mimeType, buffer }) {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await this.pool.query(
      'INSERT INTO media (id, participant_id, mime_type, data, created_at) VALUES ($1, $2, $3, $4, $5)',
      [id, participantId || null, mimeType, buffer, now]
    );
    return { id, mimeType };
  }

  async deleteMedia(id) {
    if (!id) return false;
    const res = await this.pool.query('DELETE FROM media WHERE id = $1', [id]);
    return res.rowCount > 0;
  }

  async getMediaMeta(id) {
    if (!id) return null;
    const { rows } = await this.pool.query(
      'SELECT id, participant_id FROM media WHERE id = $1',
      [id]
    );
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      participantId: row.participant_id || null
    };
  }

  async getMedia(id) {
    const { rows } = await this.pool.query('SELECT id, mime_type, data FROM media WHERE id = $1', [
      id
    ]);
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      mimeType: row.mime_type,
      buffer: Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data)
    };
  }

  async listExclusions() {
    const { rows } = await this.pool.query(
      `SELECT e.id, e.giver_id, e.receiver_id,
              g.name AS giver_name, r.name AS receiver_name
       FROM exclusions e
       JOIN participants g ON g.id = e.giver_id
       JOIN participants r ON r.id = e.receiver_id
       ORDER BY e.created_at ASC`
    );
    return rows.map(mapExclusionRow);
  }

  async addExclusion({ giverId, receiverId }) {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await this.pool.query(
      `INSERT INTO exclusions (id, giver_id, receiver_id, created_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (giver_id, receiver_id) DO NOTHING`,
      [id, giverId, receiverId, now]
    );
  }

  async removeExclusion(exclusionId) {
    const res = await this.pool.query('DELETE FROM exclusions WHERE id = $1', [exclusionId]);
    return res.rowCount > 0;
  }

  async saveDrawResults(pairs, drawnAt) {
    await this.#inTransaction(async (client) => {
      const existingRes = await client.query('SELECT id FROM participants');
      assertValidDrawStorage(pairs, existingRes.rows.map((row) => row.id));

      for (const pair of pairs) {
        await client.query(
          'UPDATE participants SET recipient_id = $1, revealed_at = NULL WHERE id = $2',
          [pair.receiverId, pair.giverId]
        );
      }
      await client.query(
        `INSERT INTO settings (key, value) VALUES ('drawn_at', $1)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
        [drawnAt]
      );
      await client.query(
        `INSERT INTO settings (key, value) VALUES ('allow_registration', '0')
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`
      );
    });
  }

  async resetDraw() {
    await this.#inTransaction(async (client) => {
      await client.query('UPDATE participants SET recipient_id = NULL, revealed_at = NULL');
      await client.query("DELETE FROM settings WHERE key = 'drawn_at'");
      await client.query(
        `INSERT INTO settings (key, value) VALUES ('allow_registration', '1')
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`
      );
    });
  }

  async setRecipient(giverId, recipientId) {
    const res = await this.pool.query(
      'UPDATE participants SET recipient_id = $1, revealed_at = NULL WHERE id = $2',
      [recipientId || null, giverId]
    );
    return res.rowCount > 0;
  }

  async markRevealed(participantId, revealedAt) {
    await this.pool.query(
      'UPDATE participants SET revealed_at = COALESCE(revealed_at, $1) WHERE id = $2',
      [revealedAt, participantId]
    );
  }

  async createSession({ tokenHash, participantId, role, expiresAt }) {
    const now = new Date().toISOString();
    await this.pool.query(
      `INSERT INTO sessions (token_hash, participant_id, role, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [tokenHash, participantId || null, role, now, expiresAt]
    );
  }

  async getSessionByTokenHash(tokenHash) {
    const { rows } = await this.pool.query('SELECT * FROM sessions WHERE token_hash = $1', [
      tokenHash
    ]);
    const row = rows[0];
    if (!row) return null;
    if (row.expires_at <= new Date().toISOString()) {
      await this.pool.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);
      return null;
    }
    return mapSessionRow(row);
  }

  async revokeSession(tokenHash) {
    await this.pool.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);
  }

  async getSettingValue(key) {
    const { rows } = await this.pool.query('SELECT value FROM settings WHERE key = $1', [key]);
    return rows[0] ? rows[0].value : null;
  }

  async setSettingValue(key, value) {
    await this.pool.query(
      `INSERT INTO settings (key, value) VALUES ($1, $2)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [key, String(value)]
    );
  }

  async getParticipantByTelegramChatId(chatId) {
    if (!chatId) return null;
    const { rows } = await this.pool.query(
      'SELECT * FROM participants WHERE telegram_chat_id = $1 LIMIT 1',
      [String(chatId)]
    );
    return mapParticipantRow(rows[0]);
  }

  async getParticipantByTelegramLinkToken(token) {
    if (!token) return null;
    const { rows } = await this.pool.query(
      'SELECT * FROM participants WHERE telegram_link_token = $1 LIMIT 1',
      [String(token)]
    );
    return mapParticipantRow(rows[0]);
  }

  async findSantaForRecipient(recipientId) {
    if (!recipientId) return null;
    const { rows } = await this.pool.query(
      'SELECT * FROM participants WHERE recipient_id = $1 LIMIT 1',
      [String(recipientId)]
    );
    return mapParticipantRow(rows[0]);
  }

  async saveTelegramLinkRequest({ participantId, username, token, expiresAt }) {
    await this.pool.query(
      `UPDATE participants
       SET telegram_pending_username = $1,
           telegram_link_token = $2,
           telegram_link_expires_at = $3
       WHERE id = $4`,
      [username, token, expiresAt, participantId]
    );
    return this.getParticipantById(participantId);
  }

  async completeTelegramLink({ participantId, chatId, userId, username, linkedAt }) {
    const cid = String(chatId);
    const uid = String(userId || chatId);
    return this.#inTransaction(async (client) => {
      const conflict = await client.query(
        'SELECT id FROM participants WHERE telegram_chat_id = $1 AND id <> $2 LIMIT 1',
        [cid, participantId]
      );
      if (conflict.rowCount > 0) {
        return { ok: false, reason: 'already_linked_other' };
      }

      await client.query(
        `UPDATE participants
         SET telegram_chat_id = $1,
             telegram_user_id = $2,
             telegram_username = $3,
             telegram_enabled = 1,
             telegram_style = COALESCE(NULLIF(telegram_style, ''), 'classic'),
             telegram_linked_at = COALESCE(telegram_linked_at, $4),
             telegram_pending_username = '',
             telegram_link_token = '',
             telegram_link_expires_at = NULL
         WHERE id = $5`,
        [cid, uid, username, linkedAt, participantId]
      );

      const { rows } = await client.query('SELECT * FROM participants WHERE id = $1', [participantId]);
      return { ok: true, participant: mapParticipantRow(rows[0]) };
    });
  }

  async updateTelegramPreferences({ participantId, enabled, style }) {
    const current = await this.getParticipantById(participantId);
    if (!current || !current.telegramChatId) return null;

    const nextEnabled = enabled !== undefined ? (enabled ? 1 : 0) : current.telegramEnabled ? 1 : 0;
    const nextStyle = style !== undefined ? style : current.telegramStyle || 'classic';
    await this.pool.query(
      'UPDATE participants SET telegram_enabled = $1, telegram_style = $2 WHERE id = $3',
      [nextEnabled, nextStyle, participantId]
    );
    return this.getParticipantById(participantId);
  }

  async unlinkTelegram(participantId) {
    await this.pool.query(
      `UPDATE participants
       SET telegram_chat_id = NULL,
           telegram_user_id = NULL,
           telegram_username = '',
           telegram_enabled = 1,
           telegram_style = 'classic',
           telegram_linked_at = NULL,
           telegram_pending_username = '',
           telegram_link_token = '',
           telegram_link_expires_at = NULL
       WHERE id = $1`,
      [participantId]
    );
    return this.getParticipantById(participantId);
  }

  async listTelegramStatuses() {
    const nowIso = new Date().toISOString();
    const { rows } = await this.pool.query(
      `SELECT id, name, telegram_chat_id, telegram_username, telegram_enabled,
              telegram_style, telegram_linked_at, telegram_pending_username, telegram_link_expires_at
       FROM participants
       ORDER BY name ASC`
    );
    return rows.map((row) => mapTelegramStatusRow(row, nowIso));
  }

  async listChatMessages({ after = '', afterId = '', limit = 300 } = {}) {
    const safeLimit = Math.max(1, Math.min(500, Number.parseInt(limit, 10) || 300));
    const cleanAfter = typeof after === 'string' ? after.trim() : '';
    const cleanAfterId = typeof afterId === 'string' ? afterId.trim() : '';
    if (cleanAfter) {
      const sql = cleanAfterId
        ? `${CHAT_MESSAGE_BASE_SELECT}
           WHERE (m.created_at > $1 OR (m.created_at = $1 AND m.id <> $2))
           ORDER BY m.created_at ASC, m.id ASC
           LIMIT $3`
        : `${CHAT_MESSAGE_BASE_SELECT}
           WHERE m.created_at > $1
           ORDER BY m.created_at ASC, m.id ASC
           LIMIT $2`;
      const params = cleanAfterId ? [cleanAfter, cleanAfterId, safeLimit] : [cleanAfter, safeLimit];
      const { rows } = await this.pool.query(sql, params);
      return rows.map(mapChatMessageRow);
    }
    const { rows } = await this.pool.query(
      `${CHAT_MESSAGE_BASE_SELECT}
       ORDER BY m.created_at DESC, m.id DESC
       LIMIT $1`,
      [safeLimit]
    );
    return rows.reverse().map(mapChatMessageRow);
  }

  async addChatMessage({ participantId, body, anonymous = false, replyToId = '' }) {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    return this.#inTransaction(async (client) => {
      let safeReplyToId = null;
      if (replyToId) {
        const ref = await client.query('SELECT id FROM chat_messages WHERE id = $1 LIMIT 1', [
          replyToId
        ]);
        if (ref.rowCount > 0) safeReplyToId = ref.rows[0].id;
      }

      await client.query(
        `INSERT INTO chat_messages (id, participant_id, body, is_anonymous, reply_to_id, created_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [id, participantId, body, anonymous ? 1 : 0, safeReplyToId, now]
      );

      const { rows } = await client.query(`${CHAT_MESSAGE_BASE_SELECT} WHERE m.id = $1`, [id]);
      return mapChatMessageRow(rows[0]);
    });
  }
}

module.exports = { PgStore, normalizePgDatabaseUrl };
