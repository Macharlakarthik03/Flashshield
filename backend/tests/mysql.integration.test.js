const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const dotenv = require('dotenv');
const mysql = require('mysql2/promise');
const MysqlDatabase = require('../src/database/mysqlDatabase');
const { RateLimitService } = require('../src/services/rateLimitService');
const { createApp } = require('../src/app');

dotenv.config({ path: path.join(__dirname, '../.env'), quiet: true });

function createTestEnvironment() {
  const developmentDatabase = (process.env.DB_NAME || '').trim();
  const testDatabase = `flashshield_it_${process.pid}_${crypto.randomBytes(4).toString('hex')}`;
  if (!developmentDatabase) {
    throw new Error('DB_NAME must be set in backend/.env before running MySQL integration tests.');
  }
  if (testDatabase === developmentDatabase) {
    throw new Error('Refusing to run MySQL integration tests against the configured development database.');
  }

  const env = {
    DB_HOST: process.env.MYSQL_TEST_HOST || process.env.DB_HOST || '127.0.0.1',
    DB_PORT: process.env.MYSQL_TEST_PORT || process.env.DB_PORT || '3306',
    DB_USER: process.env.MYSQL_TEST_USER || process.env.DB_USER || '',
    DB_PASSWORD: process.env.MYSQL_TEST_PASSWORD !== undefined
      ? process.env.MYSQL_TEST_PASSWORD
      : process.env.DB_PASSWORD || '',
    DB_NAME: testDatabase,
  };
  if (!env.DB_USER || !env.DB_PASSWORD) {
    throw new Error('MySQL test connection requires MYSQL_TEST_USER/MYSQL_TEST_PASSWORD or backend/.env credentials.');
  }
  return { env, databaseName: testDatabase, developmentDatabase };
}

async function findAvailablePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function startBackendProcess(env, port, children) {
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, ...env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.output = '';
  child.stdout.on('data', (chunk) => {
    child.output = `${child.output}${chunk}`.slice(-8000);
  });
  child.stderr.on('data', (chunk) => {
    child.output = `${child.output}${chunk}`.slice(-8000);
  });
  children.push(child);
  return child;
}

async function waitForBackend(child, port) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Backend process exited before becoming ready:\n${child.output}`);
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/`);
      if (response.ok) {
        return;
      }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for backend process:\n${child.output}`);
}

function waitForProcessExit(child, timeoutMs = 10000) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.removeListener('exit', onExit);
      reject(new Error(`Backend process ${child.pid} did not exit within ${timeoutMs}ms.`));
    }, timeoutMs);
    const onExit = (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    };
    child.once('exit', onExit);
  });
}

async function stopBackendProcess(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  child.kill('SIGTERM');
  try {
    await waitForProcessExit(child);
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await waitForProcessExit(child, 5000);
      return;
    }
    throw error;
  }
}

test('MySQL persistence, restart recovery, cross-instance concurrency, and log pagination', {
  timeout: 120000,
}, async (t) => {
  const { env, databaseName, developmentDatabase } = createTestEnvironment();
  const bootstrap = await mysql.createConnection({
    host: env.DB_HOST,
    port: Number(env.DB_PORT),
    user: env.DB_USER,
    password: env.DB_PASSWORD,
  });
  let createdTestDatabase = false;
  const databases = [];
  const servers = [];
  const children = [];
  let timestampMs = 0;
  const now = () => timestampMs;

  t.after(async () => {
    const cleanupErrors = [];
    for (const child of children) {
      try {
        await stopBackendProcess(child);
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    for (const server of servers) {
      try {
        await new Promise((resolve) => server.close(resolve));
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    for (const database of databases) {
      try {
        await database.close();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    try {
      if (createdTestDatabase && databaseName !== developmentDatabase) {
        await bootstrap.query(`DROP DATABASE IF EXISTS \`${databaseName}\``);
        const [[databaseRow]] = await bootstrap.execute(
          'SELECT COUNT(*) AS remaining FROM information_schema.schemata WHERE schema_name = ?',
          [databaseName]
        );
        assert.equal(Number(databaseRow.remaining), 0, 'temporary MySQL test database is dropped');
      }
    } catch (error) {
      cleanupErrors.push(error);
    } finally {
      try {
        await bootstrap.end();
      } catch (error) {
        cleanupErrors.push(error);
      }
    }
    if (cleanupErrors.length > 0) {
      throw new AggregateError(cleanupErrors, 'Integration test cleanup failed.');
    }
  });

  assert.match(databaseName, /^flashshield_it_[0-9]+_[a-f0-9]+$/);
  assert.notEqual(databaseName, developmentDatabase);
  await bootstrap.query(
    `CREATE DATABASE \`${databaseName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
  );
  createdTestDatabase = true;
  const legacySchemaConnection = await mysql.createConnection({
    host: env.DB_HOST,
    port: Number(env.DB_PORT),
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    database: env.DB_NAME,
  });
  try {
    await legacySchemaConnection.query(`
      CREATE TABLE rate_limit_states (
        algorithm VARCHAR(32) NOT NULL,
        client_id VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
        state_json JSON NULL,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
          ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (algorithm, client_id),
        INDEX idx_rate_limit_states_expiry (algorithm, updated_at)
      ) ENGINE=InnoDB
    `);
    await legacySchemaConnection.execute(
      'INSERT INTO rate_limit_states (algorithm, client_id, state_json) VALUES (?, ?, ?)',
      ['fixed-window', 'legacy-expiry-migration', JSON.stringify({ windowId: 0, count: 1 })]
    );
  } finally {
    await legacySchemaConnection.end();
  }

  async function createService() {
    const database = new MysqlDatabase({ env });
    databases.push(database);
    const service = new RateLimitService({ database, now });
    await service.initialize();
    const [[selected]] = await database.pool.query('SELECT DATABASE() AS selected_database');
    assert.equal(selected.selected_database, databaseName);
    return service;
  }

  let service = await createService();

  await t.test('adds expiry metadata and backfills legacy state rows on startup', async () => {
    const [[legacyRow]] = await service.database.pool.execute(
      'SELECT expires_at_ms FROM rate_limit_states WHERE algorithm = ? AND client_id = ?',
      ['fixed-window', 'legacy-expiry-migration']
    );
    assert.equal(Number(legacyRow.expires_at_ms), 70000);
    const [[indexRow]] = await service.database.pool.execute(
      `SELECT COUNT(DISTINCT index_name) AS index_count FROM information_schema.statistics
       WHERE table_schema = DATABASE() AND table_name = 'rate_limit_states'
         AND index_name = 'idx_rate_limit_states_expires_at'`
    );
    assert.equal(Number(indexRow.index_count), 1);
    const [[idempotencyIndex]] = await service.database.pool.execute(
      `SELECT COUNT(DISTINCT index_name) AS index_count
       FROM information_schema.statistics
       WHERE table_schema = DATABASE() AND table_name = 'request_logs'
         AND index_name = 'uq_request_logs_idempotency_key' AND non_unique = 0`
    );
    assert.equal(Number(idempotencyIndex.index_count), 1);
  });

  await t.test('Fixed Window and Sliding Window state survive service restart', async () => {
    await service.updateConfig({ algorithm: 'fixed-window', limit: 3, windowMs: 5000 });
    const fixedClient = 'mysql-fixed-restart';
    const fixedDecisions = [];
    for (const seconds of [3, 4]) {
      timestampMs = seconds * 1000;
      fixedDecisions.push((await service.processPurchase({
        clientId: fixedClient,
        productId: 'prod-101',
      })).decision);
    }
    assert.deepEqual(fixedDecisions, ['ALLOW', 'ALLOW']);

    await service.database.close();
    service = await createService();
    timestampMs = 4500;
    assert.equal((await service.processPurchase({
      clientId: fixedClient,
      productId: 'prod-101',
    })).decision, 'ALLOW');
    timestampMs = 4900;
    assert.equal((await service.processPurchase({
      clientId: fixedClient,
      productId: 'prod-101',
    })).decision, 'BLOCK');

    await service.updateConfig({ algorithm: 'sliding-window', limit: 3, windowMs: 5000 });
    const slidingClient = 'mysql-sliding-restart';
    for (const seconds of [3, 4, 5]) {
      timestampMs = seconds * 1000;
      assert.equal((await service.processPurchase({
        clientId: slidingClient,
        productId: 'prod-101',
      })).decision, 'ALLOW');
    }

    await service.database.close();
    service = await createService();
    timestampMs = 6000;
    const restoredSlidingDecision = await service.processPurchase({
      clientId: slidingClient,
      productId: 'prod-101',
    });
    assert.equal(restoredSlidingDecision.decision, 'BLOCK');
    assert.equal(restoredSlidingDecision.details.weightedCount, 2.6);
  });

  await t.test('Token Bucket capacity and refill state survive service restart', async () => {
    await service.updateConfig({ algorithm: 'token-bucket', limit: 3, windowMs: 5000 });
    const clientId = 'mysql-token-restart';
    timestampMs = 0;
    for (let index = 0; index < 3; index += 1) {
      assert.equal((await service.processPurchase({
        clientId,
        productId: 'prod-101',
      })).decision, 'ALLOW');
    }

    await service.database.close();
    service = await createService();
    assert.equal((await service.processPurchase({
      clientId,
      productId: 'prod-101',
    })).decision, 'BLOCK');
    timestampMs = 1667;
    assert.equal((await service.processPurchase({
      clientId,
      productId: 'prod-101',
    })).decision, 'ALLOW');
  });

  await t.test('all algorithms enforce limits across two independent service instances', async () => {
    const secondService = await createService();
    for (const algorithm of ['fixed-window', 'sliding-window', 'token-bucket']) {
      await service.updateConfig({ algorithm, limit: 4, windowMs: 10000 });
      timestampMs = 50000;
      const responses = await Promise.all(
        Array.from({ length: 24 }, (_, index) =>
          (index % 2 === 0 ? service : secondService).processPurchase({
            clientId: `mysql-concurrent-${algorithm}`,
            productId: 'prod-102',
            algorithm,
          })
        )
      );
      assert.equal(responses.filter((response) => response.allowed).length, 4, algorithm);
      assert.equal(responses.filter((response) => !response.allowed).length, 20, algorithm);
      const [[persistedCounts]] = await service.database.pool.execute(
        `SELECT
          (SELECT COUNT(*) FROM request_logs WHERE client_id = ?) AS request_count,
          (SELECT COUNT(*) FROM purchase_requests WHERE client_id = ?) AS purchase_count`,
        [`mysql-concurrent-${algorithm}`, `mysql-concurrent-${algorithm}`]
      );
      assert.equal(Number(persistedCounts.request_count), 24, `${algorithm} request logs`);
      assert.equal(Number(persistedCounts.purchase_count), 4, `${algorithm} accepted purchases`);
    }
  });

  await t.test('idempotency keys prevent duplicate commits but allow separate purchases', async () => {
    await service.updateConfig({ algorithm: 'fixed-window', limit: 100, windowMs: 10000 });
    timestampMs = 250000;
    const idempotencyKey = `mysql-idempotency-${crypto.randomBytes(8).toString('hex')}`;
    const duplicateOutcomes = await Promise.all(
      Array.from({ length: 16 }, () =>
        service.processPurchase({
          clientId: 'mysql-idempotency-client',
          productId: 'prod-101',
          idempotencyKey,
        })
      )
    );
    assert.equal(new Set(duplicateOutcomes.map((outcome) => outcome.requestId)).size, 1);
    for (const outcome of duplicateOutcomes) {
      assert.deepEqual(outcome, duplicateOutcomes[0]);
    }

    const [[idempotentCounts]] = await service.database.pool.execute(
      `SELECT
        (SELECT COUNT(*) FROM request_logs WHERE idempotency_key = ?) AS log_count,
        (SELECT COUNT(*) FROM purchase_requests pr
          JOIN request_logs rl ON rl.id = pr.request_log_id
          WHERE rl.idempotency_key = ?) AS purchase_count`,
      [idempotencyKey, idempotencyKey]
    );
    assert.equal(Number(idempotentCounts.log_count), 1);
    assert.equal(Number(idempotentCounts.purchase_count), 1);
    await assert.rejects(
      service.processPurchase({
        clientId: 'different-idempotency-client',
        productId: 'prod-101',
        idempotencyKey,
      }),
      (error) => error.statusCode === 409
    );

    await service.database.close();
    service = await createService();
    const replay = await service.processPurchase({
      clientId: 'mysql-idempotency-client',
      productId: 'prod-101',
      idempotencyKey,
    });
    assert.deepEqual(replay, duplicateOutcomes[0]);

    const separateClientId = `separate-purchases-${crypto.randomBytes(4).toString('hex')}`;
    const separateKeys = [
      `mysql-separate-${crypto.randomBytes(8).toString('hex')}`,
      `mysql-separate-${crypto.randomBytes(8).toString('hex')}`,
    ];
    const separateOutcomes = await Promise.all(
      separateKeys.map((key) => service.processPurchase({
        clientId: separateClientId,
        productId: 'prod-101',
        idempotencyKey: key,
      }))
    );
    assert.notEqual(separateOutcomes[0].requestId, separateOutcomes[1].requestId);
    assert.ok(separateOutcomes.every((outcome) => outcome.allowed));

    const [[separateCounts]] = await service.database.pool.execute(
      `SELECT
        (SELECT COUNT(*) FROM request_logs WHERE client_id = ?) AS log_count,
        (SELECT COUNT(*) FROM purchase_requests WHERE client_id = ?) AS purchase_count`,
      [separateClientId, separateClientId]
    );
    assert.equal(Number(separateCounts.log_count), 2);
    assert.equal(Number(separateCounts.purchase_count), 2);

    const observer = await createService();
    const dashboard = await observer.getDashboardStats();
    assert.ok(dashboard.totalRequests >= 3);
    assert.equal(dashboard.clientStats[0].clientId, separateClientId);
  });

  await t.test('new products are committed once and immediately visible in API reads', async () => {
    const observer = await createService();
    const { app } = createApp({ rateLimitService: service });
    const server = await new Promise((resolve) => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    servers.push(server);
    const baseUrl = `http://127.0.0.1:${server.address().port}/api`;
    const product = {
      id: `mysql-added-${crypto.randomBytes(4).toString('hex')}`,
      name: 'Persisted Integration Product',
      category: 'Integration',
      originalPrice: 125,
      flashPrice: 100,
      discountPercent: 20,
      stockAvailable: 7,
      badge: 'Test deal',
      image: '/products/charger.svg',
      description: 'A product created by the MySQL integration test.',
    };
    const [[before]] = await service.database.pool.execute(
      'SELECT COUNT(*) AS row_count FROM products WHERE id = ?',
      [product.id]
    );
    assert.equal(Number(before.row_count), 0);

    const invalidResponse = await fetch(`${baseUrl}/products`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...product, flashPrice: product.originalPrice + 1 }),
    });
    assert.equal(invalidResponse.status, 400);
    const [[afterInvalid]] = await service.database.pool.execute(
      'SELECT COUNT(*) AS row_count FROM products WHERE id = ?',
      [product.id]
    );
    assert.equal(Number(afterInvalid.row_count), 0);

    const createdResponse = await fetch(`${baseUrl}/products`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(product),
    });
    assert.equal(createdResponse.status, 201);
    const created = await createdResponse.json();
    assert.equal(created.product.id, product.id);

    const [[after]] = await service.database.pool.execute(
      'SELECT COUNT(*) AS row_count FROM products WHERE id = ?',
      [product.id]
    );
    assert.equal(Number(after.row_count), 1);
    const catalogResponse = await fetch(`${baseUrl}/products`);
    const catalog = await catalogResponse.json();
    assert.equal(catalog.products.filter((item) => item.id === product.id).length, 1);
    assert.equal((await observer.getProductById(product.id)).name, product.name);

    const duplicateResponse = await fetch(`${baseUrl}/products`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(product),
    });
    assert.equal(duplicateResponse.status, 409);
    const [[afterDuplicate]] = await service.database.pool.execute(
      'SELECT COUNT(*) AS row_count FROM products WHERE id = ?',
      [product.id]
    );
    assert.equal(Number(afterDuplicate.row_count), 1);
  });

  await t.test('request-log API uses database pagination and returns total/navigation metadata', async () => {
    await service.updateConfig({ algorithm: 'fixed-window', limit: 100, windowMs: 10000 });
    const clientId = 'mysql-pagination-client';
    timestampMs = 100000;
    for (let index = 0; index < 23; index += 1) {
      await service.processPurchase({ clientId, productId: 'prod-103' });
    }

    const { app } = createApp({ rateLimitService: service });
    const server = await new Promise((resolve) => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    servers.push(server);
    const baseUrl = `http://127.0.0.1:${server.address().port}/api/logs`;
    const readPage = async (page) => {
      const response = await fetch(
        `${baseUrl}?clientId=${clientId}&page=${page}&pageSize=10`
      );
      assert.equal(response.status, 200);
      return response.json();
    };

    const first = await readPage(1);
    const second = await readPage(2);
    const third = await readPage(3);
    assert.equal(first.totalRecords, 23);
    assert.equal(first.logs.length, 10);
    assert.equal(first.hasPreviousPage, false);
    assert.equal(first.nextPage, 2);
    assert.equal(second.logs.length, 10);
    assert.equal(second.previousPage, 1);
    assert.equal(third.logs.length, 3);
    assert.equal(third.hasNextPage, false);
    assert.equal(third.nextPage, null);
    const invalidPageSize = await fetch(`${baseUrl}?page=1&pageSize=101`);
    assert.equal(invalidPageSize.status, 400);
  });

  await t.test('expiry policy preserves active rows and skips rows locked by active transactions', async () => {
    const clientId = `mysql-expiry-${crypto.randomBytes(4).toString('hex')}`;
    const stateRowCount = async (algorithm) => {
      const [[row]] = await service.database.pool.execute(
        'SELECT COUNT(*) AS row_count FROM rate_limit_states WHERE algorithm = ? AND client_id = ?',
        [algorithm, clientId]
      );
      return Number(row.row_count);
    };
    const expireStateRow = async (algorithm) => {
      await service.database.pool.execute(
        `UPDATE rate_limit_states
         SET expires_at_ms = 0
         WHERE algorithm = ? AND client_id = ?`,
        [algorithm, clientId]
      );
    };
    const submit = (algorithm) => service.processPurchase({
      clientId,
      productId: 'prod-104',
      algorithm,
    });

    timestampMs = Date.now();
    await service.updateConfig({ algorithm: 'fixed-window', limit: 1, windowMs: 10000 });
    const fixedAllowed = await submit('fixed-window');
    assert.equal(fixedAllowed.decision, 'ALLOW');
    const [[fixedState]] = await service.database.pool.execute(
      'SELECT expires_at_ms FROM rate_limit_states WHERE algorithm = ? AND client_id = ?',
      ['fixed-window', clientId]
    );
    assert.equal(
      Number(fixedState.expires_at_ms),
      ((fixedAllowed.details.windowId + 1) * 10000) + 60000
    );
    await service.database.expireLimiterStates(timestampMs);
    assert.equal(await stateRowCount('fixed-window'), 1);
    assert.equal((await submit('fixed-window')).decision, 'BLOCK');

    await expireStateRow('fixed-window');
    const lockConnection = await service.database.pool.getConnection();
    try {
      await lockConnection.beginTransaction();
      await lockConnection.execute(
        'SELECT client_id FROM rate_limit_states WHERE algorithm = ? AND client_id = ? FOR UPDATE',
        ['fixed-window', clientId]
      );
      assert.equal(await service.database.expireLimiterStates(timestampMs), 0);
      assert.equal(await stateRowCount('fixed-window'), 1);
    } finally {
      await lockConnection.rollback();
      lockConnection.release();
    }
    await service.database.expireLimiterStates(timestampMs);
    assert.equal(await stateRowCount('fixed-window'), 0);

    await service.updateConfig({ algorithm: 'sliding-window', limit: 1, windowMs: 10000 });
    const slidingAllowed = await submit('sliding-window');
    assert.equal(slidingAllowed.decision, 'ALLOW');
    const [[slidingState]] = await service.database.pool.execute(
      'SELECT expires_at_ms FROM rate_limit_states WHERE algorithm = ? AND client_id = ?',
      ['sliding-window', clientId]
    );
    assert.equal(
      Number(slidingState.expires_at_ms),
      ((slidingAllowed.details.windowId + 2) * 10000) + 60000
    );
    await service.database.expireLimiterStates(timestampMs);
    assert.equal(await stateRowCount('sliding-window'), 1);
    assert.equal((await submit('sliding-window')).decision, 'BLOCK');
    await expireStateRow('sliding-window');
    await service.database.expireLimiterStates(timestampMs);
    assert.equal(await stateRowCount('sliding-window'), 0);

    await service.updateConfig({ algorithm: 'token-bucket', limit: 1, windowMs: 10000 });
    const tokenAllowed = await submit('token-bucket');
    assert.equal(tokenAllowed.decision, 'ALLOW');
    const [[tokenState]] = await service.database.pool.execute(
      'SELECT expires_at_ms FROM rate_limit_states WHERE algorithm = ? AND client_id = ?',
      ['token-bucket', clientId]
    );
    assert.equal(
      Number(tokenState.expires_at_ms),
      tokenAllowed.details.lastRefillMs +
        Math.ceil((1 / service.config.refillRatePerSec) * 1000) +
        60000
    );
    await service.database.expireLimiterStates(timestampMs);
    assert.equal(await stateRowCount('token-bucket'), 1);
    assert.equal((await submit('token-bucket')).decision, 'BLOCK');
    await expireStateRow('token-bucket');
    await service.database.expireLimiterStates(timestampMs);
    assert.equal(await stateRowCount('token-bucket'), 0);
  });

  await t.test('separate backend process restores real limiter state after a full restart', async () => {
    await service.updateConfig({ algorithm: 'token-bucket', limit: 2, windowMs: 3600000 });
    const port = await findAvailablePort();
    const clientId = `mysql-process-restart-${crypto.randomBytes(4).toString('hex')}`;
    const backendUrl = `http://127.0.0.1:${port}`;
    const purchase = async () => {
      const response = await fetch(`${backendUrl}/api/purchase`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId, productId: 'prod-105' }),
      });
      return { status: response.status, body: await response.json() };
    };
    const childEnv = {
      ...env,
      LIMITER_STATE_GC_INTERVAL_MS: '1000',
    };

    const firstProcess = startBackendProcess(childEnv, port, children);
    await waitForBackend(firstProcess, port);
    assert.ok(firstProcess.pid > 0);
    assert.equal((await fetch(`${backendUrl}/api/health/database`)).status, 200);
    const scheduledGcClient = `mysql-scheduled-gc-${crypto.randomBytes(4).toString('hex')}`;
    await service.database.pool.execute(
      `INSERT INTO rate_limit_states (algorithm, client_id, state_json, expires_at_ms)
       VALUES (?, ?, ?, 0)`,
      ['fixed-window', scheduledGcClient, JSON.stringify({ windowId: 0, count: 1 })]
    );
    const gcDeadline = Date.now() + 5000;
    let scheduledGcRowCount = 1;
    while (Date.now() < gcDeadline && scheduledGcRowCount > 0) {
      const [[row]] = await service.database.pool.execute(
        'SELECT COUNT(*) AS row_count FROM rate_limit_states WHERE algorithm = ? AND client_id = ?',
        ['fixed-window', scheduledGcClient]
      );
      scheduledGcRowCount = Number(row.row_count);
      if (scheduledGcRowCount > 0) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    assert.equal(scheduledGcRowCount, 0, 'scheduled cleanup removes expired states');
    assert.equal((await purchase()).status, 200);
    assert.equal((await purchase()).status, 200);
    assert.equal((await purchase()).status, 429);

    await stopBackendProcess(firstProcess);
    assert.ok(
      firstProcess.exitCode === 0 || firstProcess.signalCode === 'SIGTERM',
      `Backend process did not stop cleanly: exit=${firstProcess.exitCode}, signal=${firstProcess.signalCode}\n${firstProcess.output}`
    );

    const restartedProcess = startBackendProcess(childEnv, port, children);
    await waitForBackend(restartedProcess, port);
    assert.ok(restartedProcess.pid > 0);
    assert.equal((await fetch(`${backendUrl}/api/health/database`)).status, 200);
    const restoredDecision = await purchase();
    assert.equal(restoredDecision.status, 429);
    assert.equal(restoredDecision.body.decision, 'BLOCK');
    const [[persistedCounts]] = await service.database.pool.execute(
      `SELECT
        (SELECT COUNT(*) FROM request_logs WHERE client_id = ?) AS log_count,
        (SELECT COUNT(*) FROM purchase_requests WHERE client_id = ?) AS purchase_count`,
      [clientId, clientId]
    );
    assert.equal(Number(persistedCounts.log_count), 4);
    assert.equal(Number(persistedCounts.purchase_count), 2);
  });

  await t.test('unavailable MySQL returns HTTP 503 instead of allowing an unmetered purchase', async () => {
    const port = await findAvailablePort();
    const unavailableDatabasePort = await findAvailablePort();
    const clientId = `mysql-outage-${crypto.randomBytes(4).toString('hex')}`;
    const childEnv = {
      ...env,
      DB_PORT: String(unavailableDatabasePort),
      LIMITER_STATE_GC_INTERVAL_MS: '1000',
    };
    const backend = startBackendProcess(childEnv, port, children);
    await waitForBackend(backend, port);
    const response = await fetch(`http://127.0.0.1:${port}/api/purchase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId, productId: 'prod-105' }),
    });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, 'Service Unavailable');
    const [[row]] = await service.database.pool.execute(
      'SELECT COUNT(*) AS request_count FROM request_logs WHERE client_id = ?',
      [clientId]
    );
    assert.equal(Number(row.request_count), 0);
  });

  await t.test('global policy activation persists across restart and isolates independent tests in MySQL', async () => {
    const port = await findAvailablePort();
    const backendUrl = `http://127.0.0.1:${port}`;
    const childEnv = {
      ...env,
      LIMITER_STATE_GC_INTERVAL_MS: '60000',
    };

    const firstProcess = startBackendProcess(childEnv, port, children);
    await waitForBackend(firstProcess, port);

    const activateRes = await fetch(`${backendUrl}/api/policy/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ algorithm: 'fixed-window', limit: 2, windowMs: 60000 }),
    });
    assert.equal(activateRes.status, 200);
    assert.equal((await activateRes.json()).activeAlgorithm, 'fixed-window');

    const testClient = `mysql-isolated-${crypto.randomBytes(4).toString('hex')}`;
    const indepRes = await fetch(`${backendUrl}/api/test/token-bucket`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientId: testClient,
        productId: 'prod-101',
        capacity: 1,
        refillRatePerSec: 0.1,
      }),
    });
    assert.equal(indepRes.status, 200);
    assert.equal((await indepRes.json()).algorithm, 'token-bucket');

    const indepBlocked = await fetch(`${backendUrl}/api/test/token-bucket`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientId: testClient,
        productId: 'prod-101',
        capacity: 1,
        refillRatePerSec: 0.1,
      }),
    });
    assert.equal(indepBlocked.status, 429);

    await stopBackendProcess(firstProcess);

    const restartedProcess = startBackendProcess(childEnv, port, children);
    await waitForBackend(restartedProcess, port);

    const restoredConfig = await (await fetch(`${backendUrl}/api/config`)).json();
    assert.equal(restoredConfig.config.algorithm, 'fixed-window');
    assert.equal(restoredConfig.config.limit, 2);

    // Storefront Buy Now uses restored fixed-window and is unaffected by testClient's token-bucket test
    const sf1 = await fetch(`${backendUrl}/api/purchase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `rst-${testClient}-1` },
      body: JSON.stringify({ clientId: testClient, productId: 'prod-101', algorithm: 'token-bucket' }),
    });
    const sf2 = await fetch(`${backendUrl}/api/purchase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `rst-${testClient}-2` },
      body: JSON.stringify({ clientId: testClient, productId: 'prod-101' }),
    });
    const sf3 = await fetch(`${backendUrl}/api/purchase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `rst-${testClient}-3` },
      body: JSON.stringify({ clientId: testClient, productId: 'prod-101' }),
    });
    assert.equal(sf1.status, 200);
    assert.equal((await sf1.json()).algorithm, 'fixed-window');
    assert.equal(sf2.status, 200);
    assert.equal(sf3.status, 429);

    const [[counts]] = await service.database.pool.execute(
      `SELECT
        (SELECT COUNT(*) FROM purchase_requests WHERE client_id = ?) AS purchases,
        (SELECT COUNT(*) FROM request_logs WHERE client_id = ? AND source = 'independent-test') AS test_logs,
        (SELECT COUNT(*) FROM request_logs WHERE client_id = ? AND source = 'storefront') AS sf_logs`,
      [testClient, testClient, testClient]
    );
    assert.equal(Number(counts.purchases), 2);
    assert.equal(Number(counts.test_logs), 2);
    assert.equal(Number(counts.sf_logs), 3);
  });
});
