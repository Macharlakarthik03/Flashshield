/**
 * Shared validation and concurrency utilities for FlashShield rate-limiting algorithms.
 * Keeps input validation uniform across Fixed Window, Sliding Window, and Token Bucket.
 */

function assertPositiveNumber(value, fieldName) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${fieldName} must be a finite positive number (received ${value})`);
  }
}

function assertPositiveInteger(value, fieldName) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${fieldName} must be a positive integer (received ${value})`);
  }
}

function assertClientId(clientId) {
  if (typeof clientId !== 'string' || clientId.trim().length === 0) {
    throw new TypeError('clientId must be a non-empty string');
  }
}

function resolveTimestamp(timestampMs, clockFn) {
  const resolved = timestampMs !== undefined ? timestampMs : clockFn();
  if (typeof resolved !== 'number' || !Number.isFinite(resolved) || resolved < 0) {
    throw new RangeError(`timestampMs must be a finite non-negative number (received ${resolved})`);
  }
  return resolved;
}

/**
 * Lightweight per-client async mutex queue.
 * Ensures concurrent async callers targeting the same clientId are serialized
 * so check-and-update steps cannot interleave and exceed the limit.
 */
class ClientMutex {
  constructor() {
    this.queues = new Map();
  }

  runExclusive(clientId, taskFn) {
    const previous = this.queues.get(clientId) || Promise.resolve();
    const current = previous.then(() => taskFn());

    const cleanup = current.then(
      () => {
        if (this.queues.get(clientId) === cleanup) {
          this.queues.delete(clientId);
        }
      },
      () => {
        if (this.queues.get(clientId) === cleanup) {
          this.queues.delete(clientId);
        }
      }
    );

    this.queues.set(clientId, cleanup);
    return current;
  }
}

module.exports = {
  assertPositiveNumber,
  assertPositiveInteger,
  assertClientId,
  resolveTimestamp,
  ClientMutex,
};
