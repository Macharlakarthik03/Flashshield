const mysql = require('mysql2/promise');
const DatabaseUnavailableError = require('./databaseUnavailableError');

const CONNECTION_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'EHOSTUNREACH',
  'EPIPE',
  'ETIMEDOUT',
  'ENOTFOUND',
  'ER_ACCESS_DENIED_ERROR',
  'ER_BAD_DB_ERROR',
  'ER_CON_COUNT_ERROR',
  'ER_TOO_MANY_USER_CONNECTIONS',
  'ER_SERVER_SHUTDOWN',
  'ER_SERVER_GONE_ERROR',
  'ER_SERVER_LOST',
  'ER_LOCK_DEADLOCK',
  'ER_LOCK_WAIT_TIMEOUT',
  'PROTOCOL_CONNECTION_LOST',
  'PROTOCOL_SEQUENCE_TIMEOUT',
  'PROTOCOL_ENQUEUE_AFTER_QUIT',
  'PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR',
]);

const LIMITER_STATE_RETENTION_GRACE_MS = 60_000;
const LIMITER_STATE_GC_BATCH_SIZE = 500;

function getLimiterStateExpiryMs(algorithm, state, config) {
  let expiresAtMs;
  if (algorithm === 'fixed-window') {
    expiresAtMs = ((state.windowId + 1) * config.windowMs) + LIMITER_STATE_RETENTION_GRACE_MS;
  } else if (algorithm === 'sliding-window') {
    expiresAtMs = ((state.windowId + 2) * config.windowMs) + LIMITER_STATE_RETENTION_GRACE_MS;
  } else if (algorithm === 'token-bucket') {
    expiresAtMs =
      state.lastRefillMs +
      ((config.limit / config.refillRatePerSec) * 1000) +
      LIMITER_STATE_RETENTION_GRACE_MS;
  } else {
    throw new RangeError(`Cannot calculate expiry for limiter algorithm "${algorithm}".`);
  }

  if (!Number.isFinite(expiresAtMs)) {
    return Number.MAX_SAFE_INTEGER;
  }
  return Math.min(Number.MAX_SAFE_INTEGER, Math.ceil(expiresAtMs));
}

function mapProduct(row) {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    originalPrice: Number(row.original_price),
    flashPrice: Number(row.flash_price),
    discountPercent: Number(row.discount_percent),
    stockAvailable: Number(row.stock_available),
    badge: row.badge,
    image: row.image_url,
    description: row.description,
    acceptedOrders: Number(row.accepted_orders || 0),
  };
}

function mapLog(row) {
  const timestamp = row.request_timestamp instanceof Date
    ? row.request_timestamp
    : new Date(`${row.request_timestamp}Z`);

  return {
    requestId: row.request_id,
    clientId: row.client_id,
    productId: row.product_id,
    productName: row.product_name,
    algorithm: row.algorithm,
    timestamp: timestamp.toISOString(),
    timestampMs: Number(row.timestamp_ms),
    decision: row.decision,
    httpStatus: Number(row.http_status),
    responseTimeMs: Number(row.response_time_ms),
    source: row.source,
    remaining: Number(row.remaining),
    retryAfterMs: Number(row.retry_after_ms),
    idempotencyKey: row.idempotency_key || null,
    details: typeof row.details === 'string' ? JSON.parse(row.details) : row.details,
  };
}

function clampLimiterStateForConfig(algorithm, state, config) {
  if (!state) return null;
  if (algorithm === 'fixed-window') {
    return {
      windowId: state.windowId,
      count: Math.min(config.limit, Math.max(0, Number(state.count || 0))),
    };
  }
  if (algorithm === 'sliding-window') {
    return {
      windowId: state.windowId,
      previousCount: Math.min(config.limit, Math.max(0, Number(state.previousCount || 0))),
      currentCount: Math.min(config.limit, Math.max(0, Number(state.currentCount || 0))),
    };
  }
  if (algorithm === 'token-bucket') {
    return {
      tokens: Math.min(config.limit, Math.max(0, Number(state.tokens ?? config.limit))),
      lastRefillMs: Number(state.lastRefillMs || 0),
    };
  }
  return state;
}

function parseJsonValue(value) {
  return typeof value === 'string' ? JSON.parse(value) : value;
}

class MysqlDatabase {
  constructor({ env = process.env } = {}) {
    this.env = env;
    this.pool = null;
    this.config = null;
    this.engine = 'mysql';
  }

  _readConfig() {
    const config = {
      host: this.env.DB_HOST || '127.0.0.1',
      port: Number(this.env.DB_PORT || 3306),
      user: (this.env.DB_USER || '').trim(),
      password: this.env.DB_PASSWORD || '',
      database: (this.env.DB_NAME || '').trim(),
    };
    // Opt-in for MySQL 8+/9 caching_sha2_password over a trusted private network (e.g. Railway).
    if (String(this.env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL || '').toLowerCase() === 'true') {
      config.allowPublicKeyRetrieval = true;
    }
    const settingNames = {
      user: 'DB_USER',
      password: 'DB_PASSWORD',
      database: 'DB_NAME',
    };
    const missing = Object.keys(settingNames).filter((key) => !config[key]);

    if (missing.length > 0) {
      throw new DatabaseUnavailableError(
        `Missing MySQL settings: ${missing.map((key) => settingNames[key]).join(', ')}. Configure backend/.env.`
      );
    }
    if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
      throw new DatabaseUnavailableError('DB_PORT must be a valid TCP port.');
    }

    return config;
  }

  _pool() {
    if (!this.pool) {
      throw new DatabaseUnavailableError('MySQL has not been initialized.');
    }
    return this.pool;
  }

  async _getConnection() {
    try {
      return await this._pool().getConnection();
    } catch (error) {
      throw this._normalizeConnectionError(error);
    }
  }

  async _rollback(connection, originalError) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      if (
        CONNECTION_ERROR_CODES.has(rollbackError.code) ||
        (rollbackError.fatal && typeof rollbackError.code === 'string')
      ) {
        throw this._normalizeConnectionError(rollbackError);
      }
    }
    throw this._normalizeConnectionError(originalError);
  }

  _normalizeConnectionError(error) {
    if (error.statusCode === 503) {
      return error;
    }
    if (
      CONNECTION_ERROR_CODES.has(error.code) ||
      (error.fatal && typeof error.code === 'string' && error.code.startsWith('PROTOCOL_'))
    ) {
      return new DatabaseUnavailableError(
        `MySQL could not safely complete this operation (${error.code}). Check database connectivity/configuration and retry the request.`
      );
    }
    return error;
  }

  async initialize(seedProducts, initialConfig) {
    if (this.pool) {
      await this.close();
    }
    this.config = this._readConfig();
    this.pool = mysql.createPool({
      ...this.config,
      waitForConnections: true,
      connectionLimit: 10,
      maxIdle: 10,
      idleTimeout: 60000,
      queueLimit: 100,
      connectTimeout: 10000,
      enableKeepAlive: true,
      keepAliveInitialDelay: 0,
      timezone: 'Z',
      decimalNumbers: true,
    });

    try {
      await this.pool.query('SELECT 1');
      await this._createTables();
      await this._seedProducts(seedProducts);
      await this._pool().execute(
        `INSERT INTO app_settings (setting_key, setting_value)
         VALUES ('rate-limit-config', ?)
         ON DUPLICATE KEY UPDATE setting_key = VALUES(setting_key)`,
        [JSON.stringify(initialConfig)]
      );
      await this._backfillLimiterStateExpiry(await this.getConfig());
      return this.loadState();
    } catch (error) {
      const normalizedError = this._normalizeConnectionError(error);
      await this.close().catch(() => {});
      throw normalizedError;
    }
  }

  async _createTables() {
    const pool = this._pool();
    await pool.query(`
      CREATE TABLE IF NOT EXISTS products (
        id VARCHAR(64) NOT NULL PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        category VARCHAR(100) NOT NULL,
        original_price DECIMAL(12, 2) NOT NULL,
        flash_price DECIMAL(12, 2) NOT NULL,
        discount_percent INT NOT NULL,
        stock_available INT NOT NULL,
        badge VARCHAR(100) NOT NULL,
        image_url VARCHAR(512) NOT NULL,
        description TEXT NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS app_settings (
        setting_key VARCHAR(100) NOT NULL PRIMARY KEY,
        setting_value JSON NOT NULL,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
          ON UPDATE CURRENT_TIMESTAMP
      ) ENGINE=InnoDB
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS request_logs (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        request_id VARCHAR(32) NULL UNIQUE,
        idempotency_key VARCHAR(128) NULL,
        idempotency_fingerprint CHAR(64) NULL,
        response_json JSON NULL,
        client_id VARCHAR(128) NOT NULL,
        product_id VARCHAR(64) NOT NULL,
        product_name VARCHAR(255) NOT NULL,
        algorithm VARCHAR(32) NOT NULL,
        request_timestamp DATETIME(3) NOT NULL,
        timestamp_ms BIGINT UNSIGNED NOT NULL,
        decision ENUM('ALLOW', 'BLOCK') NOT NULL,
        http_status SMALLINT UNSIGNED NOT NULL,
        response_time_ms DECIMAL(12, 4) NOT NULL,
        source VARCHAR(32) NOT NULL,
        remaining INT UNSIGNED NOT NULL,
        retry_after_ms BIGINT UNSIGNED NOT NULL,
        details JSON NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_request_logs_client (client_id),
        INDEX idx_request_logs_decision (decision),
        INDEX idx_request_logs_algorithm (algorithm),
        INDEX idx_request_logs_algorithm_id (algorithm, id),
        INDEX idx_request_logs_decision_id (decision, id),
        INDEX idx_request_logs_client_id_id (client_id, id),
        CONSTRAINT fk_request_logs_product FOREIGN KEY (product_id) REFERENCES products (id)
      ) ENGINE=InnoDB
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS purchase_requests (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        request_log_id BIGINT UNSIGNED NOT NULL UNIQUE,
        client_id VARCHAR(128) NOT NULL,
        product_id VARCHAR(64) NOT NULL,
        algorithm VARCHAR(32) NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_purchase_requests_product (product_id),
        CONSTRAINT fk_purchase_requests_log FOREIGN KEY (request_log_id)
          REFERENCES request_logs (id),
        CONSTRAINT fk_purchase_requests_product FOREIGN KEY (product_id)
          REFERENCES products (id)
      ) ENGINE=InnoDB
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS rate_limit_states (
        algorithm VARCHAR(32) NOT NULL,
        client_id VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
        state_json JSON NULL,
        expires_at_ms BIGINT UNSIGNED NULL,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
          ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (algorithm, client_id),
        INDEX idx_rate_limit_states_expiry (algorithm, updated_at)
      ) ENGINE=InnoDB
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS test_rate_limit_states (
        algorithm VARCHAR(32) NOT NULL,
        client_id VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
        config_json JSON NULL,
        state_json JSON NULL,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
          ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (algorithm, client_id)
      ) ENGINE=InnoDB
    `);
    await this._ensureIndex(
      'request_logs',
      'idx_request_logs_algorithm_id',
      'algorithm, id'
    );
    await this._ensureIndex(
      'request_logs',
      'idx_request_logs_decision_id',
      'decision, id'
    );
    await this._ensureIndex(
      'request_logs',
      'idx_request_logs_client_id_id',
      'client_id, id'
    );
    await this._ensureColumn('request_logs', 'idempotency_key', 'VARCHAR(128) NULL');
    await this._ensureColumn('request_logs', 'idempotency_fingerprint', 'CHAR(64) NULL');
    await this._ensureColumn('request_logs', 'response_json', 'JSON NULL');
    await this._ensureUniqueIndex(
      'request_logs',
      'uq_request_logs_idempotency_key',
      'idempotency_key'
    );
    await this._ensureIndex(
      'rate_limit_states',
      'idx_rate_limit_states_expiry',
      'algorithm, updated_at'
    );
    await this._ensureColumn(
      'rate_limit_states',
      'expires_at_ms',
      'BIGINT UNSIGNED NULL'
    );
    await this._ensureIndex(
      'rate_limit_states',
      'idx_rate_limit_states_expires_at',
      'algorithm, expires_at_ms'
    );
  }

  async _ensureColumn(tableName, columnName, columnDefinition) {
    const [[columnRow]] = await this._pool().execute(
      `SELECT COUNT(*) AS column_count
       FROM information_schema.columns
       WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?`,
      [tableName, columnName]
    );
    if (Number(columnRow.column_count) === 0) {
      await this._pool().query(
        `ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${columnDefinition}`
      );
    }
  }

  async _ensureIndex(tableName, indexName, columns) {
    const [[indexRow]] = await this._pool().execute(
      `SELECT COUNT(*) AS index_count
       FROM information_schema.statistics
       WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ?`,
      [tableName, indexName]
    );
    if (Number(indexRow.index_count) === 0) {
      await this._pool().query(
        `ALTER TABLE ${tableName} ADD INDEX ${indexName} (${columns})`
      );
    }
  }

  async _ensureUniqueIndex(tableName, indexName, columns) {
    const [[indexRow]] = await this._pool().execute(
      `SELECT COUNT(*) AS index_count
       FROM information_schema.statistics
       WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ?`,
      [tableName, indexName]
    );
    if (Number(indexRow.index_count) === 0) {
      await this._pool().query(
        `ALTER TABLE ${tableName} ADD UNIQUE INDEX ${indexName} (${columns})`
      );
    }
  }

  async _backfillLimiterStateExpiry(config) {
    let rows;
    do {
      [rows] = await this._pool().query(
        `SELECT algorithm, client_id, state_json
         FROM rate_limit_states
         WHERE expires_at_ms IS NULL AND state_json IS NOT NULL
         ORDER BY algorithm, client_id
         LIMIT ${LIMITER_STATE_GC_BATCH_SIZE}`
      );
      for (const row of rows) {
        const state = parseJsonValue(row.state_json);
        const expiresAtMs = getLimiterStateExpiryMs(row.algorithm, state, config);
        await this._pool().execute(
          `UPDATE rate_limit_states
           SET expires_at_ms = ?
           WHERE algorithm = ? AND client_id = ? AND expires_at_ms IS NULL`,
          [expiresAtMs, row.algorithm, row.client_id]
        );
      }
    } while (rows.length === LIMITER_STATE_GC_BATCH_SIZE);
  }

  async _seedProducts(products) {
    const pool = this._pool();
    for (const product of products) {
      await pool.execute(
        `INSERT INTO products (
          id, name, category, original_price, flash_price, discount_percent,
          stock_available, badge, image_url, description
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE id = VALUES(id)`,
        [
          product.id,
          product.name,
          product.category,
          product.originalPrice,
          product.flashPrice,
          product.discountPercent,
          product.stockAvailable,
          product.badge,
          product.image,
          product.description,
        ]
      );
    }
  }

  async healthCheck() {
    try {
      await this._pool().query('SELECT 1');
      return true;
    } catch (error) {
      throw this._normalizeConnectionError(error);
    }
  }

  async loadState() {
    const pool = this._pool();
    try {
      const [productRows] = await pool.query(`
        SELECT p.*, COUNT(pr.id) AS accepted_orders
        FROM products p
        LEFT JOIN purchase_requests pr ON pr.product_id = p.id
        GROUP BY p.id
        ORDER BY p.id
      `);
      const [[setting]] = await pool.query(
        `SELECT setting_value FROM app_settings WHERE setting_key = 'rate-limit-config'`
      );
      const config = setting ? parseJsonValue(setting.setting_value) : null;

      return {
        products: productRows.map(mapProduct),
        config,
      };
    } catch (error) {
      throw this._normalizeConnectionError(error);
    }
  }

  async getConfig(connection = this._pool(), lockForShare = false) {
    try {
      const [[setting]] = await connection.query(
        `SELECT setting_value FROM app_settings WHERE setting_key = 'rate-limit-config'${lockForShare ? ' FOR SHARE' : ''}`
      );
      if (!setting) {
        throw new DatabaseUnavailableError('Rate-limit configuration is missing from MySQL.');
      }
      return parseJsonValue(setting.setting_value);
    } catch (error) {
      throw this._normalizeConnectionError(error);
    }
  }

  async getProducts() {
    try {
      const [rows] = await this._pool().query(`
        SELECT p.*, COUNT(pr.id) AS accepted_orders
        FROM products p
        LEFT JOIN purchase_requests pr ON pr.product_id = p.id
        GROUP BY p.id
        ORDER BY p.id
      `);
      return rows.map(mapProduct);
    } catch (error) {
      throw this._normalizeConnectionError(error);
    }
  }

  async getProductById(productId) {
    try {
      const [[row]] = await this._pool().execute(
        `SELECT p.*, COUNT(pr.id) AS accepted_orders
         FROM products p
         LEFT JOIN purchase_requests pr ON pr.product_id = p.id
         WHERE p.id = ?
         GROUP BY p.id`,
        [productId]
      );
      return row ? mapProduct(row) : null;
    } catch (error) {
      throw this._normalizeConnectionError(error);
    }
  }

  async createProduct(product) {
    const connection = await this._getConnection();
    try {
      await connection.beginTransaction();
      await connection.execute(
        `INSERT INTO products (
          id, name, category, original_price, flash_price, discount_percent,
          stock_available, badge, image_url, description
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          product.id,
          product.name,
          product.category,
          product.originalPrice,
          product.flashPrice,
          product.discountPercent,
          product.stockAvailable,
          product.badge,
          product.image,
          product.description,
        ]
      );
      const [[row]] = await connection.execute(
        `SELECT p.*, COUNT(pr.id) AS accepted_orders
         FROM products p
         LEFT JOIN purchase_requests pr ON pr.product_id = p.id
         WHERE p.id = ?
         GROUP BY p.id`,
        [product.id]
      );
      await connection.commit();
      return mapProduct(row);
    } catch (error) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        throw this._normalizeConnectionError(rollbackError);
      }
      throw this._normalizeConnectionError(error);
    } finally {
      connection.release();
    }
  }

  async getLimiterStates(algorithm) {
    try {
      const [rows] = await this._pool().execute(
        'SELECT client_id, state_json FROM rate_limit_states WHERE algorithm = ? ORDER BY client_id',
        [algorithm]
      );
      return rows.map((row) => ({
        clientId: row.client_id,
        state: parseJsonValue(row.state_json),
      }));
    } catch (error) {
      throw this._normalizeConnectionError(error);
    }
  }

  async getTestLimiterStates(algorithm) {
    try {
      const [rows] = await this._pool().execute(
        'SELECT client_id, config_json, state_json FROM test_rate_limit_states WHERE algorithm = ? ORDER BY client_id',
        [algorithm]
      );
      return rows.map((row) => ({
        clientId: row.client_id,
        config: parseJsonValue(row.config_json),
        state: parseJsonValue(row.state_json),
      }));
    } catch (error) {
      throw this._normalizeConnectionError(error);
    }
  }

  async _insertRequest(
    connection,
    entry,
    allowed,
    idempotencyKey = null,
    idempotencyFingerprint = null
  ) {
    const [insertResult] = await connection.execute(
      `INSERT INTO request_logs (
        client_id, product_id, product_name, algorithm, request_timestamp,
        timestamp_ms, decision, http_status, response_time_ms, source,
        remaining, retry_after_ms, details, idempotency_key, idempotency_fingerprint
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        entry.clientId,
        entry.productId,
        entry.productName,
        entry.algorithm,
        new Date(entry.timestampMs),
        entry.timestampMs,
        entry.decision,
        entry.httpStatus,
        entry.responseTimeMs,
        entry.source,
        entry.remaining,
        entry.retryAfterMs,
        JSON.stringify(entry.details),
        idempotencyKey,
        idempotencyFingerprint,
      ]
    );
    const id = Number(insertResult.insertId);
    const requestId = `REQ-${String(id).padStart(5, '0')}`;
    await connection.execute('UPDATE request_logs SET request_id = ? WHERE id = ?', [requestId, id]);
    const isIndependentTest = entry.source === 'independent-test' || entry.source === 'simulator';
    if (allowed && !isIndependentTest) {
      await connection.execute(
        `INSERT INTO purchase_requests (request_log_id, client_id, product_id, algorithm)
         VALUES (?, ?, ?, ?)`,
        [id, entry.clientId, entry.productId, entry.algorithm]
      );
    }
    return { id, requestId };
  }

  async withLimiterState(
    algorithm,
    clientId,
    evaluate,
    { idempotencyKey = null, idempotencyFingerprint = null, createResponse } = {}
  ) {
    const connection = await this._getConnection();
    try {
      await connection.beginTransaction();
      const config = await this.getConfig(connection, true);
      const selectedAlgorithm = algorithm || config.algorithm;
      if (idempotencyKey) {
        const [[existing]] = await connection.execute(
          `SELECT response_json, idempotency_fingerprint
           FROM request_logs WHERE idempotency_key = ?`,
          [idempotencyKey]
        );
        if (existing) {
          if (existing.idempotency_fingerprint !== idempotencyFingerprint) {
            const conflict = new Error('Idempotency-Key was already used for a different purchase request.');
            conflict.statusCode = 409;
            throw conflict;
          }
          if (!existing.response_json) {
            throw new Error('Stored idempotency response is missing.');
          }
          await connection.commit();
          return {
            response: parseJsonValue(existing.response_json),
            replayed: true,
            config,
            algorithm: selectedAlgorithm,
          };
        }
      }
      await connection.execute(
        `INSERT INTO rate_limit_states (algorithm, client_id, state_json, expires_at_ms)
         VALUES (?, ?, NULL, NULL)
         ON DUPLICATE KEY UPDATE client_id = VALUES(client_id)`,
        [selectedAlgorithm, clientId]
      );
      const [[row]] = await connection.execute(
        'SELECT state_json FROM rate_limit_states WHERE algorithm = ? AND client_id = ? FOR UPDATE',
        [selectedAlgorithm, clientId]
      );
      if (idempotencyKey) {
        const [[existing]] = await connection.execute(
          `SELECT response_json, idempotency_fingerprint
           FROM request_logs WHERE idempotency_key = ? FOR UPDATE`,
          [idempotencyKey]
        );
        if (existing) {
          if (existing.idempotency_fingerprint !== idempotencyFingerprint) {
            const conflict = new Error('Idempotency-Key was already used for a different purchase request.');
            conflict.statusCode = 409;
            throw conflict;
          }
          if (!existing.response_json) {
            throw new Error('Stored idempotency response is missing.');
          }
          await connection.commit();
          return {
            response: parseJsonValue(existing.response_json),
            replayed: true,
            config,
            algorithm: selectedAlgorithm,
          };
        }
      }
      const outcome = await evaluate({
        state: parseJsonValue(row.state_json),
        config,
        algorithm: selectedAlgorithm,
      });
      await connection.execute(
        `UPDATE rate_limit_states
         SET state_json = ?, expires_at_ms = ?
         WHERE algorithm = ? AND client_id = ?`,
        [
          JSON.stringify(outcome.state),
          getLimiterStateExpiryMs(selectedAlgorithm, outcome.state, config),
          selectedAlgorithm,
          clientId,
        ]
      );
      const savedRequest = await this._insertRequest(
        connection,
        outcome.entry,
        outcome.allowed,
        idempotencyKey,
        idempotencyFingerprint
      );
      const response = createResponse
        ? createResponse(savedRequest, outcome)
        : null;
      if (idempotencyKey) {
        await connection.execute(
          'UPDATE request_logs SET response_json = ? WHERE id = ?',
          [JSON.stringify(response), savedRequest.id]
        );
      }
      await connection.commit();
      return {
        ...outcome,
        savedRequest,
        config,
        algorithm: selectedAlgorithm,
        response,
        replayed: false,
      };
    } catch (error) {
      if (idempotencyKey && error.code === 'ER_DUP_ENTRY') {
        try {
          await connection.rollback();
        } catch (rollbackError) {
          throw this._normalizeConnectionError(rollbackError);
        }
        try {
          const [[existing]] = await connection.execute(
            `SELECT response_json, idempotency_fingerprint
             FROM request_logs WHERE idempotency_key = ?`,
            [idempotencyKey]
          );
          if (existing && existing.response_json) {
            if (existing.idempotency_fingerprint !== idempotencyFingerprint) {
              const conflict = new Error('Idempotency-Key was already used for a different purchase request.');
              conflict.statusCode = 409;
              throw conflict;
            }
            return {
              response: parseJsonValue(existing.response_json),
              replayed: true,
            };
          }
        } catch (lookupError) {
          throw this._normalizeConnectionError(lookupError);
        }
        throw this._normalizeConnectionError(error);
      }
      await this._rollback(connection, error);
    } finally {
      connection.release();
    }
  }

  async withTestLimiterState(algorithm, clientId, testConfig, evaluate, { createResponse } = {}) {
    const connection = await this._getConnection();
    try {
      await connection.beginTransaction();
      await connection.execute(
        `INSERT INTO test_rate_limit_states (algorithm, client_id, config_json, state_json)
         VALUES (?, ?, NULL, NULL)
         ON DUPLICATE KEY UPDATE client_id = VALUES(client_id)`,
        [algorithm, clientId]
      );
      const [[row]] = await connection.execute(
        'SELECT config_json, state_json FROM test_rate_limit_states WHERE algorithm = ? AND client_id = ? FOR UPDATE',
        [algorithm, clientId]
      );
      const prevTestConfig = parseJsonValue(row.config_json);
      let state = parseJsonValue(row.state_json);
      if (
        prevTestConfig &&
        algorithm !== 'token-bucket' &&
        prevTestConfig.windowMs !== testConfig.windowMs
      ) {
        state = null;
      } else if (state) {
        state = clampLimiterStateForConfig(algorithm, state, testConfig);
      }

      const outcome = await evaluate({
        state,
        config: testConfig,
        algorithm,
      });

      await connection.execute(
        `UPDATE test_rate_limit_states
         SET config_json = ?, state_json = ?
         WHERE algorithm = ? AND client_id = ?`,
        [
          JSON.stringify(testConfig),
          JSON.stringify(outcome.state),
          algorithm,
          clientId,
        ]
      );
      const savedRequest = await this._insertRequest(connection, outcome.entry, outcome.allowed);
      const response = createResponse ? createResponse(savedRequest, outcome) : null;
      await connection.commit();
      return {
        ...outcome,
        savedRequest,
        config: testConfig,
        algorithm,
        response,
      };
    } catch (error) {
      await this._rollback(connection, error);
    } finally {
      connection.release();
    }
  }

  async saveConfig(config) {
    const connection = await this._getConnection();
    try {
      await connection.beginTransaction();
      const [[existingSetting]] = await connection.query(
        `SELECT setting_value FROM app_settings WHERE setting_key = 'rate-limit-config' FOR UPDATE`
      );
      const previousConfig = existingSetting ? parseJsonValue(existingSetting.setting_value) : null;
      const prevAlgoConfig =
        previousConfig?.algorithms?.[config.algorithm] ||
        (previousConfig?.algorithm === config.algorithm ? previousConfig : null);

      await connection.execute(
        `INSERT INTO app_settings (setting_key, setting_value)
         VALUES ('rate-limit-config', ?)
         ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)`,
        [JSON.stringify(config)]
      );

      // Preserve counters across other algorithms. Only adapt/reset the target algorithm's state if incompatible.
      const windowChanged =
        prevAlgoConfig &&
        config.algorithm !== 'token-bucket' &&
        Number(prevAlgoConfig.windowMs) !== Number(config.windowMs);

      if (windowChanged) {
        await connection.execute('DELETE FROM rate_limit_states WHERE algorithm = ?', [
          config.algorithm,
        ]);
      } else {
        const [rows] = await connection.execute(
          'SELECT client_id, state_json FROM rate_limit_states WHERE algorithm = ? FOR UPDATE',
          [config.algorithm]
        );
        for (const row of rows) {
          const parsed = parseJsonValue(row.state_json);
          if (!parsed) continue;
          const clamped = clampLimiterStateForConfig(config.algorithm, parsed, config);
          await connection.execute(
            `UPDATE rate_limit_states
             SET state_json = ?, expires_at_ms = ?
             WHERE algorithm = ? AND client_id = ?`,
            [
              JSON.stringify(clamped),
              getLimiterStateExpiryMs(config.algorithm, clamped, config),
              config.algorithm,
              row.client_id,
            ]
          );
        }
      }
      await connection.commit();
    } catch (error) {
      await this._rollback(connection, error);
    } finally {
      connection.release();
    }
  }

  async recordRequest(entry, allowed) {
    const connection = await this._getConnection();
    try {
      await connection.beginTransaction();
      const savedRequest = await this._insertRequest(connection, entry, allowed);
      await connection.commit();
      return savedRequest;
    } catch (error) {
      await this._rollback(connection, error);
    } finally {
      connection.release();
    }
  }

  async getRequestLogs({ decision, algorithm, source, clientId, search, sort, page, pageSize }) {
    const connection = await this._getConnection();
    const conditions = [];
    const values = [];
    if (decision && decision !== 'ALL') {
      conditions.push('decision = ?');
      values.push(decision);
    }
    if (algorithm && algorithm !== 'ALL') {
      conditions.push('algorithm = ?');
      values.push(algorithm);
    }
    if (source && source !== 'ALL') {
      if (source === 'storefront') {
        conditions.push("source IN ('storefront', 'buy-now')");
      } else if (source === 'test') {
        conditions.push("source IN ('independent-test', 'simulator')");
      } else {
        conditions.push('source = ?');
        values.push(source);
      }
    }
    if (clientId) {
      conditions.push('client_id LIKE ?');
      values.push(`%${clientId}%`);
    }
    if (search) {
      conditions.push('(request_id LIKE ? OR client_id LIKE ? OR product_id LIKE ? OR product_name LIKE ? OR algorithm LIKE ?)');
      const term = `%${search}%`;
      values.push(term, term, term, term, term);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const orderBy = sort === 'oldest'
      ? 'id ASC'
      : sort === 'slowest'
        ? 'response_time_ms DESC, id DESC'
        : 'id DESC';

    try {
      await connection.beginTransaction();
      const [[countRow]] = await connection.execute(
        `SELECT COUNT(*) AS total FROM request_logs ${where}`,
        values
      );
      const totalRecords = Number(countRow.total);
      const totalPages = Math.max(1, Math.ceil(totalRecords / pageSize));
      const currentPage = Math.min(page, totalPages);
      const offset = (currentPage - 1) * pageSize;
      const [rows] = await connection.execute(
        `SELECT * FROM request_logs ${where} ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
        [...values, pageSize, offset]
      );
      await connection.commit();
      return {
        logs: rows.map(mapLog),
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
    } catch (error) {
      await this._rollback(connection, error);
    } finally {
      connection.release();
    }
  }

  async getDashboardStats() {
    const pool = this._pool();
    try {
      const [[overall]] = await pool.query(`
        SELECT COUNT(*) AS total,
          COALESCE(SUM(decision = 'ALLOW'), 0) AS allowed,
          COALESCE(AVG(response_time_ms), 0) AS average_response_ms
        FROM request_logs
      `);
      const [clientRows] = await pool.query(`
        SELECT client_id,
          COUNT(*) AS total,
          SUM(decision = 'ALLOW') AS allowed,
          SUM(decision = 'BLOCK') AS blocked,
          MAX(request_timestamp) AS last_seen,
          SUBSTRING_INDEX(GROUP_CONCAT(algorithm ORDER BY id DESC SEPARATOR ','), ',', 1) AS last_algorithm
        FROM request_logs
        GROUP BY client_id
        ORDER BY MAX(id) DESC
        LIMIT 100
      `);
      const [algorithmRows] = await pool.query(`
        SELECT algorithm,
          COUNT(*) AS total,
          SUM(decision = 'ALLOW') AS allowed,
          SUM(decision = 'BLOCK') AS blocked
        FROM request_logs
        GROUP BY algorithm
      `);
      const [[sourceSplit]] = await pool.query(`
        SELECT
          COALESCE(SUM(source IN ('storefront', 'buy-now')), 0) AS storefront_total,
          COALESCE(SUM(source IN ('storefront', 'buy-now') AND decision = 'ALLOW'), 0) AS storefront_allowed,
          COALESCE(SUM(source IN ('independent-test', 'simulator')), 0) AS test_total,
          COALESCE(SUM(source IN ('independent-test', 'simulator') AND decision = 'ALLOW'), 0) AS test_allowed
        FROM request_logs
      `);
      const [recentRows] = await pool.query(
        'SELECT * FROM request_logs ORDER BY id DESC LIMIT 20'
      );
      const config = await this.getConfig();
      const totalRequests = Number(overall.total);
      const allowedRequests = Number(overall.allowed);
      const storefrontTotal = Number(sourceSplit.storefront_total);
      const storefrontAllowed = Number(sourceSplit.storefront_allowed);
      const testTotal = Number(sourceSplit.test_total);
      const testAllowed = Number(sourceSplit.test_allowed);
      const algorithmBreakdown = new Map(
        algorithmRows.map((row) => [row.algorithm, {
          algorithm: row.algorithm,
          total: Number(row.total),
          allowed: Number(row.allowed),
          blocked: Number(row.blocked),
        }])
      );
      for (const algorithm of ['fixed-window', 'sliding-window', 'token-bucket']) {
        if (!algorithmBreakdown.has(algorithm)) {
          algorithmBreakdown.set(algorithm, { algorithm, total: 0, allowed: 0, blocked: 0 });
        }
      }

      return {
        totalRequests,
        allowedRequests,
        blockedRequests: totalRequests - allowedRequests,
        successRate: totalRequests > 0
          ? Number(((allowedRequests / totalRequests) * 100).toFixed(2))
          : 0,
        avgResponseTimeMs: Number(Number(overall.average_response_ms).toFixed(4)),
        selectedAlgorithm: config.algorithm,
        config,
        storefrontStats: {
          total: storefrontTotal,
          allowed: storefrontAllowed,
          blocked: storefrontTotal - storefrontAllowed,
        },
        testStats: {
          total: testTotal,
          allowed: testAllowed,
          blocked: testTotal - testAllowed,
        },
        recentActivity: recentRows.map(mapLog),
        clientStats: clientRows.map((row) => {
          const total = Number(row.total);
          const allowed = Number(row.allowed);
          const lastSeen = row.last_seen instanceof Date
            ? row.last_seen.toISOString()
            : new Date(`${row.last_seen}Z`).toISOString();
          return {
            clientId: row.client_id,
            total,
            allowed,
            blocked: Number(row.blocked),
            lastSeen,
            lastAlgorithm: row.last_algorithm,
            successRate: total > 0 ? Number(((allowed / total) * 100).toFixed(1)) : 0,
          };
        }),
        algorithmBreakdown: Array.from(algorithmBreakdown.values()),
      };
    } catch (error) {
      throw this._normalizeConnectionError(error);
    }
  }

  async expireLimiterStates(nowMs = Date.now()) {
    if (!Number.isSafeInteger(nowMs) || nowMs < 0) {
      throw new RangeError('nowMs must be a non-negative safe integer.');
    }
    const connection = await this._getConnection();
    try {
      await connection.beginTransaction();
      await this.getConfig(connection, true);
      let deletedCount = 0;

      for (const algorithm of ['fixed-window', 'sliding-window', 'token-bucket']) {
        const [expiredRows] = await connection.execute(
          `SELECT client_id
           FROM rate_limit_states FORCE INDEX (idx_rate_limit_states_expires_at)
           WHERE algorithm = ? AND expires_at_ms <= ?
           ORDER BY expires_at_ms
           LIMIT ?
           FOR UPDATE SKIP LOCKED`,
          [algorithm, nowMs, LIMITER_STATE_GC_BATCH_SIZE]
        );

        for (const row of expiredRows) {
          const [deleteResult] = await connection.execute(
            'DELETE FROM rate_limit_states WHERE algorithm = ? AND client_id = ?',
            [algorithm, row.client_id]
          );
          deletedCount += deleteResult.affectedRows;
        }
      }

      await connection.commit();
      return deletedCount;
    } catch (error) {
      await this._rollback(connection, error);
    } finally {
      connection.release();
    }
  }

  async resetOperationalData() {
    const connection = await this._getConnection();
    try {
      await connection.beginTransaction();
      await connection.query('DELETE FROM purchase_requests');
      await connection.query('DELETE FROM request_logs');
      await connection.query('DELETE FROM rate_limit_states');
      await connection.query('DELETE FROM test_rate_limit_states');
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw this._normalizeConnectionError(error);
    } finally {
      connection.release();
    }
  }

  async close() {
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
    }
  }
}

module.exports = MysqlDatabase;
