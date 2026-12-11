const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { ALGORITHMS, createRateLimiter } = require('../algorithms');
const { ClientMutex } = require('../algorithms/validation');
const MysqlDatabase = require('../database/mysqlDatabase');
const DatabaseUnavailableError = require('../database/databaseUnavailableError');

const ALLOWED_MESSAGE = 'Your purchase request has been accepted for processing.';
const BLOCKED_MESSAGE = 'Too many requests! Please try again later.';

const VALID_ALGORITHMS = new Set(Object.values(ALGORITHMS));
const VALID_SOURCES = new Set(['ALL', 'storefront', 'test', 'independent-test', 'simulator', 'buy-now']);

class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
    this.statusCode = 400;
  }
}

class ConflictError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConflictError';
    this.statusCode = 409;
  }
}

function positiveIntegerParam(value, defaultValue, name, maximum) {
  if (value === undefined) {
    return defaultValue;
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum) {
    throw new ValidationError(`${name} must be an integer between 1 and ${maximum}`);
  }
  return parsed;
}

function buildDefaultAlgorithmsMap(baseConfig) {
  const limit = Number(baseConfig?.limit || 5);
  const windowMs = Number(baseConfig?.windowMs || 10000);
  const refillRatePerSec = Number(
    baseConfig?.refillRatePerSec || Number((limit / (windowMs / 1000)).toFixed(6))
  );
  const updatedAt = baseConfig?.updatedAt || new Date().toISOString();

  return {
    [ALGORITHMS.FIXED_WINDOW]: {
      limit,
      windowMs,
      updatedAt,
      ...(baseConfig?.algorithms?.[ALGORITHMS.FIXED_WINDOW] || {}),
    },
    [ALGORITHMS.SLIDING_WINDOW]: {
      limit,
      windowMs,
      updatedAt,
      ...(baseConfig?.algorithms?.[ALGORITHMS.SLIDING_WINDOW] || {}),
    },
    [ALGORITHMS.TOKEN_BUCKET]: {
      capacity: limit,
      refillRatePerSec,
      windowMs,
      updatedAt,
      ...(baseConfig?.algorithms?.[ALGORITHMS.TOKEN_BUCKET] || {}),
    },
  };
}

function normalizeConfig(rawConfig, fallback) {
  const base = rawConfig || fallback;
  const algorithm = VALID_ALGORITHMS.has(base.algorithm) ? base.algorithm : ALGORITHMS.SLIDING_WINDOW;
  const algorithms = buildDefaultAlgorithmsMap(base);
  const activeAlgoSettings = algorithms[algorithm];

  const limit =
    algorithm === ALGORITHMS.TOKEN_BUCKET
      ? Number(base.limit || activeAlgoSettings.capacity || 5)
      : Number(base.limit || activeAlgoSettings.limit || 5);

  const windowMs = Number(base.windowMs || activeAlgoSettings.windowMs || 10000);
  const refillRatePerSec =
    algorithm === ALGORITHMS.TOKEN_BUCKET
      ? Number(base.refillRatePerSec || activeAlgoSettings.refillRatePerSec || 0.5)
      : Number(base.refillRatePerSec || Number((limit / (windowMs / 1000)).toFixed(6)));

  return {
    algorithm,
    limit,
    windowMs,
    refillRatePerSec,
    updatedAt: base.updatedAt || activeAlgoSettings.updatedAt || new Date().toISOString(),
    algorithms,
  };
}

class RateLimitService {
  constructor({ productsPath, benchmarkResultsPath, database, now = () => Date.now() } = {}) {
    this.productsPath = productsPath || path.join(__dirname, '../data/products.json');
    // Repo-level results are used when present (local dev / monorepo). When only /backend is
    // deployed (Railway root directory), fall back to the copy bundled inside backend/.
    const repoResultsPath = path.join(__dirname, '../../../benchmarks/results/benchmark-results.json');
    const bundledResultsPath = path.join(__dirname, '../../benchmarks/benchmark-results.json');
    this.benchmarkResultsPath =
      benchmarkResultsPath || (fs.existsSync(repoResultsPath) ? repoResultsPath : bundledResultsPath);

    this.products = [];
    const initialIso = new Date(now()).toISOString();
    this.config = normalizeConfig({
      algorithm: ALGORITHMS.SLIDING_WINDOW,
      limit: 5,
      windowMs: 10000,
      refillRatePerSec: 0.5,
      updatedAt: initialIso,
    });

    this.database = database || new MysqlDatabase();
    this.now = now;
    this.initialized = false;
    this.initializationError = null;
    this.initializationPromise = null;
    this.policyMutex = new ClientMutex();
    this.limiters = this._buildLimiters(this.config);
  }

  async initialize() {
    if (this.initialized) {
      return;
    }
    if (this.initializationPromise) {
      return this.initializationPromise;
    }

    this.initializationPromise = (async () => {
      try {
        const seedProducts = JSON.parse(fs.readFileSync(this.productsPath, 'utf8'));
        const state = await this.database.initialize(seedProducts, this.config);

        this.products = state.products;
        this.config = normalizeConfig(state.config, this.config);
        this.limiters = this._buildLimiters(this.config);
        this.initialized = true;
        this.initializationError = null;
      } catch (error) {
        this.initializationError = error;
        throw error;
      } finally {
        this.initializationPromise = null;
      }
    })();
    return this.initializationPromise;
  }

  ensureInitialized() {
    if (!this.initialized) {
      if (this.initializationError) {
        throw this.initializationError;
      }
      throw new DatabaseUnavailableError(
        'FlashShield is waiting for MySQL. Configure backend/.env and confirm MySQL is running.'
      );
    }
  }

  async checkDatabase() {
    if (!this.initialized) {
      await this.initialize();
      return true;
    }
    return this.database.healthCheck();
  }

  _buildLimiters(config) {
    const fwCfg = config.algorithms?.[ALGORITHMS.FIXED_WINDOW] || config;
    const swCfg = config.algorithms?.[ALGORITHMS.SLIDING_WINDOW] || config;
    const tbCfg = config.algorithms?.[ALGORITHMS.TOKEN_BUCKET] || config;

    return {
      [ALGORITHMS.FIXED_WINDOW]: createRateLimiter(ALGORITHMS.FIXED_WINDOW, {
        limit: config.algorithm === ALGORITHMS.FIXED_WINDOW ? config.limit : fwCfg.limit,
        windowMs: config.algorithm === ALGORITHMS.FIXED_WINDOW ? config.windowMs : fwCfg.windowMs,
        now: this.now,
      }),
      [ALGORITHMS.SLIDING_WINDOW]: createRateLimiter(ALGORITHMS.SLIDING_WINDOW, {
        limit: config.algorithm === ALGORITHMS.SLIDING_WINDOW ? config.limit : swCfg.limit,
        windowMs: config.algorithm === ALGORITHMS.SLIDING_WINDOW ? config.windowMs : swCfg.windowMs,
        now: this.now,
      }),
      [ALGORITHMS.TOKEN_BUCKET]: createRateLimiter(ALGORITHMS.TOKEN_BUCKET, {
        capacity: config.algorithm === ALGORITHMS.TOKEN_BUCKET ? config.limit : tbCfg.capacity,
        refillRatePerSec:
          config.algorithm === ALGORITHMS.TOKEN_BUCKET
            ? config.refillRatePerSec
            : tbCfg.refillRatePerSec,
        windowMs: config.algorithm === ALGORITHMS.TOKEN_BUCKET ? config.windowMs : tbCfg.windowMs,
        now: this.now,
      }),
    };
  }

  _buildLimiterForConfig(algorithm, algoConfig) {
    if (algorithm === ALGORITHMS.TOKEN_BUCKET) {
      return createRateLimiter(ALGORITHMS.TOKEN_BUCKET, {
        capacity: algoConfig.limit || algoConfig.capacity,
        refillRatePerSec: algoConfig.refillRatePerSec,
        windowMs: algoConfig.windowMs,
        now: this.now,
      });
    }
    return createRateLimiter(algorithm, {
      limit: algoConfig.limit,
      windowMs: algoConfig.windowMs,
      now: this.now,
    });
  }

  _syncConfig(config) {
    const normalized = normalizeConfig(config, this.config);
    if (JSON.stringify(this.config) !== JSON.stringify(normalized)) {
      this.config = normalized;
      this.limiters = this._buildLimiters(normalized);
    }
  }

  async refreshConfig() {
    this.ensureInitialized();
    const config = await this.database.getConfig();
    this._syncConfig(config);
    return JSON.parse(JSON.stringify(this.config));
  }

  async getProducts() {
    this.ensureInitialized();
    return this.database.getProducts();
  }

  async getProductById(productId) {
    this.ensureInitialized();
    return this.database.getProductById(productId);
  }

  async createProduct(input = {}) {
    this.ensureInitialized();
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new ValidationError('Product data must be an object.');
    }

    const stringField = (field, maximum) => {
      if (typeof input[field] !== 'string' || input[field].trim().length === 0) {
        throw new ValidationError(`${field} is required.`);
      }
      const value = input[field].trim();
      if (value.length > maximum) {
        throw new ValidationError(`${field} must be at most ${maximum} characters.`);
      }
      return value;
    };

    const id = stringField('id', 64);
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) {
      throw new ValidationError('id may contain only letters, numbers, underscores, and hyphens.');
    }
    const name = stringField('name', 255);
    const category = stringField('category', 100);
    const badge = stringField('badge', 100);
    const image = stringField('image', 512);
    const description = stringField('description', 16000);
    const originalPrice = Number(input.originalPrice);
    const flashPrice = Number(input.flashPrice);
    const discountPercent = Number(input.discountPercent);
    const stockAvailable = Number(input.stockAvailable);
    const maxPrice = 9999999999.99;
    if (!Number.isFinite(originalPrice) || originalPrice <= 0 || originalPrice > maxPrice) {
      throw new ValidationError(`originalPrice must be greater than zero and at most ${maxPrice}.`);
    }
    if (
      !Number.isFinite(flashPrice) ||
      flashPrice < 0 ||
      flashPrice > originalPrice ||
      flashPrice > maxPrice
    ) {
      throw new ValidationError('flashPrice must be between zero and originalPrice.');
    }
    if (!Number.isInteger(discountPercent) || discountPercent < 0 || discountPercent > 100) {
      throw new ValidationError('discountPercent must be an integer between 0 and 100.');
    }
    if (!Number.isSafeInteger(stockAvailable) || stockAvailable < 0 || stockAvailable > 2147483647) {
      throw new ValidationError('stockAvailable must be an integer between 0 and 2147483647.');
    }

    const product = {
      id,
      name,
      category,
      originalPrice,
      flashPrice,
      discountPercent,
      stockAvailable,
      badge,
      image,
      description,
    };
    try {
      const created = await this.database.createProduct(product);
      this.products = [...this.products.filter((item) => item.id !== created.id), created];
      return created;
    } catch (error) {
      if (error.code === 'ER_DUP_ENTRY') {
        throw new ConflictError(`A product with id "${id}" already exists.`);
      }
      throw error;
    }
  }

  getConfig() {
    this.ensureInitialized();
    return JSON.parse(JSON.stringify(this.config));
  }

  _validateAlgorithmConfig(algorithm, rawInput = {}, fallbackConfig = this.config) {
    if (!VALID_ALGORITHMS.has(algorithm)) {
      throw new ValidationError(
        `Invalid algorithm "${algorithm}". Choose one of: ${Array.from(VALID_ALGORITHMS).join(', ')}`
      );
    }

    const prevAlgo = fallbackConfig.algorithms?.[algorithm] || {};

    if (algorithm === ALGORITHMS.TOKEN_BUCKET) {
      const rawCapacity =
        rawInput.capacity !== undefined
          ? rawInput.capacity
          : rawInput.limit !== undefined
            ? rawInput.limit
            : prevAlgo.capacity !== undefined
              ? prevAlgo.capacity
              : fallbackConfig.limit;
      const capacity = Number(rawCapacity);
      if (!Number.isInteger(capacity) || capacity <= 0 || capacity > 10000) {
        throw new ValidationError('capacity must be a positive integer between 1 and 10000');
      }

      let windowMs = rawInput.windowMs !== undefined ? Number(rawInput.windowMs) : undefined;
      if (windowMs !== undefined && (!Number.isFinite(windowMs) || windowMs < 100 || windowMs > 3600000)) {
        throw new ValidationError('windowMs must be between 100 and 3600000 milliseconds');
      }

      let refillRatePerSec;
      if (
        rawInput.refillRatePerSec !== undefined &&
        rawInput.refillRatePerSec !== null &&
        rawInput.refillRatePerSec !== ''
      ) {
        refillRatePerSec = Number(rawInput.refillRatePerSec);
      } else if (windowMs !== undefined) {
        refillRatePerSec = Number((capacity / (windowMs / 1000)).toFixed(6));
      } else if (prevAlgo.refillRatePerSec !== undefined) {
        refillRatePerSec = Number(prevAlgo.refillRatePerSec);
      } else {
        refillRatePerSec = Number(fallbackConfig.refillRatePerSec);
      }

      if (!Number.isFinite(refillRatePerSec) || refillRatePerSec <= 0 || refillRatePerSec > 100000) {
        throw new ValidationError('refillRatePerSec must be a positive number between 0.001 and 100000');
      }

      const derivedWindowMs =
        windowMs !== undefined
          ? windowMs
          : Math.max(100, Math.min(3600000, Math.round((capacity / refillRatePerSec) * 1000)));

      return {
        limit: capacity,
        capacity,
        refillRatePerSec,
        windowMs: derivedWindowMs,
      };
    }

    const rawLimit =
      rawInput.limit !== undefined
        ? rawInput.limit
        : prevAlgo.limit !== undefined
          ? prevAlgo.limit
          : fallbackConfig.limit;
    const limit = Number(rawLimit);
    if (!Number.isInteger(limit) || limit <= 0 || limit > 10000) {
      throw new ValidationError('limit must be a positive integer between 1 and 10000');
    }

    const rawWindowMs =
      rawInput.windowMs !== undefined
        ? rawInput.windowMs
        : prevAlgo.windowMs !== undefined
          ? prevAlgo.windowMs
          : fallbackConfig.windowMs;
    const windowMs = Number(rawWindowMs);
    if (!Number.isFinite(windowMs) || windowMs < 100 || windowMs > 3600000) {
      throw new ValidationError('windowMs must be between 100 and 3600000 milliseconds');
    }

    return {
      limit,
      windowMs,
      refillRatePerSec: Number((limit / (windowMs / 1000)).toFixed(6)),
    };
  }

  /**
   * Globally activates one rate-limiting algorithm and persists its configuration in MySQL.
   * Serialized via policyMutex and MySQL row lock so concurrent activation requests resolve safely.
   */
  async activatePolicy({ algorithm, limit, windowMs, capacity, refillRatePerSec } = {}) {
    return this.policyMutex.runExclusive('global-policy', async () => {
      const current = await this.refreshConfig();
      const targetAlgorithm = algorithm !== undefined ? algorithm : current.algorithm;
      const validated = this._validateAlgorithmConfig(
        targetAlgorithm,
        { limit, windowMs, capacity, refillRatePerSec },
        current
      );
      const updatedAt = new Date().toISOString();

      const nextAlgorithms = {
        ...current.algorithms,
        [targetAlgorithm]:
          targetAlgorithm === ALGORITHMS.TOKEN_BUCKET
            ? {
                capacity: validated.capacity,
                refillRatePerSec: validated.refillRatePerSec,
                windowMs: validated.windowMs,
                updatedAt,
              }
            : {
                limit: validated.limit,
                windowMs: validated.windowMs,
                updatedAt,
              },
      };

      const nextConfig = {
        algorithm: targetAlgorithm,
        limit: validated.limit,
        windowMs: validated.windowMs,
        refillRatePerSec: validated.refillRatePerSec,
        updatedAt,
        algorithms: nextAlgorithms,
      };

      await this.database.saveConfig(nextConfig);
      this._syncConfig(nextConfig);
      return this.getConfig();
    });
  }

  async updateConfig(payload = {}) {
    return this.activatePolicy(payload);
  }

  async processPurchase({
    clientId,
    productId,
    algorithm,
    source = 'storefront',
    idempotencyKey,
  } = {}) {
    this.ensureInitialized();
    if (typeof clientId !== 'string' || clientId.trim().length === 0 || clientId.trim().length > 128) {
      throw new ValidationError('clientId is required and must contain between 1 and 128 characters');
    }
    const cleanClientId = clientId.trim();

    if (typeof productId !== 'string' || productId.trim().length === 0) {
      throw new ValidationError('productId is required');
    }
    const product = await this.getProductById(productId.trim());
    if (!product) {
      throw new ValidationError(`Unknown productId "${productId}"`);
    }

    let cleanIdempotencyKey = null;
    if (idempotencyKey !== undefined && idempotencyKey !== null) {
      if (
        typeof idempotencyKey !== 'string' ||
        idempotencyKey.trim().length === 0 ||
        idempotencyKey.trim().length > 128
      ) {
        throw new ValidationError('Idempotency-Key must contain between 1 and 128 characters.');
      }
      cleanIdempotencyKey = idempotencyKey.trim();
    }

    if (algorithm !== undefined && algorithm !== null && !VALID_ALGORITHMS.has(algorithm)) {
      throw new ValidationError(`Invalid algorithm "${algorithm}"`);
    }
    const idempotencyFingerprint = cleanIdempotencyKey
      ? createHash('sha256')
          .update(
            JSON.stringify({
              clientId: cleanClientId,
              productId: product.id,
              algorithm: algorithm || null,
              source,
            })
          )
          .digest('hex')
      : null;

    const outcome = await this.database.withLimiterState(
      algorithm || null,
      cleanClientId,
      async ({ state, config, algorithm: selectedAlgorithm }) => {
        this._syncConfig(config);
        const limiter = this.limiters[selectedAlgorithm];
        limiter.restoreClientState(cleanClientId, state);

        let result;
        let responseTimeMs;
        let nextState;
        try {
          const startNs = process.hrtime.bigint();
          result = await limiter.allowRequestAsync(cleanClientId, this.now());
          responseTimeMs = Number((Number(process.hrtime.bigint() - startNs) / 1e6).toFixed(4));
          nextState = limiter.serializeClientState(cleanClientId);
        } finally {
          limiter.reset(cleanClientId);
        }

        const httpStatus = result.allowed ? 200 : 429;
        const entry = {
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

        return {
          state: nextState,
          entry,
          allowed: result.allowed,
          result,
          responseTimeMs,
          httpStatus,
        };
      },
      {
        idempotencyKey: cleanIdempotencyKey,
        idempotencyFingerprint,
        createResponse: (savedRequest, evaluation) => {
          const result = evaluation.result;
          return {
            requestId: savedRequest.requestId,
            allowed: result.allowed,
            decision: result.decision,
            httpStatus: evaluation.httpStatus,
            message: result.allowed ? ALLOWED_MESSAGE : BLOCKED_MESSAGE,
            algorithm: result.algorithm,
            clientId: cleanClientId,
            product: {
              id: product.id,
              name: product.name,
              flashPrice: product.flashPrice,
            },
            limit: result.limit,
            remaining: result.remaining,
            retryAfterMs: result.retryAfterMs,
            responseTimeMs: evaluation.responseTimeMs,
            timestamp: new Date(result.timestampMs).toISOString(),
            details: result.details,
          };
        },
      }
    );

    return outcome.response;
  }

  /**
   * Executes an independent algorithm test in complete isolation from Storefront counters
   * and without modifying the globally active Storefront policy in MySQL.
   */
  async runIndependentTest({
    algorithm,
    clientId = 'test-client-1',
    productId = 'prod-101',
    limit,
    windowMs,
    capacity,
    refillRatePerSec,
    source = 'independent-test',
  } = {}) {
    const current = await this.refreshConfig();
    if (!VALID_ALGORITHMS.has(algorithm)) {
      throw new ValidationError(
        `Invalid algorithm "${algorithm}". Choose one of: ${Array.from(VALID_ALGORITHMS).join(', ')}`
      );
    }
    if (typeof clientId !== 'string' || clientId.trim().length === 0 || clientId.trim().length > 128) {
      throw new ValidationError('clientId is required and must contain between 1 and 128 characters');
    }
    const cleanClientId = clientId.trim();

    if (typeof productId !== 'string' || productId.trim().length === 0) {
      throw new ValidationError('productId is required');
    }
    const product = await this.getProductById(productId.trim());
    if (!product) {
      throw new ValidationError(`Unknown productId "${productId}"`);
    }

    const testConfig = this._validateAlgorithmConfig(
      algorithm,
      { limit, windowMs, capacity, refillRatePerSec },
      current
    );

    const outcome = await this.database.withTestLimiterState(
      algorithm,
      cleanClientId,
      testConfig,
      async ({ state }) => {
        const limiter = this._buildLimiterForConfig(algorithm, testConfig);
        limiter.restoreClientState(cleanClientId, state);

        let result;
        let responseTimeMs;
        let nextState;
        try {
          const startNs = process.hrtime.bigint();
          result = await limiter.allowRequestAsync(cleanClientId, this.now());
          responseTimeMs = Number((Number(process.hrtime.bigint() - startNs) / 1e6).toFixed(4));
          nextState = limiter.serializeClientState(cleanClientId);
        } finally {
          limiter.reset(cleanClientId);
        }

        const httpStatus = result.allowed ? 200 : 429;
        const entry = {
          clientId: cleanClientId,
          productId: product.id,
          productName: product.name,
          algorithm,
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

        return {
          state: nextState,
          entry,
          allowed: result.allowed,
          result,
          responseTimeMs,
          httpStatus,
        };
      },
      {
        createResponse: (savedRequest, evaluation) => {
          const result = evaluation.result;
          return {
            requestId: savedRequest.requestId,
            allowed: result.allowed,
            decision: result.decision,
            httpStatus: evaluation.httpStatus,
            message: result.allowed ? ALLOWED_MESSAGE : BLOCKED_MESSAGE,
            algorithm: result.algorithm,
            globalActiveAlgorithm: current.algorithm,
            source,
            clientId: cleanClientId,
            product: {
              id: product.id,
              name: product.name,
              flashPrice: product.flashPrice,
            },
            limit: result.limit,
            remaining: result.remaining,
            retryAfterMs: result.retryAfterMs,
            responseTimeMs: evaluation.responseTimeMs,
            timestamp: new Date(result.timestampMs).toISOString(),
            details: result.details,
          };
        },
      }
    );

    return outcome.response;
  }

  async simulateBurst({
    clientId = 'sim-client-1',
    productId = 'prod-101',
    algorithm,
    limit,
    windowMs,
    capacity,
    refillRatePerSec,
    requestCount = 10,
    delayMs = 0,
  } = {}) {
    const current = await this.refreshConfig();
    const count = Number(requestCount);
    if (!Number.isInteger(count) || count < 1 || count > 200) {
      throw new ValidationError('requestCount must be an integer between 1 and 200');
    }

    const stepDelay = Number(delayMs);
    if (!Number.isFinite(stepDelay) || stepDelay < 0 || stepDelay > 2000) {
      throw new ValidationError('delayMs must be between 0 and 2000');
    }

    const targetAlgorithm = algorithm || current.algorithm;
    const validatedConfig = this._validateAlgorithmConfig(
      targetAlgorithm,
      { limit, windowMs, capacity, refillRatePerSec },
      current
    );

    // Independent simulation NEVER mutates the globally active Storefront policy
    const startTotalNs = process.hrtime.bigint();
    const results = [];

    for (let i = 0; i < count; i += 1) {
      const outcome = await this.runIndependentTest({
        clientId,
        productId,
        algorithm: targetAlgorithm,
        limit: validatedConfig.limit,
        windowMs: validatedConfig.windowMs,
        capacity: validatedConfig.capacity,
        refillRatePerSec: validatedConfig.refillRatePerSec,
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
        algorithm: targetAlgorithm,
        globalActiveAlgorithm: current.algorithm,
        limit: validatedConfig.limit,
        windowMs: validatedConfig.windowMs,
        refillRatePerSec: validatedConfig.refillRatePerSec,
        totalRequests: results.length,
        allowedCount,
        blockedCount,
        successRate: Number(((allowedCount / results.length) * 100).toFixed(2)),
        totalDurationMs,
      },
      results,
    };
  }

  async getDashboardStats() {
    this.ensureInitialized();
    const dashboard = await this.database.getDashboardStats();
    this._syncConfig(dashboard.config);
    dashboard.config = this.getConfig();
    dashboard.selectedAlgorithm = dashboard.config.algorithm;
    return dashboard;
  }

  async getAlgorithmState(algorithm, { clientId, scope = 'test' } = {}) {
    if (!VALID_ALGORITHMS.has(algorithm)) {
      throw new ValidationError(`Unsupported algorithm "${algorithm}"`);
    }
    if (!['storefront', 'test'].includes(scope)) {
      throw new ValidationError('scope must be storefront or test');
    }

    const config = await this.refreshConfig();
    const nowMs = this.now();
    const savedAlgoConfig = config.algorithms?.[algorithm] || config;
    let effectiveConfig =
      algorithm === ALGORITHMS.TOKEN_BUCKET
        ? {
            limit: savedAlgoConfig.capacity || config.limit,
            capacity: savedAlgoConfig.capacity || config.limit,
            refillRatePerSec: savedAlgoConfig.refillRatePerSec || config.refillRatePerSec,
            windowMs: savedAlgoConfig.windowMs || config.windowMs,
          }
        : {
            limit: savedAlgoConfig.limit || config.limit,
            windowMs: savedAlgoConfig.windowMs || config.windowMs,
          };

    const persistedStates =
      scope === 'test'
        ? await this.database.getTestLimiterStates(algorithm)
        : await this.database.getLimiterStates(algorithm);

    if (scope === 'test' && clientId) {
      const match = persistedStates.find((item) => item.clientId === clientId);
      if (match && match.config) {
        effectiveConfig = match.config;
      }
    }

    const limiter = this._buildLimiterForConfig(algorithm, effectiveConfig);
    for (const persisted of persistedStates) {
      try {
        limiter.restoreClientState(persisted.clientId, persisted.state);
      } catch {
        // Ignore stale incompatible snapshots when inspecting
      }
    }

    const clientIds = persistedStates.map((item) => item.clientId);
    const targetClientId = clientId || clientIds[0] || 'guest-shopper-1';
    const activeClient = limiter.getClientState(targetClientId, nowMs);

    return {
      algorithm,
      scope,
      globalActiveAlgorithm: config.algorithm,
      isGloballyActive: config.algorithm === algorithm,
      config: effectiveConfig,
      activeClient,
      clients: clientIds.map((id) => limiter.getClientState(id, nowMs)),
      timestamp: new Date(nowMs).toISOString(),
    };
  }

  async getSlidingWindowState(clientId, scope) {
    const config = await this.refreshConfig();
    const nowMs = this.now();

    const storefrontStates = await this.database.getLimiterStates(ALGORITHMS.SLIDING_WINDOW);
    const testStates = await this.database.getTestLimiterStates(ALGORITHMS.SLIDING_WINDOW);

    const hasStorefrontClient =
      clientId && storefrontStates.some((item) => item.clientId === clientId);
    const testEntry = clientId ? testStates.find((item) => item.clientId === clientId) : null;

    const useTestScope =
      scope === 'test' || (scope !== 'storefront' && !hasStorefrontClient && Boolean(testEntry));

    const effectiveConfig =
      useTestScope && testEntry?.config
        ? testEntry.config
        : {
            limit: config.algorithms?.[ALGORITHMS.SLIDING_WINDOW]?.limit || config.limit,
            windowMs: config.algorithms?.[ALGORITHMS.SLIDING_WINDOW]?.windowMs || config.windowMs,
          };

    const sw = createRateLimiter(ALGORITHMS.SLIDING_WINDOW, {
      limit: effectiveConfig.limit,
      windowMs: effectiveConfig.windowMs,
      now: this.now,
    });

    const sourceRows = useTestScope ? testStates : storefrontStates;
    for (const persisted of sourceRows) {
      try {
        sw.restoreClientState(persisted.clientId, persisted.state);
      } catch {
        // Ignore stale snapshot if config changed
      }
    }

    const clients = sw.getAllClientStates(nowMs);
    const selectedClient = clientId
      ? sw.getClientState(clientId, nowMs)
      : clients[0] || sw.getClientState('guest-shopper-1', nowMs);

    return {
      scope: useTestScope ? 'test' : 'storefront',
      globalActiveAlgorithm: config.algorithm,
      config: {
        limit: effectiveConfig.limit,
        windowMs: effectiveConfig.windowMs,
      },
      activeClient: selectedClient,
      clients,
      timestamp: new Date(nowMs).toISOString(),
    };
  }

  async getLogs({ decision, algorithm, source, clientId, search, sort = 'newest', page, pageSize } = {}) {
    this.ensureInitialized();
    const normalizedPage = positiveIntegerParam(page, 1, 'page', 1000000);
    const normalizedPageSize = positiveIntegerParam(pageSize, 25, 'pageSize', 100);
    if (decision && !['ALL', 'ALLOW', 'BLOCK'].includes(decision)) {
      throw new ValidationError('decision must be ALL, ALLOW, or BLOCK');
    }
    if (algorithm && algorithm !== 'ALL' && !VALID_ALGORITHMS.has(algorithm)) {
      throw new ValidationError('algorithm is not supported');
    }
    if (source && !VALID_SOURCES.has(source)) {
      throw new ValidationError('source must be ALL, storefront, test, independent-test, or simulator');
    }
    if (!['newest', 'oldest', 'slowest'].includes(sort)) {
      throw new ValidationError('sort must be newest, oldest, or slowest');
    }
    for (const [value, name, maxLength] of [
      [clientId, 'clientId', 128],
      [search, 'search', 255],
    ]) {
      if (value !== undefined && (typeof value !== 'string' || value.length > maxLength)) {
        throw new ValidationError(`${name} must be a string of at most ${maxLength} characters`);
      }
    }
    return this.database.getRequestLogs({
      decision,
      algorithm,
      source,
      clientId,
      search,
      sort,
      page: normalizedPage,
      pageSize: normalizedPageSize,
    });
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

  async resetAll() {
    this.ensureInitialized();
    await this.database.resetOperationalData();
    Object.values(this.limiters).forEach((limiter) => limiter.reset());
  }
}

module.exports = {
  RateLimitService,
  ValidationError,
  ConflictError,
  ALLOWED_MESSAGE,
  BLOCKED_MESSAGE,
};
