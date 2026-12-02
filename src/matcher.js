const crypto = require('node:crypto');
const { normalizeNameKey } = require('./validation');

/**
 * Unbiased Fisher-Yates shuffle using cryptographic randomness.
 * Returns a new array without mutating the input.
 * @template T
 * @param {readonly T[]} items
 * @returns {T[]}
 */
function cryptoShuffle(items) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * Build fast lookup map of forbidden receivers per giver ID (always forbids self-gifting
 * and any duplicate-name collisions).
 * @param {readonly { id: string, name?: string }[]} participants
 * @param {readonly { giverId: string, receiverId: string }[]} exclusions
 * @returns {Map<string, Set<string>>}
 */
function buildForbiddenMap(participants, exclusions) {
  const ids = participants.map((p) => String(p.id));
  const forbidden = new Map(ids.map((id) => [id, new Set([id])]));

  const idsByName = new Map();
  for (const p of participants) {
    if (!p || !p.name) continue;
    const key = normalizeNameKey(p.name);
    if (!key) continue;
    const group = idsByName.get(key) || [];
    group.push(String(p.id));
    idsByName.set(key, group);
  }
  for (const group of idsByName.values()) {
    if (group.length < 2) continue;
    for (const a of group) {
      for (const b of group) {
        forbidden.get(a).add(b);
      }
    }
  }

  for (const rule of exclusions) {
    const set = forbidden.get(String(rule.giverId));
    if (set) {
      set.add(String(rule.receiverId));
    }
  }
  return forbidden;
}

/**
 * Post-draw invariant assertion ensuring 100% no self-gifting, no duplicates,
 * and strict 1-to-1 bijection before pairs leave the matcher.
 * @param {readonly string[]} ids
 * @param {{ giverId: string, receiverId: string }[]} pairs
 * @param {Map<string, Set<string>>} forbidden
 */
function verifySecretSantaPairs(ids, pairs, forbidden) {
  if (!Array.isArray(pairs) || pairs.length !== ids.length) {
    throw new Error('Внутренняя ошибка жеребьёвки: неполный список пар.');
  }
  const idSet = new Set(ids);
  const givers = new Set();
  const receivers = new Set();

  for (const pair of pairs) {
    if (!pair || !idSet.has(pair.giverId) || !idSet.has(pair.receiverId)) {
      throw new Error('Внутренняя ошибка жеребьёвки: неизвестный участник.');
    }
    if (pair.giverId === pair.receiverId) {
      throw new Error('Внутренняя ошибка жеребьёвки: обнаружено совпадение участника с самим собой.');
    }
    if (forbidden.get(pair.giverId)?.has(pair.receiverId)) {
      throw new Error('Внутренняя ошибка жеребьёвки: нарушено правило исключения.');
    }
    givers.add(pair.giverId);
    receivers.add(pair.receiverId);
  }

  if (givers.size !== ids.length || receivers.size !== ids.length) {
    throw new Error('Внутренняя ошибка жеребьёвки: нарушена однозначность распределения.');
  }
}

/**
 * Attempt to build a single random Hamiltonian cycle (eliminates 2-person swaps).
 * @param {readonly string[]} ids
 * @param {Map<string, Set<string>>} forbidden
 * @param {number} maxAttempts
 */
function tryHamiltonianCycle(ids, forbidden, maxAttempts) {
  const count = ids.length;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const ring = cryptoShuffle(ids);
    let valid = true;
    for (let i = 0; i < count; i++) {
      const giver = ring[i];
      const receiver = ring[(i + 1) % count];
      if (forbidden.get(giver).has(receiver)) {
        valid = false;
        break;
      }
    }
    if (valid) {
      return ring.map((giverId, i) => ({
        giverId,
        receiverId: ring[(i + 1) % count]
      }));
    }
  }
  return null;
}

/**
 * MRV-ordered randomized backtracking fallback when a single cycle is impossible.
 * @param {readonly string[]} ids
 * @param {Map<string, Set<string>>} forbidden
 */
function solveWithMrvBacktracking(ids, forbidden) {
  const allowedByGiver = new Map();
  for (const giver of ids) {
    const blocked = forbidden.get(giver);
    const allowed = ids.filter((candidate) => !blocked.has(candidate));
    if (allowed.length === 0) return null;
    allowedByGiver.set(giver, allowed);
  }

  const unassignedGivers = new Set(ids);
  const availableReceivers = new Set(ids);
  const pairs = [];

  function pickNextGiver() {
    let bestGiver = null;
    let bestCandidates = null;
    for (const giver of unassignedGivers) {
      const candidates = allowedByGiver
        .get(giver)
        .filter((r) => availableReceivers.has(r));
      if (candidates.length === 0) return { giver, candidates: [] };
      if (!bestCandidates || candidates.length < bestCandidates.length) {
        bestGiver = giver;
        bestCandidates = candidates;
        if (candidates.length === 1) break;
      }
    }
    return { giver: bestGiver, candidates: bestCandidates || [] };
  }

  function search() {
    if (unassignedGivers.size === 0) return true;

    const { giver, candidates } = pickNextGiver();
    if (!giver || candidates.length === 0) return false;

    unassignedGivers.delete(giver);
    for (const receiver of cryptoShuffle(candidates)) {
      availableReceivers.delete(receiver);
      pairs.push({ giverId: giver, receiverId: receiver });

      if (search()) return true;

      pairs.pop();
      availableReceivers.add(receiver);
    }
    unassignedGivers.add(giver);
    return false;
  }

  return search() ? pairs : null;
}

/**
 * Generate Secret Santa pairings without self-gifting or forbidden pairs.
 * @param {readonly { id: string }[]} participants
 * @param {readonly { giverId: string, receiverId: string }[]} exclusions
 * @returns {{ giverId: string, receiverId: string }[]}
 */
function drawSecretSanta(participants, exclusions = []) {
  if (!Array.isArray(participants) || participants.length < 3) {
    throw new Error('Для жеребьёвки нужно как минимум 3 участника.');
  }

  const ids = participants.map((p) => String(p.id));
  if (new Set(ids).size !== ids.length) {
    throw new Error('Обнаружен дубликат участника перед жеребьёвкой.');
  }
  const forbidden = buildForbiddenMap(participants, exclusions);

  const cyclePairs = tryHamiltonianCycle(ids, forbidden, 800);
  if (cyclePairs) {
    verifySecretSantaPairs(ids, cyclePairs, forbidden);
    return cyclePairs;
  }

  const fallbackPairs = solveWithMrvBacktracking(ids, forbidden);
  if (fallbackPairs) {
    verifySecretSantaPairs(ids, fallbackPairs, forbidden);
    return fallbackPairs;
  }

  throw new Error(
    'С текущими исключениями невозможно распределить всех участников. Удалите часть ограничений.'
  );
}

module.exports = { drawSecretSanta, cryptoShuffle };
