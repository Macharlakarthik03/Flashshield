const {
  assertPositiveNumber,
  assertPositiveInteger,
  assertClientId,
  resolveTimestamp,
  ClientMutex,
} = require('./validation');

/**
 * Algorithm 1: Fixed Window Counter (Naive Baseline)
 * Owner: Member 1
 *
 * Divides time into discrete, fixed-size intervals [k * windowMs, (k + 1) * windowMs).
 * Each client has an independent counter for the current window ID.
 * When a request arrives in a newer window, the counter resets to 0.
 *
 * Known flaw (Boundary Burst):
 * Up to `limit` requests can arrive at the end of window k, and another `limit` requests
 * immediately at the start of window k + 1, admitting up to 2 * limit requests within
 * a single window-length span across the boundary.
 *
 * Complexity:
 * - Time: O(1) per request (Map lookup + arithmetic)
 * - Space: O(1) per active client (stores only windowId and count)
 */
class FixedWindowCounter {
  /**
   * @param {Object} options
   * @param {number} options.limit - Max allowed requests per window
   * @param {number} options.windowMs - Window duration in milliseconds
   * @param {Function} [options.now] - Optional virtual/system clock returning ms
   */
  constructor({ limit, windowMs, now = () => Date.now() } = {}) {
    assertPositiveInteger(limit, 'limit');
    assertPositiveNumber(windowMs, 'windowMs');
    if (typeof now !== 'function') {
      throw new TypeError('now must be a function returning milliseconds');
    }

    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
    this.clients = new Map();
    this.mutex = new ClientMutex();
  }

  /**
   * Evaluate and record a single incoming request synchronously (atomic in Node event loop).
   * @param {string} clientId
   * @param {number} [timestampMs]
   */
  allowRequest(clientId, timestampMs) {
    assertClientId(clientId);
    const ts = resolveTimestamp(timestampMs, this.now);
    const windowId = Math.floor(ts / this.windowMs);
    const windowStartMs = windowId * this.windowMs;
    const elapsedMs = ts - windowStartMs;

    let state = this.clients.get(clientId);
    if (!state) {
      state = { windowId, count: 0 };
      this.clients.set(clientId, state);
    } else if (windowId > state.windowId) {
      // New window started: reset counter
      state.windowId = windowId;
      state.count = 0;
    }

    const allowed = state.count < this.limit;
    if (allowed) {
      state.count += 1;
    }

    const remaining = Math.max(0, this.limit - state.count);
    const retryAfterMs = allowed ? 0 : Math.max(0, windowStartMs + this.windowMs - ts);

    return {
      allowed,
      decision: allowed ? 'ALLOW' : 'BLOCK',
      algorithm: 'fixed-window',
      clientId,
      timestampMs: ts,
      limit: this.limit,
      remaining,
      retryAfterMs,
      details: {
        windowId: state.windowId,
        windowStartMs,
        windowDurationMs: this.windowMs,
        elapsedMs,
        currentCount: state.count,
      },
    };
  }

  /**
   * Async concurrency-safe wrapper for multi-request bursts or async pipelines.
   */
  allowRequestAsync(clientId, timestampMs) {
    assertClientId(clientId);
    return this.mutex.runExclusive(clientId, () => this.allowRequest(clientId, timestampMs));
  }

  getClientState(clientId, timestampMs) {
    assertClientId(clientId);
    const ts = resolveTimestamp(timestampMs, this.now);
    const windowId = Math.floor(ts / this.windowMs);
    const windowStartMs = windowId * this.windowMs;
    const state = this.clients.get(clientId);

    const currentCount = state && state.windowId === windowId ? state.count : 0;
    return {
      algorithm: 'fixed-window',
      clientId,
      limit: this.limit,
      windowDurationMs: this.windowMs,
      windowId,
      windowStartMs,
      elapsedMs: ts - windowStartMs,
      currentCount,
      remaining: Math.max(0, this.limit - currentCount),
    };
  }

  serializeClientState(clientId) {
    assertClientId(clientId);
    const state = this.clients.get(clientId);
    return state ? { windowId: state.windowId, count: state.count } : null;
  }

  restoreClientState(clientId, snapshot) {
    assertClientId(clientId);
    if (snapshot === null || snapshot === undefined) {
      this.clients.delete(clientId);
      return;
    }
    if (
      !Number.isSafeInteger(snapshot.windowId) ||
      snapshot.windowId < 0 ||
      !Number.isInteger(snapshot.count) ||
      snapshot.count < 0 ||
      snapshot.count > this.limit
    ) {
      throw new RangeError('Fixed Window persisted state is invalid for this limiter configuration');
    }
    this.clients.set(clientId, { windowId: snapshot.windowId, count: snapshot.count });
  }

  reset(clientId) {
    if (clientId !== undefined) {
      this.clients.delete(clientId);
    } else {
      this.clients.clear();
    }
  }
}

module.exports = FixedWindowCounter;
