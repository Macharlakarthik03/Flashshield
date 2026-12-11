const {
  assertPositiveNumber,
  assertPositiveInteger,
  assertClientId,
  resolveTimestamp,
  ClientMutex,
} = require('./validation');

const FLOAT_EPSILON = 1e-9;

/**
 * Algorithm 2: Sliding Window Counter
 * Owner: Member 2
 *
 * Smooths boundary bursts by combining the previous fixed window's request count
 * (weighted by the remaining overlap with the current sliding window) and the
 * current fixed window's request count:
 *
 *   Estimated Count = Previous Count * (1 - Elapsed Time / Window Duration) + Current Count
 *
 * A request is ALLOWED if admitting it keeps the weighted total within the limit:
 *   Estimated Count + 1 <= Limit
 *
 * Complexity:
 * - Time: O(1) per request (constant arithmetic + Map lookup)
 * - Space: O(1) per active client (stores only windowId, previousCount, currentCount)
 */
class SlidingWindowCounter {
  /**
   * @param {Object} options
   * @param {number} options.limit - Max allowed weighted requests per window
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

  _advanceWindow(state, targetWindowId) {
    if (targetWindowId === state.windowId) {
      return;
    }
    if (targetWindowId === state.windowId + 1) {
      // Moved into the immediately following window: carry current count to previous
      state.previousCount = state.currentCount;
      state.currentCount = 0;
      state.windowId = targetWindowId;
    } else if (targetWindowId > state.windowId + 1) {
      // One or more full empty windows passed: previous window has 0 requests
      state.previousCount = 0;
      state.currentCount = 0;
      state.windowId = targetWindowId;
    }
  }

  _computeMetrics(state, ts, windowId) {
    const windowStartMs = windowId * this.windowMs;
    const elapsedMs = Math.max(0, ts - windowStartMs);
    const weight = Math.max(0, 1 - elapsedMs / this.windowMs);
    const weightedCount = state.previousCount * weight + state.currentCount;
    return { windowStartMs, elapsedMs, weight, weightedCount };
  }

  /**
   * Evaluate and record a single incoming request synchronously.
   * @param {string} clientId
   * @param {number} [timestampMs]
   */
  allowRequest(clientId, timestampMs) {
    assertClientId(clientId);
    const ts = resolveTimestamp(timestampMs, this.now);
    const windowId = Math.floor(ts / this.windowMs);

    let state = this.clients.get(clientId);
    if (!state) {
      state = { windowId, previousCount: 0, currentCount: 0 };
      this.clients.set(clientId, state);
    } else {
      this._advanceWindow(state, windowId);
    }

    const { windowStartMs, elapsedMs, weight, weightedCount } = this._computeMetrics(state, ts, windowId);

    // Check if admitting this incoming request stays within the configured limit
    const allowed = weightedCount + 1 <= this.limit + FLOAT_EPSILON;
    if (allowed) {
      state.currentCount += 1;
    }

    const updatedWeightedCount = state.previousCount * weight + state.currentCount;
    const remainingCapacity = Math.max(0, Number((this.limit - updatedWeightedCount).toFixed(4)));
    const remaining = Math.max(0, Math.floor(this.limit - updatedWeightedCount + FLOAT_EPSILON));

    let retryAfterMs = 0;
    if (!allowed) {
      if (state.previousCount > 0) {
        // Solve: previousCount * (1 - t / windowMs) + currentCount + 1 <= limit
        const neededOverlap = (this.limit - state.currentCount - 1) / state.previousCount;
        const targetElapsedMs = (1 - Math.max(0, neededOverlap)) * this.windowMs;
        retryAfterMs = Math.max(1, Math.ceil(targetElapsedMs - elapsedMs));
      } else {
        retryAfterMs = Math.max(1, Math.ceil(this.windowMs - elapsedMs));
      }
    }

    return {
      allowed,
      decision: allowed ? 'ALLOW' : 'BLOCK',
      algorithm: 'sliding-window',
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
        previousWeight: Number(weight.toFixed(6)),
        previousCount: state.previousCount,
        currentCount: state.currentCount,
        weightedCountBefore: Number(weightedCount.toFixed(4)),
        weightedCount: Number(updatedWeightedCount.toFixed(4)),
        remainingCapacity,
      },
    };
  }

  allowRequestAsync(clientId, timestampMs) {
    assertClientId(clientId);
    return this.mutex.runExclusive(clientId, () => this.allowRequest(clientId, timestampMs));
  }

  /**
   * Read-only inspection of a client's current sliding window state without consuming capacity.
   */
  getClientState(clientId, timestampMs) {
    assertClientId(clientId);
    const ts = resolveTimestamp(timestampMs, this.now);
    const windowId = Math.floor(ts / this.windowMs);
    const existing = this.clients.get(clientId);

    const projected = existing
      ? { ...existing }
      : { windowId, previousCount: 0, currentCount: 0 };

    if (existing) {
      this._advanceWindow(projected, windowId);
    }

    const { windowStartMs, elapsedMs, weight, weightedCount } = this._computeMetrics(projected, ts, windowId);
    const remainingCapacity = Math.max(0, Number((this.limit - weightedCount).toFixed(4)));
    const nextRequestAllowed = weightedCount + 1 <= this.limit + FLOAT_EPSILON;

    return {
      algorithm: 'sliding-window',
      clientId,
      limit: this.limit,
      windowDurationMs: this.windowMs,
      windowId,
      windowStartMs,
      elapsedMs,
      previousWeight: Number(weight.toFixed(6)),
      previousCount: projected.previousCount,
      currentCount: projected.currentCount,
      weightedCount: Number(weightedCount.toFixed(4)),
      remainingCapacity,
      nextRequestDecision: nextRequestAllowed ? 'ALLOW' : 'BLOCK',
    };
  }

  getAllClientStates(timestampMs) {
    const ts = resolveTimestamp(timestampMs, this.now);
    const states = [];
    for (const clientId of this.clients.keys()) {
      states.push(this.getClientState(clientId, ts));
    }
    return states;
  }

  serializeClientState(clientId) {
    assertClientId(clientId);
    const state = this.clients.get(clientId);
    return state
      ? {
          windowId: state.windowId,
          previousCount: state.previousCount,
          currentCount: state.currentCount,
        }
      : null;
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
      !Number.isInteger(snapshot.previousCount) ||
      snapshot.previousCount < 0 ||
      snapshot.previousCount > this.limit ||
      !Number.isInteger(snapshot.currentCount) ||
      snapshot.currentCount < 0 ||
      snapshot.currentCount > this.limit
    ) {
      throw new RangeError('Sliding Window persisted state is invalid for this limiter configuration');
    }
    this.clients.set(clientId, {
      windowId: snapshot.windowId,
      previousCount: snapshot.previousCount,
      currentCount: snapshot.currentCount,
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

module.exports = SlidingWindowCounter;
