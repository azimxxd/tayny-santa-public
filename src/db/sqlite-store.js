const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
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

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS participants (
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
);

CREATE TABLE IF NOT EXISTS wishlist_items (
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
);

CREATE TABLE IF NOT EXISTS media (
  id TEXT PRIMARY KEY,
  participant_id TEXT REFERENCES participants(id) ON DELETE CASCADE,
  mime_type TEXT NOT NULL,
  data BLOB NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS exclusions (
  id TEXT PRIMARY KEY,
  giver_id TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  receiver_id TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  UNIQUE(giver_id, receiver_id)
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  participant_id TEXT REFERENCES participants(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  participant_id TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  is_anonymous INTEGER NOT NULL DEFAULT 0,
  reply_to_id TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_wishlist_participant ON wishlist_items(participant_id);
CREATE INDEX IF NOT EXISTS idx_media_participant ON media(participant_id);
CREATE INDEX IF NOT EXISTS idx_chat_messages_created ON chat_messages(created_at ASC, id ASC);
`;

const DEFAULT_SETTINGS = Object.freeze({
  title: 'Тайный Санта',
  budget: '',
  eventDate: '',
  description: '',
  adminPinHash: '',
  adminPath: '',
  drawnAt: null,
  allowRegistration: true,
  roster: null,
  avatars: {}
});

/**
 * SQLite-backed repository using built-in node:sqlite.
 */
class SqliteStore {
  constructor(sqlitePath) {
    this.sqlitePath = sqlitePath;
    this.db = null;
  }

  async init() {
    fs.mkdirSync(path.dirname(this.sqlitePath), { recursive: true });
    this.db = new DatabaseSync(this.sqlitePath);
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec(SCHEMA_SQL);
    const cols = this.db.prepare('PRAGMA table_info(wishlist_items)').all();
    if (!cols.some((col) => col.name === 'images_json')) {
      this.db.exec("ALTER TABLE wishlist_items ADD COLUMN images_json TEXT NOT NULL DEFAULT '[]';");
    }

    const pCols = new Set(this.db.prepare('PRAGMA table_info(participants)').all().map((c) => c.name));
    const tgColumns = [
      ['telegram_chat_id', 'TEXT'],
      ['telegram_user_id', 'TEXT'],
      ['telegram_username', "TEXT NOT NULL DEFAULT ''"],
      ['telegram_enabled', 'INTEGER NOT NULL DEFAULT 1'],
      ['telegram_style', "TEXT NOT NULL DEFAULT 'classic'"],
      ['telegram_linked_at', 'TEXT'],
      ['telegram_pending_username', "TEXT NOT NULL DEFAULT ''"],
      ['telegram_link_token', "TEXT NOT NULL DEFAULT ''"],
      ['telegram_link_expires_at', 'TEXT']
    ];
    for (const [colName, colDef] of tgColumns) {
      if (!pCols.has(colName)) {
        this.db.exec(`ALTER TABLE participants ADD COLUMN ${colName} ${colDef};`);
      }
    }
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_participants_recipient ON participants(recipient_id);
      CREATE INDEX IF NOT EXISTS idx_participants_tg_chat ON participants(telegram_chat_id);
      CREATE INDEX IF NOT EXISTS idx_participants_tg_token ON participants(telegram_link_token);
    `);

    const mediaCols = this.db.prepare('PRAGMA table_info(media)').all();
    const pidCol = mediaCols.find((col) => col.name === 'participant_id');
    if (pidCol && pidCol.notnull === 1) {
      this.#inTransaction(() => {
        this.db.exec(`
          CREATE TABLE media_new (
            id TEXT PRIMARY KEY,
            participant_id TEXT REFERENCES participants(id) ON DELETE CASCADE,
            mime_type TEXT NOT NULL,
            data BLOB NOT NULL,
            created_at TEXT NOT NULL
          );
          INSERT INTO media_new (id, participant_id, mime_type, data, created_at)
          SELECT id, participant_id, mime_type, data, created_at FROM media;
          DROP TABLE media;
          ALTER TABLE media_new RENAME TO media;
          CREATE INDEX IF NOT EXISTS idx_media_participant ON media(participant_id);
        `);
      });
    }
  }

  async close() {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  #inTransaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  async getSettings() {
    const rows = this.db.prepare('SELECT key, value FROM settings').all();
    const map = Object.create(null);
    for (const row of rows) {
      map[row.key] = row.value;
    }
    let roster = DEFAULT_SETTINGS.roster;
    if (map.roster_json) {
      try {
        const parsed = JSON.parse(map.roster_json);
        if (Array.isArray(parsed)) roster = parsed;
      } catch {
        roster = DEFAULT_SETTINGS.roster;
      }
    }

    return {
      title: map.title || DEFAULT_SETTINGS.title,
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

    this.#inTransaction(() => {
      const stmt = this.db.prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      );
      for (const [k, v] of entries) {
        stmt.run(k, v);
      }
    });
    return this.getSettings();
  }

  async listParticipantsPublic() {
    const participants = this.db
      .prepare(
        `SELECT p.id, p.name, p.about, p.wishlist_updated_at, p.created_at,
                COUNT(w.id) AS wish_count
         FROM participants p
         LEFT JOIN wishlist_items w ON w.participant_id = p.id
         GROUP BY p.id
         ORDER BY p.name ASC`
      )
      .all();

    const imageRows = this.db
      .prepare(
        `SELECT participant_id, image_url
         FROM wishlist_items
         WHERE length(trim(image_url)) > 0
         ORDER BY sort_order ASC, created_at ASC`
      )
      .all();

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
    const rows = this.db
      .prepare(
        `SELECT p.id, p.name, p.recipient_id, p.revealed_at, p.created_at,
                COUNT(w.id) AS wish_count
         FROM participants p
         LEFT JOIN wishlist_items w ON w.participant_id = p.id
         GROUP BY p.id
         ORDER BY p.name ASC`
      )
      .all();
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
    const row = this.db.prepare('SELECT * FROM participants WHERE id = ?').get(id);
    return mapParticipantRow(row);
  }

  async getParticipantByName(nameNorm) {
    const row = this.db
      .prepare('SELECT * FROM participants WHERE name_norm = ?')
      .get(nameNorm);
    return mapParticipantRow(row);
  }

  async createParticipant({ name, nameNorm, accessCodeHash }) {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    try {
      this.db
        .prepare(
          `INSERT INTO participants (id, name, name_norm, access_code_hash, about, created_at)
           VALUES (?, ?, ?, ?, '', ?)`
        )
        .run(id, name, nameNorm, accessCodeHash, now);
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) {
        throw new ConflictError(
          `Имя «${name}» уже занято. Если это вы — войдите по коду доступа, или добавьте фамилию.`
        );
      }
      throw err;
    }
    return this.getParticipantById(id);
  }

  async updateParticipantAccessCode(participantId, accessCodeHash) {
    this.#inTransaction(() => {
      this.db
        .prepare('UPDATE participants SET access_code_hash = ? WHERE id = ?')
        .run(accessCodeHash, participantId);
      this.db.prepare('DELETE FROM sessions WHERE participant_id = ?').run(participantId);
    });
  }

  async updateParticipantAbout(participantId, about) {
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE participants SET about = ?, wishlist_updated_at = ? WHERE id = ?')
      .run(about, now, participantId);
    return this.getParticipantById(participantId);
  }

  async removeParticipant(participantId) {
    const res = this.db.prepare('DELETE FROM participants WHERE id = ?').run(participantId);
    return res.changes > 0;
  }

  async listWishlistItems(participantId) {
    const rows = this.db
      .prepare(
        `SELECT * FROM wishlist_items
         WHERE participant_id = ?
         ORDER BY sort_order ASC, created_at ASC`
      )
      .all(participantId);
    return rows.map(mapWishlistItemRow);
  }

  async addWishlistItem({ participantId, title, description, url, imageUrl, images }) {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const { primaryImage, imagesJson } = normalizeItemImages(imageUrl, images);
    return this.#inTransaction(() => {
      const maxRow = this.db
        .prepare('SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM wishlist_items WHERE participant_id = ?')
        .get(participantId);
      const nextOrder = Number(maxRow?.max_order || 0) + 1;

      this.db
        .prepare(
          `INSERT INTO wishlist_items (id, participant_id, title, description, url, image_url, images_json, sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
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
        );

      this.db
        .prepare('UPDATE participants SET wishlist_updated_at = ? WHERE id = ?')
        .run(now, participantId);

      const row = this.db.prepare('SELECT * FROM wishlist_items WHERE id = ?').get(id);
      return mapWishlistItemRow(row);
    });
  }

  async updateWishlistItem({ participantId, itemId, title, description, url, imageUrl, images }) {
    const now = new Date().toISOString();
    const { primaryImage, imagesJson } = normalizeItemImages(imageUrl, images);
    return this.#inTransaction(() => {
      const res = this.db
        .prepare(
          `UPDATE wishlist_items
           SET title = ?, description = ?, url = ?, image_url = ?, images_json = ?, updated_at = ?
           WHERE id = ? AND participant_id = ?`
        )
        .run(title, description || '', url || '', primaryImage, imagesJson, now, itemId, participantId);
      if (res.changes === 0) return null;

      this.db
        .prepare('UPDATE participants SET wishlist_updated_at = ? WHERE id = ?')
        .run(now, participantId);

      const row = this.db.prepare('SELECT * FROM wishlist_items WHERE id = ?').get(itemId);
      return mapWishlistItemRow(row);
    });
  }

  async deleteWishlistItem({ participantId, itemId }) {
    const now = new Date().toISOString();
    return this.#inTransaction(() => {
      const res = this.db
        .prepare('DELETE FROM wishlist_items WHERE id = ? AND participant_id = ?')
        .run(itemId, participantId);
      if (res.changes === 0) return false;

      this.db
        .prepare('UPDATE participants SET wishlist_updated_at = ? WHERE id = ?')
        .run(now, participantId);
      return true;
    });
  }

  async saveMedia({ participantId = null, mimeType, buffer }) {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare('INSERT INTO media (id, participant_id, mime_type, data, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, participantId || null, mimeType, buffer, now);
    return { id, mimeType };
  }

  async deleteMedia(id) {
    if (!id) return false;
    const res = this.db.prepare('DELETE FROM media WHERE id = ?').run(id);
    return res.changes > 0;
  }

  async getMediaMeta(id) {
    if (!id) return null;
    const row = this.db.prepare('SELECT id, participant_id FROM media WHERE id = ?').get(id);
    if (!row) return null;
    return {
      id: row.id,
      participantId: row.participant_id || null
    };
  }

  async getMedia(id) {
    const row = this.db.prepare('SELECT id, mime_type, data FROM media WHERE id = ?').get(id);
    if (!row) return null;
    return {
      id: row.id,
      mimeType: row.mime_type,
      buffer: Buffer.from(row.data)
    };
  }

  async listExclusions() {
    const rows = this.db
      .prepare(
        `SELECT e.id, e.giver_id, e.receiver_id,
                g.name AS giver_name, r.name AS receiver_name
         FROM exclusions e
         JOIN participants g ON g.id = e.giver_id
         JOIN participants r ON r.id = e.receiver_id
         ORDER BY e.created_at ASC`
      )
      .all();
    return rows.map(mapExclusionRow);
  }

  async addExclusion({ giverId, receiverId }) {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO exclusions (id, giver_id, receiver_id, created_at)
         VALUES (?, ?, ?, ?)`
      )
      .run(id, giverId, receiverId, now);
  }

  async removeExclusion(exclusionId) {
    const res = this.db.prepare('DELETE FROM exclusions WHERE id = ?').run(exclusionId);
    return res.changes > 0;
  }

  async saveDrawResults(pairs, drawnAt) {
    this.#inTransaction(() => {
      const existingRows = this.db.prepare('SELECT id FROM participants').all();
      assertValidDrawStorage(pairs, existingRows.map((row) => row.id));

      const updateStmt = this.db.prepare(
        'UPDATE participants SET recipient_id = ?, revealed_at = NULL WHERE id = ?'
      );
      for (const pair of pairs) {
        updateStmt.run(pair.receiverId, pair.giverId);
      }
      this.db
        .prepare(
          `INSERT INTO settings (key, value) VALUES ('drawn_at', ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`
        )
        .run(drawnAt);
      this.db
        .prepare(
          `INSERT INTO settings (key, value) VALUES ('allow_registration', '0')
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`
        )
        .run();
    });
  }

  async resetDraw() {
    this.#inTransaction(() => {
      this.db.prepare('UPDATE participants SET recipient_id = NULL, revealed_at = NULL').run();
      this.db.prepare("DELETE FROM settings WHERE key = 'drawn_at'").run();
      this.db
        .prepare(
          `INSERT INTO settings (key, value) VALUES ('allow_registration', '1')
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`
        )
        .run();
    });
  }

  async setRecipient(giverId, recipientId) {
    const res = this.db
      .prepare('UPDATE participants SET recipient_id = ?, revealed_at = NULL WHERE id = ?')
      .run(recipientId || null, giverId);
    return res.changes > 0;
  }

  async markRevealed(participantId, revealedAt) {
    this.db
      .prepare('UPDATE participants SET revealed_at = COALESCE(revealed_at, ?) WHERE id = ?')
      .run(revealedAt, participantId);
  }

  async createSession({ tokenHash, participantId, role, expiresAt }) {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO sessions (token_hash, participant_id, role, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(tokenHash, participantId || null, role, now, expiresAt);
  }

  async getSessionByTokenHash(tokenHash) {
    const row = this.db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(tokenHash);
    if (!row) return null;
    if (row.expires_at <= new Date().toISOString()) {
      this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
      return null;
    }
    return mapSessionRow(row);
  }

  async revokeSession(tokenHash) {
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
  }

  async getSettingValue(key) {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? row.value : null;
  }

  async setSettingValue(key, value) {
    this.db
      .prepare(
        `INSERT INTO settings (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      )
      .run(key, String(value));
  }

  async getParticipantByTelegramChatId(chatId) {
    if (!chatId) return null;
    const row = this.db
      .prepare('SELECT * FROM participants WHERE telegram_chat_id = ? LIMIT 1')
      .get(String(chatId));
    return mapParticipantRow(row);
  }

  async getParticipantByTelegramLinkToken(token) {
    if (!token) return null;
    const row = this.db
      .prepare('SELECT * FROM participants WHERE telegram_link_token = ? LIMIT 1')
      .get(String(token));
    return mapParticipantRow(row);
  }

  async findSantaForRecipient(recipientId) {
    if (!recipientId) return null;
    const row = this.db
      .prepare('SELECT * FROM participants WHERE recipient_id = ? LIMIT 1')
      .get(String(recipientId));
    return mapParticipantRow(row);
  }

  async saveTelegramLinkRequest({ participantId, username, token, expiresAt }) {
    this.db
      .prepare(
        `UPDATE participants
         SET telegram_pending_username = ?,
             telegram_link_token = ?,
             telegram_link_expires_at = ?
         WHERE id = ?`
      )
      .run(username, token, expiresAt, participantId);
    return this.getParticipantById(participantId);
  }

  async completeTelegramLink({ participantId, chatId, userId, username, linkedAt }) {
    const cid = String(chatId);
    const uid = String(userId || chatId);
    return this.#inTransaction(() => {
      const conflict = this.db
        .prepare('SELECT id FROM participants WHERE telegram_chat_id = ? AND id <> ? LIMIT 1')
        .get(cid, participantId);
      if (conflict) {
        return { ok: false, reason: 'already_linked_other' };
      }

      this.db
        .prepare(
          `UPDATE participants
           SET telegram_chat_id = ?,
               telegram_user_id = ?,
               telegram_username = ?,
               telegram_enabled = 1,
               telegram_style = COALESCE(NULLIF(telegram_style, ''), 'classic'),
               telegram_linked_at = COALESCE(telegram_linked_at, ?),
               telegram_pending_username = '',
               telegram_link_token = '',
               telegram_link_expires_at = NULL
           WHERE id = ?`
        )
        .run(cid, uid, username, linkedAt, participantId);

      const updated = this.db.prepare('SELECT * FROM participants WHERE id = ?').get(participantId);
      return { ok: true, participant: mapParticipantRow(updated) };
    });
  }

  async updateTelegramPreferences({ participantId, enabled, style }) {
    const current = await this.getParticipantById(participantId);
    if (!current || !current.telegramChatId) return null;

    const nextEnabled = enabled !== undefined ? (enabled ? 1 : 0) : current.telegramEnabled ? 1 : 0;
    const nextStyle = style !== undefined ? style : current.telegramStyle || 'classic';
    this.db
      .prepare('UPDATE participants SET telegram_enabled = ?, telegram_style = ? WHERE id = ?')
      .run(nextEnabled, nextStyle, participantId);
    return this.getParticipantById(participantId);
  }

  async unlinkTelegram(participantId) {
    this.db
      .prepare(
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
         WHERE id = ?`
      )
      .run(participantId);
    return this.getParticipantById(participantId);
  }

  async listTelegramStatuses() {
    const nowIso = new Date().toISOString();
    const rows = this.db
      .prepare(
        `SELECT id, name, telegram_chat_id, telegram_username, telegram_enabled,
                telegram_style, telegram_linked_at, telegram_pending_username, telegram_link_expires_at
         FROM participants
         ORDER BY name ASC`
      )
      .all();
    return rows.map((row) => mapTelegramStatusRow(row, nowIso));
  }

  async listChatMessages({ after = '', afterId = '', limit = 300 } = {}) {
    const safeLimit = Math.max(1, Math.min(500, Number.parseInt(limit, 10) || 300));
    const cleanAfter = typeof after === 'string' ? after.trim() : '';
    const cleanAfterId = typeof afterId === 'string' ? afterId.trim() : '';
    if (cleanAfter) {
      const sql = cleanAfterId
        ? `${CHAT_MESSAGE_BASE_SELECT}
           WHERE (m.created_at > ? OR (m.created_at = ? AND m.id <> ?))
           ORDER BY m.created_at ASC, m.id ASC
           LIMIT ?`
        : `${CHAT_MESSAGE_BASE_SELECT}
           WHERE m.created_at > ?
           ORDER BY m.created_at ASC, m.id ASC
           LIMIT ?`;
      const params = cleanAfterId
        ? [cleanAfter, cleanAfter, cleanAfterId, safeLimit]
        : [cleanAfter, safeLimit];
      const rows = this.db.prepare(sql).all(...params);
      return rows.map(mapChatMessageRow);
    }
    const rows = this.db
      .prepare(
        `${CHAT_MESSAGE_BASE_SELECT}
         ORDER BY m.created_at DESC, m.id DESC
         LIMIT ?`
      )
      .all(safeLimit);
    return rows.reverse().map(mapChatMessageRow);
  }

  async addChatMessage({ participantId, body, anonymous = false, replyToId = '' }) {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    return this.#inTransaction(() => {
      let safeReplyToId = null;
      if (replyToId) {
        const ref = this.db.prepare('SELECT id FROM chat_messages WHERE id = ? LIMIT 1').get(replyToId);
        if (ref) safeReplyToId = ref.id;
      }

      this.db
        .prepare(
          `INSERT INTO chat_messages (id, participant_id, body, is_anonymous, reply_to_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(id, participantId, body, anonymous ? 1 : 0, safeReplyToId, now);

      const row = this.db.prepare(`${CHAT_MESSAGE_BASE_SELECT} WHERE m.id = ?`).get(id);
      return mapChatMessageRow(row);
    });
  }
}

module.exports = { SqliteStore };
