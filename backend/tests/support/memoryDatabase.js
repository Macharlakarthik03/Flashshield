function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

const { ClientMutex } = require('../../src/algorithms/validation');

class MemoryDatabase {
  constructor() {
    this.engine = 'test-memory';
    this.initialized = false;
    this.products = [];
    this.config = null;
    this.logs = [];
    this.orderCounts = new Map();
    this.sequence = 0;
    this.limiterStates = new Map();
    this.testLimiterStates = new Map();
    this.stateMutex = new ClientMutex();
    this.configMutex = new ClientMutex();
    this.idempotencyResponses = new Map();
    this.idempotencyMutex = new ClientMutex();
  }

  async initialize(seedProducts, initialConfig) {
    if (!this.initialized) {
      this.products = clone(seedProducts);
      this.config = clone(initialConfig);
      this.initialized = true;
    }

    return {
      products: this.products.map((product) => ({
        ...clone(product),
        acceptedOrders: this.orderCounts.get(product.id) || 0,
      })),
      config: clone(this.config),
      logs: clone(this.logs.slice(-2000).reverse()),
      requestSequence: this.sequence,
    };
  }

  async healthCheck() {
    if (!this.initialized) {
      throw new Error('Test database is not initialized.');
    }
    return true;
  }

  async saveConfig(config) {
    return this.configMutex.runExclusive('global-config', async () => {
      const previousConfig = this.config;
      const prevAlgoConfig =
        previousConfig?.algorithms?.[config.algorithm] ||
        (previousConfig?.algorithm === config.algorithm ? previousConfig : null);
      this.config = clone(config);

      const windowChanged =
        prevAlgoConfig &&
        config.algorithm !== 'token-bucket' &&
        Number(prevAlgoConfig.windowMs) !== Number(config.windowMs);

      const prefix = `${config.algorithm}\u0000`;
      for (const [key, state] of this.limiterStates.entries()) {
        if (!key.startsWith(prefix)) continue;
        if (windowChanged) {
          this.limiterStates.delete(key);
        } else if (state) {
          const clamped = clone(state);
          if (config.algorithm === 'fixed-window') {
            clamped.count = Math.min(config.limit, Math.max(0, Number(clamped.count || 0)));
          } else if (config.algorithm === 'sliding-window') {
            clamped.previousCount = Math.min(
              config.limit,
              Math.max(0, Number(clamped.previousCount || 0))
            );
            clamped.currentCount = Math.min(
              config.limit,
              Math.max(0, Number(clamped.currentCount || 0))
            );
          } else if (config.algorithm === 'token-bucket') {
            clamped.tokens = Math.min(config.limit, Math.max(0, Number(clamped.tokens ?? config.limit)));
          }
          this.limiterStates.set(key, clamped);
        }
      }
    });
  }

  async getConfig() {
    return clone(this.config);
  }

  async getProducts() {
    return this.products.map((product) => ({
      ...clone(product),
      acceptedOrders: this.orderCounts.get(product.id) || 0,
    }));
  }

  async getProductById(productId) {
    const product = this.products.find((item) => item.id === productId);
    return product
      ? { ...clone(product), acceptedOrders: this.orderCounts.get(productId) || 0 }
      : null;
  }

  async createProduct(product) {
    if (this.products.some((existing) => existing.id === product.id)) {
      const error = new Error('Duplicate product id.');
      error.code = 'ER_DUP_ENTRY';
      throw error;
    }
    this.products.push(clone(product));
    return this.getProductById(product.id);
  }

  async withLimiterState(
    algorithm,
    clientId,
    evaluate,
    { idempotencyKey = null, idempotencyFingerprint = null, createResponse } = {}
  ) {
    const selectedAlgorithm = algorithm || this.config.algorithm;
    const key = `${selectedAlgorithm}\u0000${clientId}`;
    const execute = () => this.stateMutex.runExclusive(key, async () => {
      if (idempotencyKey && this.idempotencyResponses.has(idempotencyKey)) {
        const cached = this.idempotencyResponses.get(idempotencyKey);
        if (cached.fingerprint !== idempotencyFingerprint) {
          const error = new Error('Idempotency-Key was already used for a different purchase request.');
          error.statusCode = 409;
          throw error;
        }
        return {
          response: clone(cached.response),
          replayed: true,
        };
      }
      const state = this.limiterStates.has(key) ? clone(this.limiterStates.get(key)) : null;
      const outcome = await evaluate({
        state,
        config: clone(this.config),
        algorithm: selectedAlgorithm,
      });
      const savedRequest = await this.recordRequest(outcome.entry, outcome.allowed);
      this.limiterStates.set(key, clone(outcome.state));
      const response = createResponse ? createResponse(savedRequest, outcome) : null;
      if (idempotencyKey) {
        this.idempotencyResponses.set(idempotencyKey, {
          fingerprint: idempotencyFingerprint,
          response: clone(response),
        });
      }
      return {
        ...outcome,
        savedRequest,
        config: clone(this.config),
        algorithm: selectedAlgorithm,
        response,
        replayed: false,
      };
    });
    return idempotencyKey
      ? this.idempotencyMutex.runExclusive(idempotencyKey, execute)
      : execute();
  }

  async withTestLimiterState(algorithm, clientId, testConfig, evaluate, { createResponse } = {}) {
    const key = `${algorithm}\u0000${clientId}`;
    return this.stateMutex.runExclusive(`test\u0000${key}`, async () => {
      const existing = this.testLimiterStates.get(key);
      let state = existing ? clone(existing.state) : null;
      if (
        existing &&
        algorithm !== 'token-bucket' &&
        Number(existing.config?.windowMs) !== Number(testConfig.windowMs)
      ) {
        state = null;
      } else if (state) {
        if (algorithm === 'fixed-window') {
          state.count = Math.min(testConfig.limit, Math.max(0, Number(state.count || 0)));
        } else if (algorithm === 'sliding-window') {
          state.previousCount = Math.min(
            testConfig.limit,
            Math.max(0, Number(state.previousCount || 0))
          );
          state.currentCount = Math.min(
            testConfig.limit,
            Math.max(0, Number(state.currentCount || 0))
          );
        } else if (algorithm === 'token-bucket') {
          state.tokens = Math.min(
            testConfig.limit,
            Math.max(0, Number(state.tokens ?? testConfig.limit))
          );
        }
      }
      const outcome = await evaluate({
        state,
        config: clone(testConfig),
        algorithm,
      });
      const savedRequest = await this.recordRequest(outcome.entry, outcome.allowed);
      this.testLimiterStates.set(key, {
        config: clone(testConfig),
        state: clone(outcome.state),
      });
      const response = createResponse ? createResponse(savedRequest, outcome) : null;
      return {
        ...outcome,
        savedRequest,
        config: clone(testConfig),
        algorithm,
        response,
      };
    });
  }

  async getLimiterStates(algorithm) {
    return Array.from(this.limiterStates.entries())
      .filter(([key]) => key.startsWith(`${algorithm}\u0000`))
      .map(([key, state]) => ({
        clientId: key.slice(algorithm.length + 1),
        state: clone(state),
      }));
  }

  async getTestLimiterStates(algorithm) {
    return Array.from(this.testLimiterStates.entries())
      .filter(([key]) => key.startsWith(`${algorithm}\u0000`))
      .map(([key, entry]) => ({
        clientId: key.slice(algorithm.length + 1),
        config: clone(entry.config),
        state: clone(entry.state),
      }));
  }

  async recordRequest(entry, allowed) {
    this.sequence += 1;
    const requestId = `REQ-${String(this.sequence).padStart(5, '0')}`;
    this.logs.push({ ...clone(entry), requestId });
    const isIndependentTest = entry.source === 'independent-test' || entry.source === 'simulator';
    if (allowed && !isIndependentTest) {
      this.orderCounts.set(entry.productId, (this.orderCounts.get(entry.productId) || 0) + 1);
    }
    return { id: this.sequence, requestId };
  }

  async getDashboardStats() {
    const totalRequests = this.logs.length;
    const allowedRequests = this.logs.filter((log) => log.decision === 'ALLOW').length;
    const algorithmNames = ['fixed-window', 'sliding-window', 'token-bucket'];
    const algorithmBreakdown = algorithmNames.map((algorithm) => {
      const rows = this.logs.filter((log) => log.algorithm === algorithm);
      const allowed = rows.filter((log) => log.decision === 'ALLOW').length;
      return { algorithm, total: rows.length, allowed, blocked: rows.length - allowed };
    });
    const clientMap = new Map();
    for (const log of this.logs) {
      const entry = clientMap.get(log.clientId) || {
        clientId: log.clientId,
        total: 0,
        allowed: 0,
        blocked: 0,
        lastSeen: log.timestamp,
        lastAlgorithm: log.algorithm,
      };
      entry.total += 1;
      if (log.decision === 'ALLOW') entry.allowed += 1;
      else entry.blocked += 1;
      if (log.timestamp >= entry.lastSeen) {
        entry.lastSeen = log.timestamp;
        entry.lastAlgorithm = log.algorithm;
      }
      clientMap.set(log.clientId, entry);
    }

    const storefrontLogs = this.logs.filter(
      (log) => log.source === 'storefront' || log.source === 'buy-now'
    );
    const storefrontAllowed = storefrontLogs.filter((log) => log.decision === 'ALLOW').length;
    const testLogs = this.logs.filter(
      (log) => log.source === 'independent-test' || log.source === 'simulator'
    );
    const testAllowed = testLogs.filter((log) => log.decision === 'ALLOW').length;

    return {
      totalRequests,
      allowedRequests,
      blockedRequests: totalRequests - allowedRequests,
      successRate: totalRequests
        ? Number(((allowedRequests / totalRequests) * 100).toFixed(2))
        : 0,
      avgResponseTimeMs: totalRequests
        ? Number((this.logs.reduce((sum, log) => sum + log.responseTimeMs, 0) / totalRequests).toFixed(4))
        : 0,
      selectedAlgorithm: this.config.algorithm,
      config: clone(this.config),
      storefrontStats: {
        total: storefrontLogs.length,
        allowed: storefrontAllowed,
        blocked: storefrontLogs.length - storefrontAllowed,
      },
      testStats: {
        total: testLogs.length,
        allowed: testAllowed,
        blocked: testLogs.length - testAllowed,
      },
      recentActivity: clone(this.logs.slice(-20).reverse()),
      clientStats: Array.from(clientMap.values()).map((entry) => ({
        ...entry,
        successRate: entry.total
          ? Number(((entry.allowed / entry.total) * 100).toFixed(1))
          : 0,
      })).reverse(),
      algorithmBreakdown,
    };
  }

  async getRequestLogs({ decision, algorithm, source, clientId, search, sort, page, pageSize }) {
    let rows = this.logs.filter((log) => {
      const matchesSource =
        !source ||
        source === 'ALL' ||
        (source === 'storefront'
          ? log.source === 'storefront' || log.source === 'buy-now'
          : source === 'test'
            ? log.source === 'independent-test' || log.source === 'simulator'
            : log.source === source);
      const matchesSearch = !search || [
        log.requestId,
        log.clientId,
        log.productId,
        log.productName,
        log.algorithm,
      ].some((value) => value.toLowerCase().includes(search.toLowerCase()));
      return (
        (!decision || decision === 'ALL' || log.decision === decision) &&
        (!algorithm || algorithm === 'ALL' || log.algorithm === algorithm) &&
        matchesSource &&
        (!clientId || log.clientId.toLowerCase().includes(clientId.toLowerCase())) &&
        matchesSearch
      );
    });
    if (sort === 'oldest') rows = [...rows];
    else if (sort === 'slowest') {
      rows = [...rows].sort((a, b) => b.responseTimeMs - a.responseTimeMs);
    } else {
      rows = [...rows].reverse();
    }
    const totalRecords = rows.length;
    const totalPages = Math.max(1, Math.ceil(totalRecords / pageSize));
    const currentPage = Math.min(page, totalPages);
    const offset = (currentPage - 1) * pageSize;
    return {
      logs: clone(rows.slice(offset, offset + pageSize)),
      total: totalRecords,
      totalRecords,
      page: currentPage,
      pageSize,
      totalPages,
      hasNextPage: currentPage < totalPages,
      hasPreviousPage: currentPage > 1,
      nextPage: currentPage < totalPages ? currentPage + 1 : null,
      previousPage: currentPage > 1 ? currentPage - 1 : null,
    };
  }

  async resetOperationalData() {
    this.logs = [];
    this.orderCounts.clear();
    this.sequence = 0;
    this.limiterStates.clear();
    this.testLimiterStates.clear();
  }

  async close() {}
}

module.exports = MemoryDatabase;
