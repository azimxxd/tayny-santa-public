const { normalizeNameKey, validateParticipantName } = require('./validation');

/**
 * Default roster is empty so the site starts completely clean.
 * The organizer can optionally configure a fixed class or group roster in admin settings.
 */
const DEFAULT_CLASS_ROSTER = Object.freeze([]);

/**
 * Normalize and deduplicate a roster list while preserving display order.
 * @param {string[]|string} rawList
 * @returns {{ ok: boolean, value?: string[], error?: string }}
 */
function normalizeRosterList(rawList) {
  const items = Array.isArray(rawList)
    ? rawList
    : String(rawList ?? '')
        .split(/\r?\n|,/)
        .map((s) => s.trim())
        .filter(Boolean);

  if (items.length > 100) {
    return { ok: false, error: 'В списке класса может быть не более 100 имён.' };
  }

  const seen = new Set();
  const result = [];
  for (const item of items) {
    const parsed = validateParticipantName(item);
    if (!parsed.ok) {
      return { ok: false, error: `Некорректное имя в списке «${item}»: ${parsed.error}` };
    }
    const key = normalizeNameKey(parsed.value);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(parsed.value);
  }
  return { ok: true, value: result };
}

/**
 * Resolve effective class roster from persisted settings or config defaults.
 * @param {object} settings
 * @param {object} config
 * @returns {string[]}
 */
function resolveRoster(settings, config) {
  if (Array.isArray(settings?.roster)) {
    return settings.roster;
  }
  if (Array.isArray(config?.defaultRoster)) {
    return config.defaultRoster;
  }
  return [];
}

/**
 * Find the canonical roster name matching an input string (case/space-insensitive).
 * @param {string} name
 * @param {string[]} roster
 * @returns {string|null}
 */
function findRosterMatch(name, roster) {
  const key = normalizeNameKey(name);
  if (!key || !Array.isArray(roster)) return null;
  for (const entry of roster) {
    if (normalizeNameKey(entry) === key) {
      return entry;
    }
  }
  return null;
}

module.exports = {
  DEFAULT_CLASS_ROSTER,
  normalizeRosterList,
  resolveRoster,
  findRosterMatch
};
