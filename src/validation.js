/**
 * Pure validation, sanitization, and image magic-byte inspection helpers.
 */

function fail(message) {
  return { ok: false, error: message };
}

function succeed(value) {
  return { ok: true, value };
}

function collapseSpaces(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function validateParticipantName(name) {
  const cleaned = collapseSpaces(name);
  if (cleaned.length < 2 || cleaned.length > 50) {
    return fail('Имя должно быть от 2 до 50 символов.');
  }
  return succeed(cleaned);
}

function normalizeNameKey(name) {
  return collapseSpaces(name).toLowerCase().replace(/ё/g, 'е');
}

const RESERVED_ADMIN_SLUGS = new Set([
  'admin',
  'administrator',
  'admin-panel',
  'adminpanel',
  'organizer',
  'moderator',
  'manage',
  'dashboard',
  'secret-admin'
]);

function normalizeAdminSlug(rawSlug) {
  return String(rawSlug ?? '')
    .trim()
    .replace(/^\/+|\/+$/g, '');
}

function validateAdminSlug(rawSlug) {
  const cleaned = normalizeAdminSlug(rawSlug);
  if (!/^[A-Za-z0-9_-]{12,64}$/.test(cleaned)) {
    return fail('Секретный путь панели должен содержать от 12 до 64 латинских букв, цифр, «-» или «_».');
  }
  if (RESERVED_ADMIN_SLUGS.has(cleaned.toLowerCase()) || cleaned.toLowerCase().startsWith('admin')) {
    return fail('Выберите неочевидный адрес панели (без простых названий вроде admin).');
  }
  return succeed(cleaned);
}

function validateAdminPasscode(passcode) {
  const cleaned = String(passcode ?? '').trim();
  if (cleaned.length < 10 || cleaned.length > 128) {
    return fail('Пароль организатора должен быть от 10 до 128 символов.');
  }
  if (/\s/.test(cleaned)) {
    return fail('Пароль организатора не должен содержать пробелы.');
  }
  const hasLower = /[a-zа-яё]/.test(cleaned);
  const hasUpper = /[A-ZА-ЯЁ]/.test(cleaned);
  const hasDigit = /\d/.test(cleaned);
  const hasSymbol = /[^a-zA-Zа-яА-ЯёЁ0-9\s]/.test(cleaned);
  if (!hasLower || !hasUpper || !hasDigit || !hasSymbol) {
    return fail(
      'Пароль слишком простой: нужны строчные и заглавные буквы, цифры и спецсимвол (например, !@#$_-).'
    );
  }
  return succeed(cleaned);
}

function validateAccessCode(code) {
  const cleaned = collapseSpaces(code);
  if (!cleaned || /\s/.test(cleaned)) {
    return fail('Некорректный код доступа.');
  }
  if (/^[A-Za-z0-9]{4,16}$/.test(cleaned)) {
    return succeed(cleaned.toUpperCase());
  }
  if (/^[A-Za-z0-9._-]{4,32}$/.test(cleaned)) {
    return succeed(cleaned);
  }
  return fail('Некорректный код доступа.');
}

function sanitizeHttpUrl(rawUrl) {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed) return succeed('');
  if (trimmed.length > 1000) {
    return fail('Ссылка слишком длинная (максимум 1000 символов).');
  }

  const hasExplicitScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed);
  const candidate = hasExplicitScheme ? trimmed : `https://${trimmed}`;

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return fail('Разрешены только обычные ссылки (http или https).');
    }
    if (!parsed.hostname || !parsed.hostname.includes('.')) {
      return fail('Укажите корректную ссылку.');
    }
    return succeed(parsed.toString());
  } catch {
    return fail('Некорректная ссылка.');
  }
}

function sanitizeImageUrl(rawUrl) {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed) return succeed('');

  if (/^\/api\/media\/[0-9a-f-]{36}$/i.test(trimmed)) {
    return succeed(trimmed);
  }
  return sanitizeHttpUrl(trimmed);
}

function validateWishlistItem(body = {}) {
  const title = collapseSpaces(body.title);
  if (title.length < 1 || title.length > 140) {
    return fail('Название товара должно быть от 1 до 140 символов.');
  }

  const url = sanitizeHttpUrl(body.url);
  if (!url.ok) return fail(`Ссылка на товар: ${url.error}`);

  if (body.images !== undefined && !Array.isArray(body.images)) {
    return fail('Фото: список изображений должен быть массивом.');
  }

  const rawImages = Array.isArray(body.images) ? [...body.images] : [];
  if (body.imageUrl !== undefined && body.imageUrl !== null) {
    rawImages.push(body.imageUrl);
  }

  const images = [];
  const seenImages = new Set();
  for (const rawEntry of rawImages) {
    if (typeof rawEntry !== 'string') {
      return fail('Фото: каждая ссылка или файл должны быть строкой.');
    }
    const sanitized = sanitizeImageUrl(rawEntry);
    if (!sanitized.ok) return fail(`Фото: ${sanitized.error}`);
    if (!sanitized.value || seenImages.has(sanitized.value)) continue;
    seenImages.add(sanitized.value);
    images.push(sanitized.value);
    if (images.length > 8) {
      return fail('Фото: можно добавить не более 8 изображений.');
    }
  }

  const description = String(body.description ?? '').trim().slice(0, 800);

  return succeed({
    title,
    url: url.value,
    imageUrl: images[0] || '',
    images,
    description
  });
}

function validateAboutNote(about) {
  const cleaned = String(about ?? '').trim();
  if (cleaned.length > 600) {
    return fail('Заметка о себе не должна превышать 600 символов.');
  }
  return succeed(cleaned);
}

function validateSettings(body = {}) {
  const title = collapseSpaces(body.title) || 'Тайный Санта';
  if (title.length < 2 || title.length > 80) {
    return fail('Название должно быть от 2 до 80 символов.');
  }
  const budget = collapseSpaces(body.budget).slice(0, 60);
  const eventDate = collapseSpaces(body.eventDate).slice(0, 60);
  const description = String(body.description ?? '').trim().slice(0, 600);
  return succeed({ title, budget, eventDate, description });
}

function detectImageMimeType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;

  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  const gifSig = buf.subarray(0, 6).toString('ascii');
  if (gifSig === 'GIF87a' || gifSig === 'GIF89a') {
    return 'image/gif';
  }
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

const TELEGRAM_STYLE_IDS = new Set(['classic', 'intrigue', 'short', 'festive']);

/**
 * Normalize and validate a Telegram username (@handle or t.me/handle).
 * @param {string} rawUsername
 * @returns {{ ok: boolean, value?: string, error?: string }}
 */
function validateTelegramUsername(rawUsername) {
  let cleaned = String(rawUsername ?? '').trim();
  if (!cleaned) {
    return fail('Введите ваш @username в Telegram.');
  }

  const linkMatch = cleaned.match(/^(?:https?:\/\/)?(?:www\.)?(?:t|telegram)\.me\/([^/?#\s]+)/i);
  if (linkMatch) {
    cleaned = linkMatch[1];
  }
  cleaned = cleaned.replace(/^@+\s*/, '').trim();

  if (/^\+?\d+$/.test(cleaned)) {
    return fail('Укажите именно @username в Telegram (латиницей), а не номер телефона.');
  }
  if (!/^[a-zA-Z0-9_]{4,32}$/.test(cleaned) || !/[a-zA-Z]/.test(cleaned)) {
    return fail('Некорректный @username Telegram (нужно 4–32 латинских символа, цифр или «_»).');
  }
  return succeed(cleaned.toLowerCase());
}

/**
 * Validate a Telegram notification style identifier.
 * @param {string} rawStyle
 * @returns {{ ok: boolean, value?: string, error?: string }}
 */
function validateTelegramStyle(rawStyle) {
  const cleaned = String(rawStyle ?? '').trim().toLowerCase();
  if (!TELEGRAM_STYLE_IDS.has(cleaned)) {
    return fail('Неизвестный вариант уведомления.');
  }
  return succeed(cleaned);
}

const AVATAR_ROTATIONS = new Set([0, 90, 180, 270]);
const AVATAR_MAX_ZOOM = 12;
const AVATAR_MAX_OFFSET = 25;

/**
 * Validate admin avatar assignment and crop/zoom metadata for a participant or roster character.
 * @param {object} body
 */
function validateAvatarPayload(body = {}) {
  const nameRes = validateParticipantName(body.name);
  if (!nameRes.ok) return nameRes;

  const urlRes = sanitizeImageUrl(body.url);
  if (!urlRes.ok || !urlRes.value) {
    return fail(urlRes.ok ? 'Загрузите изображение аватара.' : `Аватар: ${urlRes.error}`);
  }

  let sourceUrl = '';
  if (body.sourceUrl !== undefined && body.sourceUrl !== null && String(body.sourceUrl).trim() !== '') {
    const srcRes = sanitizeImageUrl(body.sourceUrl);
    if (!srcRes.ok) {
      return fail(`Исходник аватара: ${srcRes.error}`);
    }
    sourceUrl = srcRes.value;
  }

  const rawZoom = body.zoom === undefined ? 1 : Number(body.zoom);
  const rawOffsetX = body.offsetX === undefined ? 0 : Number(body.offsetX);
  const rawOffsetY = body.offsetY === undefined ? 0 : Number(body.offsetY);
  const rawRotation = body.rotation === undefined ? 0 : Number(body.rotation);

  if (!Number.isFinite(rawZoom) || rawZoom < 1 || rawZoom > AVATAR_MAX_ZOOM) {
    return fail(`Масштаб аватара должен быть от 1 до ${AVATAR_MAX_ZOOM}.`);
  }
  if (!Number.isFinite(rawOffsetX) || Math.abs(rawOffsetX) > AVATAR_MAX_OFFSET) {
    return fail('Некорректное горизонтальное смещение аватара.');
  }
  if (!Number.isFinite(rawOffsetY) || Math.abs(rawOffsetY) > AVATAR_MAX_OFFSET) {
    return fail('Некорректное вертикальное смещение аватара.');
  }
  if (!Number.isInteger(rawRotation) || !AVATAR_ROTATIONS.has(rawRotation)) {
    return fail('Поворот аватара должен быть кратен 90°.');
  }

  return succeed({
    name: nameRes.value,
    nameNorm: normalizeNameKey(nameRes.value),
    avatar: {
      url: urlRes.value,
      sourceUrl,
      zoom: Number(rawZoom.toFixed(3)),
      offsetX: Number(rawOffsetX.toFixed(4)),
      offsetY: Number(rawOffsetY.toFixed(4)),
      rotation: rawRotation
    }
  });
}

const CHAT_MESSAGE_MAX_LENGTH = 800;

function validateChatMessage(body = {}) {
  const rawBody = String(body?.body ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!rawBody) {
    return fail('Напиши сообщение.');
  }
  if (rawBody.length > CHAT_MESSAGE_MAX_LENGTH) {
    return fail(`Сообщение слишком длинное (максимум ${CHAT_MESSAGE_MAX_LENGTH} символов).`);
  }

  if (body?.anonymous !== undefined && typeof body.anonymous !== 'boolean') {
    return fail('Укажи режим отправки: анонимно или от себя.');
  }

  let replyToId = '';
  if (body?.replyToId !== undefined && body.replyToId !== null && body.replyToId !== '') {
    const candidate = String(body.replyToId).trim();
    if (!/^[0-9a-f-]{36}$/i.test(candidate)) {
      return fail('Некорректный идентификатор цитируемого сообщения.');
    }
    replyToId = candidate.toLowerCase();
  }

  return succeed({
    body: rawBody,
    anonymous: body?.anonymous === true,
    replyToId
  });
}

module.exports = {
  validateParticipantName,
  normalizeNameKey,
  normalizeAdminSlug,
  validateAdminSlug,
  validateAdminPasscode,
  validateAccessCode,
  validateTelegramUsername,
  validateTelegramStyle,
  TELEGRAM_STYLE_IDS,
  AVATAR_MAX_ZOOM,
  AVATAR_MAX_OFFSET,
  CHAT_MESSAGE_MAX_LENGTH,
  sanitizeHttpUrl,
  sanitizeImageUrl,
  validateWishlistItem,
  validateAvatarPayload,
  validateAboutNote,
  validateSettings,
  validateChatMessage,
  detectImageMimeType
};
