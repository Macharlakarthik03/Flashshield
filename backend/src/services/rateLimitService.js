const fs = require('node:fs');
const path = require('node:path');
const { ALGORITHMS, createRateLimiter } = require('../algorithms');

const ALLOWED_MESSAGE = 'Your purchase request has been accepted for processing.';
const BLOCKED_MESSAGE = 'Too many requests! Please try again later.';

const VALID_ALGORITHMS = new Set(Object.values(ALGORITHMS));

class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
    this.statusCode = 400;
  }
}

class RateLimitService {
  constructor({ productsPath, benchmarkResultsPath } = {}) {
    this.productsPath = productsPath || path.join(__dirname, '../data/products.json');
    this.benchmarkResultsPath =
      benchmarkResultsPath || path.join(__dirname, '../../../benchmarks/results/benchmark-results.json');

    this.products = JSON.parse(fs.readFileSync(this.productsPath, 'utf8'));
    this.config = {
      algorithm: ALGORITHMS.SLIDING_WINDOW,
      limit: 5,
      windowMs: 10000,
      refillRatePerSec: 0.5,
    };

    this.limiters = this._buildLimiters(this.config);
    this.logs = [];
    this.requestSequence = 0;
    this.acceptedOrdersByProduct = new Map();
  }

  _buildLimiters(config) {
    return {
      [ALGORITHMS.FIXED_WINDOW]: createRateLimiter(ALGORITHMS.FIXED_WINDOW, {
        limit: config.limit,
        windowMs: config.windowMs,
      }),
      [ALGORITHMS.SLIDING_WINDOW]: createRateLimiter(ALGORITHMS.SLIDING_WINDOW, {
        limit: config.limit,
        windowMs: config.windowMs,
      }),
      [ALGORITHMS.TOKEN_BUCKET]: createRateLimiter(ALGORITHMS.TOKEN_BUCKET, {
        capacity: config.limit,
        refillRatePerSec: config.refillRatePerSec,
        windowMs: config.windowMs,
      }),
    };
  }

  getProducts() {
    // Inventory remains independent of rate limiting; acceptedOrders only reflects accepted queue items.
    return this.products.map((product) => ({
      ...product,
      acceptedOrders: this.acceptedOrdersByProduct.get(product.id) || 0,
    }));
  }

  getProductById(productId) {
    return this.products.find((p) => p.id === productId) || null;
  }

  getConfig() {
    return { ...this.config };
  }

  updateConfig({ algorithm, limit, windowMs, refillRatePerSec } = {}) {
    const nextAlgorithm = algorithm !== undefined ? algorithm : this.config.algorithm;
    if (!VALID_ALGORITHMS.has(nextAlgorithm)) {
      throw new ValidationError(
        `Invalid algorithm "${nextAlgorithm}". Choose one of: ${Array.from(VALID_ALGORITHMS).join(', ')}`
      );
    }

    const nextLimit = limit !== undefined ? Number(limit) : this.config.limit;
    if (!Number.isInteger(nextLimit) || nextLimit <= 0 || nextLimit > 10000) {
      throw new ValidationError('limit must be a positive integer between 1 and 10000');
    }

    const nextWindowMs = windowMs !== undefined ? Number(windowMs) : this.config.windowMs;
    if (!Number.isFinite(nextWindowMs) || nextWindowMs < 100 || nextWindowMs > 3600000) {
      throw new ValidationError('windowMs must be between 100 and 3600000 milliseconds');
    }

    const derivedRate = nextLimit / (nextWindowMs / 1000);
    const nextRate =
      refillRatePerSec !== undefined && refillRatePerSec !== null && refillRatePerSec !== ''
        ? Number(refillRatePerSec)
        : Number(derivedRate.toFixed(6));

    if (!Number.isFinite(nextRate) || nextRate <= 0) {
      throw new ValidationError('refillRatePerSec must be a positive number');
    }

    this.config = {
      algorithm: nextAlgorithm,
      limit: nextLimit,
      windowMs: nextWindowMs,
      refillRatePerSec: nextRate,
    };

    // Rebuild limiters with new settings so old window states don't skew the new config
    this.limiters = this._buildLimiters(this.config);
    return this.getConfig();
  }

  async processPurchase({ clientId, productId, algorithm, source = 'buy-now', customLimiter = null } = {}) {
    if (typeof clientId !== 'string' || clientId.trim().length === 0) {
      throw new ValidationError('clientId is required and must be a non-empty string');
    }
    const cleanClientId = clientId.trim();

    if (typeof productId !== 'string' || productId.trim().length === 0) {
      throw new ValidationError('productId is required');
    }
    const product = this.getProductById(productId.trim());
    if (!product) {
      throw new ValidationError(`Unknown productId "${productId}"`);
    }

    const selectedAlgorithm = algorithm || this.config.algorithm;
    if (!VALID_ALGORITHMS.has(selectedAlgorithm)) {
      throw new ValidationError(`Invalid algorithm "${selectedAlgorithm}"`);
    }

    const limiter = customLimiter || this.limiters[selectedAlgorithm];
    const startNs = process.hrtime.bigint();
    const result = await limiter.allowRequestAsync(cleanClientId);
    const elapsedNs = process.hrtime.bigint() - startNs;
    const responseTimeMs = Number((Number(elapsedNs) / 1e6).toFixed(4));

    this.requestSequence += 1;
    const requestId = `REQ-${String(this.requestSequence).padStart(5, '0')}`;
    const httpStatus = result.allowed ? 200 : 429;
    const message = result.allowed ? ALLOWED_MESSAGE : BLOCKED_MESSAGE;

    if (result.allowed) {
      const currentAccepted = this.acceptedOrdersByProduct.get(product.id) || 0;
      this.acceptedOrdersByProduct.set(product.id, currentAccepted + 1);
    }

    const logEntry = {
      requestId,
      clientId: cleanClientId,
      productId: product.id,
      productName: product.name,
      algorithm: selectedAlgorithm,
      timestamp: new Date(result.timestampMs).toISOString(),
      timestampMs: result.timestampMs,
      decision: result.decision,
      httpStatus,
      responseTimeMs,
      source,
      remaining: result.remaining,
      retryAfterMs: result.retryAfterMs,
      details: result.details,
    };

    this.logs.unshift(logEntry);
    if (this.logs.length > 2000) {
      this.logs.length = 2000;
    }

    return {
      requestId,
      allowed: result.allowed,
      decision: result.decision,
      httpStatus,
      message,
      algorithm: selectedAlgorithm,
      clientId: cleanClientId,
      product: {
        id: product.id,
        name: product.name,
        flashPrice: product.flashPrice,
      },
      limit: result.limit,
      remaining: result.remaining,
      retryAfterMs: result.retryAfterMs,
      responseTimeMs,
      timestamp: logEntry.timestamp,
      details: result.details,
    };
  }

  async simulateBurst({
    clientId = 'sim-client-1',
    productId = 'prod-101',
    algorithm,
    limit,
    windowMs,
    requestCount = 10,
    delayMs = 0,
  } = {}) {
    const count = Number(requestCount);
    if (!Number.isInteger(count) || count < 1 || count > 200) {
      throw new ValidationError('requestCount must be an integer between 1 and 200');
    }

    const stepDelay = Number(delayMs);
    if (!Number.isFinite(stepDelay) || stepDelay < 0 || stepDelay > 2000) {
      throw new ValidationError('delayMs must be between 0 and 2000');
    }

    // Apply updated configuration if provided by the simulator UI
    if (algorithm !== undefined || limit !== undefined || windowMs !== undefined) {
      this.updateConfig({ algorithm, limit, windowMs });
    }

    const activeAlgorithm = this.config.algorithm;
    const startTotalNs = process.hrtime.bigint();
    const results = [];

    for (let i = 0; i < count; i += 1) {
      const outcome = await this.processPurchase({
        clientId,
        productId,
        algorithm: activeAlgorithm,
        source: 'simulator',
      });
      results.push(outcome);

      if (stepDelay > 0 && i < count - 1) {
        await new Promise((resolve) => setTimeout(resolve, stepDelay));
      }
    }

    const totalDurationMs = Number((Number(process.hrtime.bigint() - startTotalNs) / 1e6).toFixed(3));
    const allowedCount = results.filter((r) => r.allowed).length;
    const blockedCount = results.length - allowedCount;

    return {
      summary: {
        clientId: clientId.trim(),
        productId,
        algorithm: activeAlgorithm,
        limit: this.config.limit,
        windowMs: this.config.windowMs,
        totalRequests: results.length,
        allowedCount,
        blockedCount,
        successRate: Number(((allowedCount / results.length) * 100).toFixed(2)),
        totalDurationMs,
      },
      results,
    };
  }

  getDashboardStats() {
    const totalRequests = this.logs.length;
    const allowedRequests = this.logs.filter((l) => l.decision === 'ALLOW').length;
    const blockedRequests = totalRequests - allowedRequests;
    const successRate =
      totalRequests > 0 ? Number(((allowedRequests / totalRequests) * 100).toFixed(2)) : 0;

    const avgResponseTimeMs =
      totalRequests > 0
        ? Number(
            (this.logs.reduce((acc, item) => acc + item.responseTimeMs, 0) / totalRequests).toFixed(4)
          )
        : 0;

    const clientMap = new Map();
    const algoMap = {
      [ALGORITHMS.FIXED_WINDOW]: { algorithm: ALGORITHMS.FIXED_WINDOW, total: 0, allowed: 0, blocked: 0 },
      [ALGORITHMS.SLIDING_WINDOW]: { algorithm: ALGORITHMS.SLIDING_WINDOW, total: 0, allowed: 0, blocked: 0 },
      [ALGORITHMS.TOKEN_BUCKET]: { algorithm: ALGORITHMS.TOKEN_BUCKET, total: 0, allowed: 0, blocked: 0 },
    };

    for (const entry of this.logs) {
      if (!clientMap.has(entry.clientId)) {
        clientMap.set(entry.clientId, {
          clientId: entry.clientId,
          total: 0,
          allowed: 0,
          blocked: 0,
          lastSeen: entry.timestamp,
          lastAlgorithm: entry.algorithm,
        });
      }
      const c = clientMap.get(entry.clientId);
      c.total += 1;
      if (entry.decision === 'ALLOW') {
        c.allowed += 1;
      } else {
        c.blocked += 1;
      }

      if (algoMap[entry.algorithm]) {
        algoMap[entry.algorithm].total += 1;
        if (entry.decision === 'ALLOW') {
          algoMap[entry.algorithm].allowed += 1;
        } else {
          algoMap[entry.algorithm].blocked += 1;
        }
      }
    }

    const clientStats = Array.from(clientMap.values()).map((c) => ({
      ...c,
      successRate: c.total > 0 ? Number(((c.allowed / c.total) * 100).toFixed(1)) : 0,
    }));

    return {
      totalRequests,
      allowedRequests,
      blockedRequests,
      successRate,
      avgResponseTimeMs,
      selectedAlgorithm: this.config.algorithm,
      config: this.getConfig(),
      recentActivity: this.logs.slice(0, 20),
      clientStats,
      algorithmBreakdown: Object.values(algoMap),
    };
  }

  getSlidingWindowState(clientId) {
    const sw = this.limiters[ALGORITHMS.SLIDING_WINDOW];
    const nowMs = Date.now();
    const clients = sw.getAllClientStates(nowMs);
    const selectedClient = clientId
      ? sw.getClientState(clientId, nowMs)
      : clients[0] || sw.getClientState('guest-shopper-1', nowMs);

    return {
      config: {
        limit: sw.limit,
        windowMs: sw.windowMs,
      },
      activeClient: selectedClient,
      clients,
      timestamp: new Date(nowMs).toISOString(),
    };
  }

  getLogs({ decision, algorithm, clientId, search, sort = 'newest' } = {}) {
    let filtered = [...this.logs];

    if (decision && decision !== 'ALL') {
      filtered = filtered.filter((l) => l.decision === decision);
    }
    if (algorithm && algorithm !== 'ALL') {
      filtered = filtered.filter((l) => l.algorithm === algorithm);
    }
    if (clientId) {
      const needle = clientId.toLowerCase();
      filtered = filtered.filter((l) => l.clientId.toLowerCase().includes(needle));
    }
    if (search) {
      const q = search.toLowerCase();
      filtered = filtered.filter(
        (l) =>
          l.requestId.toLowerCase().includes(q) ||
          l.clientId.toLowerCase().includes(q) ||
          l.productId.toLowerCase().includes(q) ||
          l.productName.toLowerCase().includes(q) ||
          l.algorithm.toLowerCase().includes(q)
      );
    }

    if (sort === 'oldest') {
      filtered.reverse();
    } else if (sort === 'slowest') {
      filtered.sort((a, b) => b.responseTimeMs - a.responseTimeMs);
    }

    return {
      total: filtered.length,
      logs: filtered,
    };
  }

  getBenchmarks() {
    if (!fs.existsSync(this.benchmarkResultsPath)) {
      return {
        available: false,
        message: 'Benchmark results file has not been generated yet. Run the benchmark script first.',
        results: null,
      };
    }

    const raw = fs.readFileSync(this.benchmarkResultsPath, 'utf8');
    return {
      available: true,
      results: JSON.parse(raw),
    };
  }

  resetAll() {
    Object.values(this.limiters).forEach((limiter) => limiter.reset());
    this.logs = [];
    this.requestSequence = 0;
    this.acceptedOrdersByProduct.clear();
  }
}

module.exports = {
  RateLimitService,
  ValidationError,
  ALLOWED_MESSAGE,
  BLOCKED_MESSAGE,
};
