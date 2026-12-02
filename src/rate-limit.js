/**
 * In-memory sliding-window rate limiter to protect 4-digit PINs and admin passcodes.
 */
class RateLimiter {
  constructor(windowMs, maxAttempts) {
    this.windowMs = windowMs;
    this.maxAttempts = maxAttempts;
    this.buckets = new Map();
  }

  /**
   * Remove expired timestamps for a key and return active attempt timestamps.
   * @param {string} key
   * @param {number} now
   * @returns {number[]}
   */
  #activeAttempts(key, now) {
    const cutoff = now - this.windowMs;
    const prev = this.buckets.get(key) || [];
    const active = prev.filter((ts) => ts > cutoff);
    if (active.length === 0) {
      this.buckets.delete(key);
    } else {
      this.buckets.set(key, active);
    }
    return active;
  }

  /**
   * Check whether a key is currently blocked without recording an attempt.
   * @param {string} key
   * @param {number} [maxOverride]
   * @returns {{ blocked: boolean, retryAfterSeconds: number }}
   */
  check(key, maxOverride = this.maxAttempts) {
    const now = Date.now();
    const active = this.#activeAttempts(key, now);
    if (active.length < maxOverride) {
      return { blocked: false, retryAfterSeconds: 0 };
    }
    const oldest = active[0];
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
    return { blocked: true, retryAfterSeconds };
  }

  /**
   * Record a failed authentication attempt for a key.
   * @param {string} key
   */
  recordFailure(key) {
    const now = Date.now();
    const active = this.#activeAttempts(key, now);
    this.buckets.set(key, [...active, now]);

    if (this.buckets.size > 5000) {
      for (const bucketKey of this.buckets.keys()) {
        this.#activeAttempts(bucketKey, now);
      }
    }
  }

  /**
   * Consume one request slot for flood limiting (counts every call, not only failures).
   * @param {string} key
   * @param {number} [maxOverride]
   * @returns {{ blocked: boolean, retryAfterSeconds: number }}
   */
  consume(key, maxOverride = this.maxAttempts) {
    const now = Date.now();
    const active = this.#activeAttempts(key, now);
    if (active.length >= maxOverride) {
      const oldest = active[0];
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      return { blocked: true, retryAfterSeconds };
    }
    this.buckets.set(key, [...active, now]);
    if (this.buckets.size > 5000) {
      for (const bucketKey of this.buckets.keys()) {
        this.#activeAttempts(bucketKey, now);
      }
    }
    return { blocked: false, retryAfterSeconds: 0 };
  }

  /**
   * Clear failure history on successful login.
   * @param {string} key
   */
  reset(key) {
    this.buckets.delete(key);
  }
}

const DEFAULT_LOCKOUT_SECONDS = Object.freeze([60, 300, 1800, 3600]);

/**
 * Progressive exponential lockout guard with both per-IP and global failure tracking
 * to prevent brute-force and distributed proxy attacks on admin authentication.
 */
class ProgressiveAuthGuard {
  constructor({
    windowMs = 15 * 60 * 1000,
    freeAttempts = 3,
    lockoutSeconds = DEFAULT_LOCKOUT_SECONDS,
    globalFailureLimit = 12,
    globalLockSeconds = 300
  } = {}) {
    this.windowMs = windowMs;
    this.freeAttempts = freeAttempts;
    this.lockoutSeconds = lockoutSeconds;
    this.globalFailureLimit = globalFailureLimit;
    this.globalLockSeconds = globalLockSeconds;
    this.records = new Map();
    this.globalState = { count: 0, windowStart: 0, lockedUntil: 0 };
  }

  #getActiveRecord(key, now) {
    const rec = this.records.get(key);
    if (!rec) return { count: 0, windowStart: now, lockedUntil: 0 };
    if (rec.lockedUntil <= now && now - rec.windowStart > this.windowMs) {
      this.records.delete(key);
      return { count: 0, windowStart: now, lockedUntil: 0 };
    }
    return rec;
  }

  #pruneIfNeeded(now) {
    if (this.records.size <= 5000) return;
    for (const key of this.records.keys()) {
      this.#getActiveRecord(key, now);
    }
  }

  /**
   * Check whether either this client key or the global admin guard is currently locked out.
   * @param {string} key
   * @returns {{ blocked: boolean, retryAfterSeconds: number, remainingFreeAttempts: number }}
   */
  check(key) {
    const now = Date.now();
    if (this.globalState.lockedUntil > now) {
      return {
        blocked: true,
        retryAfterSeconds: Math.max(1, Math.ceil((this.globalState.lockedUntil - now) / 1000)),
        remainingFreeAttempts: 0
      };
    }

    const rec = this.#getActiveRecord(key, now);
    if (rec.lockedUntil > now) {
      return {
        blocked: true,
        retryAfterSeconds: Math.max(1, Math.ceil((rec.lockedUntil - now) / 1000)),
        remainingFreeAttempts: 0
      };
    }

    const remainingFreeAttempts = Math.max(0, this.freeAttempts - rec.count);
    return { blocked: false, retryAfterSeconds: 0, remainingFreeAttempts };
  }

  /**
   * Record a failed password attempt for both the client key and the global admin counter.
   * @param {string} key
   * @returns {{ locked: boolean, retryAfterSeconds: number, remainingFreeAttempts: number }}
   */
  recordFailure(key) {
    const now = Date.now();
    const prev = this.#getActiveRecord(key, now);
    const nextCount = now - prev.windowStart > this.windowMs ? 1 : prev.count + 1;
    const windowStart = now - prev.windowStart > this.windowMs ? now : prev.windowStart;

    let lockedUntil = 0;
    let retryAfterSeconds = 0;
    if (nextCount >= this.freeAttempts) {
      const tier = Math.min(nextCount - this.freeAttempts, this.lockoutSeconds.length - 1);
      retryAfterSeconds = this.lockoutSeconds[tier];
      lockedUntil = now + retryAfterSeconds * 1000;
    }

    this.records.set(key, { count: nextCount, windowStart, lockedUntil });
    this.#pruneIfNeeded(now);

    const gWindowExpired = now - this.globalState.windowStart > this.windowMs;
    const nextGlobalCount = gWindowExpired ? 1 : this.globalState.count + 1;
    const nextGlobalStart = gWindowExpired ? now : this.globalState.windowStart;
    let nextGlobalLock = this.globalState.lockedUntil > now ? this.globalState.lockedUntil : 0;
    if (nextGlobalCount >= this.globalFailureLimit) {
      nextGlobalLock = Math.max(nextGlobalLock, now + this.globalLockSeconds * 1000);
    }
    this.globalState = {
      count: nextGlobalCount,
      windowStart: nextGlobalStart,
      lockedUntil: nextGlobalLock
    };

    const effectiveRetryAfter =
      nextGlobalLock > now
        ? Math.max(retryAfterSeconds, Math.max(1, Math.ceil((nextGlobalLock - now) / 1000)))
        : retryAfterSeconds;

    return {
      locked: lockedUntil > now || nextGlobalLock > now,
      retryAfterSeconds: effectiveRetryAfter,
      remainingFreeAttempts: Math.max(0, this.freeAttempts - nextCount)
    };
  }

  /**
   * Reset failure history for a client key after legitimate authentication.
   * @param {string} key
   */
  reset(key) {
    this.records.delete(key);
    this.globalState = { count: 0, windowStart: 0, lockedUntil: 0 };
  }
}

module.exports = { RateLimiter, ProgressiveAuthGuard };
