const {
  assertPositiveNumber,
  assertPositiveInteger,
  assertClientId,
  resolveTimestamp,
  ClientMutex,
} = require('./validation');

const FLOAT_EPSILON = 1e-9;

/**
 * Algorithm 3: Token Bucket (Lazy Refill)
 * Owner: Member 3
 *
 * Each client holds a bucket with `capacity` tokens (starts full).
 * Rather than running a continuous background timer, tokens are refilled lazily
 * whenever a request arrives based on the elapsed time since `lastRefillMs`:
 *
 *   refilledTokens = (elapsedMs / 1000) * refillRatePerSec
 *   availableTokens = min(capacity, availableTokens + refilledTokens)
 *
 * If availableTokens >= 1, one token is consumed and the request is ALLOWED.
 * Otherwise, the request is BLOCKED.
 *
 * Complexity:
 * - Time: O(1) per request (constant arithmetic + Map lookup; no background timers)
 * - Space: O(1) per active client (stores only tokens and lastRefillMs)
 */
class TokenBucket {
  /**
   * Supports either explicit Token Bucket parameters ({ capacity, refillRatePerSec })
   * or uniform window parameters ({ limit, windowMs }) used by the shared API config.
   *
   * @param {Object} options
   * @param {number} [options.capacity] - Maximum bucket size
   * @param {number} [options.refillRatePerSec] - Tokens added per second
   * @param {number} [options.limit] - Alias for capacity when configuring via window
   * @param {number} [options.windowMs] - Used to derive refillRatePerSec = limit / (windowMs / 1000)
   * @param {Function} [options.now] - Optional virtual/system clock returning ms
   */
  constructor({ capacity, refillRatePerSec, limit, windowMs, now = () => Date.now() } = {}) {
    if (typeof now !== 'function') {
      throw new TypeError('now must be a function returning milliseconds');
    }

    const resolvedCapacity = capacity !== undefined ? capacity : limit;
    assertPositiveInteger(resolvedCapacity, 'capacity');

    let resolvedRate = refillRatePerSec;
    if (resolvedRate === undefined && windowMs !== undefined) {
      assertPositiveNumber(windowMs, 'windowMs');
      resolvedRate = resolvedCapacity / (windowMs / 1000);
    }
    assertPositiveNumber(resolvedRate, 'refillRatePerSec');

    this.capacity = resolvedCapacity;
    this.refillRatePerSec = resolvedRate;
    this.limit = resolvedCapacity;
    this.windowMs = windowMs !== undefined ? windowMs : (resolvedCapacity / resolvedRate) * 1000;
    this.now = now;
    this.clients = new Map();
    this.mutex = new ClientMutex();
  }

  _refill(state, ts) {
    const elapsedMs = Math.max(0, ts - state.lastRefillMs);
    const refilledTokens = (elapsedMs / 1000) * this.refillRatePerSec;
    const tokensAfterRefill = Math.min(this.capacity, state.tokens + refilledTokens);
    return { elapsedMs, refilledTokens, tokensAfterRefill };
  }

  /**
   * Evaluate and record a single incoming request synchronously.
   * @param {string} clientId
   * @param {number} [timestampMs]
   */
  allowRequest(clientId, timestampMs) {
    assertClientId(clientId);
    const ts = resolveTimestamp(timestampMs, this.now);

    let state = this.clients.get(clientId);
    if (!state) {
      state = { tokens: this.capacity, lastRefillMs: ts };
      this.clients.set(clientId, state);
    }

    const { elapsedMs, refilledTokens, tokensAfterRefill } = this._refill(state, ts);
    state.tokens = tokensAfterRefill;
    if (ts > state.lastRefillMs) {
      state.lastRefillMs = ts;
    }

    const allowed = state.tokens + FLOAT_EPSILON >= 1;
    if (allowed) {
      state.tokens = Math.max(0, state.tokens - 1);
    }

    const remaining = Math.max(0, Math.floor(state.tokens + FLOAT_EPSILON));
    const tokensNeeded = Math.max(0, 1 - state.tokens);
    const retryAfterMs = allowed ? 0 : Math.ceil((tokensNeeded / this.refillRatePerSec) * 1000);

    return {
      allowed,
      decision: allowed ? 'ALLOW' : 'BLOCK',
      algorithm: 'token-bucket',
      clientId,
      timestampMs: ts,
      limit: this.capacity,
      remaining,
      retryAfterMs,
      details: {
        capacity: this.capacity,
        refillRatePerSec: Number(this.refillRatePerSec.toFixed(6)),
        tokensAvailable: Number(state.tokens.toFixed(4)),
        lastRefillMs: state.lastRefillMs,
        elapsedMs,
        refilledTokens: Number(refilledTokens.toFixed(4)),
      },
    };
  }

  allowRequestAsync(clientId, timestampMs) {
    assertClientId(clientId);
    return this.mutex.runExclusive(clientId, () => this.allowRequest(clientId, timestampMs));
  }

  getClientState(clientId, timestampMs) {
    assertClientId(clientId);
    const ts = resolveTimestamp(timestampMs, this.now);
    const existing = this.clients.get(clientId);

    if (!existing) {
      return {
        algorithm: 'token-bucket',
        clientId,
        capacity: this.capacity,
        refillRatePerSec: Number(this.refillRatePerSec.toFixed(6)),
        tokensAvailable: this.capacity,
        remaining: this.capacity,
      };
    }

    const { tokensAfterRefill } = this._refill(existing, ts);
    return {
      algorithm: 'token-bucket',
      clientId,
      capacity: this.capacity,
      refillRatePerSec: Number(this.refillRatePerSec.toFixed(6)),
      tokensAvailable: Number(tokensAfterRefill.toFixed(4)),
      remaining: Math.max(0, Math.floor(tokensAfterRefill + FLOAT_EPSILON)),
    };
  }

  serializeClientState(clientId) {
    assertClientId(clientId);
    const state = this.clients.get(clientId);
    return state ? { tokens: state.tokens, lastRefillMs: state.lastRefillMs } : null;
  }

  restoreClientState(clientId, snapshot) {
    assertClientId(clientId);
    if (snapshot === null || snapshot === undefined) {
      this.clients.delete(clientId);
      return;
    }
    if (
      typeof snapshot.tokens !== 'number' ||
      !Number.isFinite(snapshot.tokens) ||
      snapshot.tokens < 0 ||
      snapshot.tokens > this.capacity ||
      typeof snapshot.lastRefillMs !== 'number' ||
      !Number.isFinite(snapshot.lastRefillMs) ||
      snapshot.lastRefillMs < 0
    ) {
      throw new RangeError('Token Bucket persisted state is invalid for this limiter configuration');
    }
    this.clients.set(clientId, {
      tokens: snapshot.tokens,
      lastRefillMs: snapshot.lastRefillMs,
    });
  }

  reset(clientId) {
    if (clientId !== undefined) {
      this.clients.delete(clientId);
    } else {
      this.clients.clear();
    }
  }
}

module.exports = TokenBucket;
