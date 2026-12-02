const crypto = require('node:crypto');

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/**
 * Generate a short readable personal recovery code without ambiguous characters (0/O/1/I/L).
 * @param {number} length
 * @returns {string}
 */
function generateAccessCode(length = 6) {
  let code = '';
  for (let i = 0; i < length; i++) {
    code += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
  }
  return code;
}

/**
 * Hash a secret (access code or admin passcode) using scrypt with a random 16-byte salt.
 * @param {string} secret
 * @returns {string}
 */
function hashSecret(secret) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(secret), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

/**
 * Verify a secret against a stored scrypt hash in constant time.
 * @param {string} secret
 * @param {string|null|undefined} storedHash
 * @returns {boolean}
 */
function verifySecret(secret, storedHash) {
  if (!storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;

  const derived = crypto.scryptSync(String(secret), salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

/**
 * Generate a high-entropy unguessable URL slug for the organizer panel.
 * @returns {string}
 */
function generateAdminSlug() {
  return `adm-${crypto.randomBytes(15).toString('base64url')}`;
}

/**
 * Compare two strings in constant time without leaking length differences.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function verifyConstantTimeString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

/**
 * Derive a 64-byte scrypt key asynchronously so hashing never blocks the event loop.
 * @param {string} secret
 * @param {string} salt
 * @returns {Promise<Buffer>}
 */
function scryptAsync(secret, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(String(secret), salt, 64, (err, derived) => {
      if (err) reject(err);
      else resolve(derived);
    });
  });
}

/**
 * Hash a secret asynchronously using scrypt with a random 16-byte salt.
 * @param {string} secret
 * @returns {Promise<string>}
 */
async function hashSecretAsync(secret) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await scryptAsync(secret, salt);
  return `${salt}:${derived.toString('hex')}`;
}

/**
 * Verify a secret asynchronously against a stored scrypt hash in constant time.
 * @param {string} secret
 * @param {string|null|undefined} storedHash
 * @returns {Promise<boolean>}
 */
async function verifySecretAsync(secret, storedHash) {
  if (!storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;

  const derived = await scryptAsync(secret, salt);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

/**
 * Generate a single-use Telegram deep-link verification token (?start=<token>).
 * @returns {string}
 */
function generateTelegramLinkToken() {
  return crypto.randomBytes(18).toString('base64url');
}

/**
 * Generate an opaque session token and its SHA-256 hash for DB storage.
 * @returns {{ token: string, tokenHash: string }}
 */
function createSessionToken() {
  const token = crypto.randomBytes(32).toString('base64url');
  return { token, tokenHash: hashToken(token) };
}

/**
 * Hash a raw session token with SHA-256.
 * @param {string} token
 * @returns {string}
 */
function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

module.exports = {
  generateAccessCode,
  generateAdminSlug,
  generateTelegramLinkToken,
  verifyConstantTimeString,
  hashSecret,
  verifySecret,
  hashSecretAsync,
  verifySecretAsync,
  createSessionToken,
  hashToken
};
