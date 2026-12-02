const { verifyConstantTimeString } = require('./crypto');
const { normalizeNameKey } = require('./validation');

/**
 * Resolve normalized configured organizer participant name (empty when not pinned).
 * @param {object} [config]
 * @returns {string}
 */
function getOrganizerNameKey(config = {}) {
  const raw =
    config && config.organizerName !== undefined
      ? config.organizerName
      : process.env.ORGANIZER_NAME || '';
  return normalizeNameKey(raw);
}

/**
 * Return true when an explicit organizer participant name is configured.
 * @param {object} [config]
 * @returns {boolean}
 */
function hasConfiguredOrganizer(config = {}) {
  return Boolean(getOrganizerNameKey(config));
}

/**
 * Return true strictly when the DB-verified participant matches the configured organizer name.
 * @param {object|null|undefined} participant
 * @param {object} [config]
 * @returns {boolean}
 */
function isOrganizerParticipant(participant, config = {}) {
  const organizerKey = getOrganizerNameKey(config);
  if (!organizerKey) return false;
  return Boolean(participant && normalizeNameKey(participant.name) === organizerKey);
}

/**
 * Verify the organizer's permanent backup login code in constant time from runtime config.
 * @param {string} code
 * @param {object} config
 * @returns {Promise<boolean>}
 */
async function verifyPermanentOrganizerCode(code, config = {}) {
  const candidate = String(code ?? '').trim();
  const configured = String(config.organizerAccessCode || '').trim();
  if (!candidate || !configured) return false;
  return verifyConstantTimeString(candidate, configured);
}

module.exports = {
  getOrganizerNameKey,
  hasConfiguredOrganizer,
  isOrganizerParticipant,
  verifyPermanentOrganizerCode
};
