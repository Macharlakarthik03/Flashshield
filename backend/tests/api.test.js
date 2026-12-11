const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { ALLOWED_MESSAGE, BLOCKED_MESSAGE } = require('../src/services/rateLimitService');
const DatabaseUnavailableError = require('../src/database/databaseUnavailableError');
const MemoryDatabase = require('./support/memoryDatabase');

async function startTestServer(database = new MemoryDatabase()) {
  const { app, rateLimitService } = createApp({ database });
  await rateLimitService.initialize();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return { server, baseUrl, rateLimitService, database };
}

test('API health, products, and config endpoints work with validation', async () => {
  const { server, baseUrl } = await startTestServer();
  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthData = await healthRes.json();
    assert.equal(healthData.status, 'ok');
    assert.equal(healthData.database.status, 'connected');

    const databaseHealthRes = await fetch(`${baseUrl}/api/health/database`);
    assert.equal(databaseHealthRes.status, 200);
    assert.equal((await databaseHealthRes.json()).database, 'test-memory');

    const prodRes = await fetch(`${baseUrl}/api/products`);
    assert.equal(prodRes.status, 200);
    const prodData = await prodRes.json();
    assert.ok(Array.isArray(prodData.products) && prodData.products.length >= 6);

    const cfgPut = await fetch(`${baseUrl}/api/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ algorithm: 'fixed-window', limit: 3, windowMs: 5000 }),
    });
    assert.equal(cfgPut.status, 200);
    const cfgBody = await cfgPut.json();
    assert.equal(cfgBody.config.algorithm, 'fixed-window');
    assert.equal(cfgBody.config.limit, 3);

    const badCfg = await fetch(`${baseUrl}/api/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ algorithm: 'invalid-algo', limit: -1 }),
    });
    assert.equal(badCfg.status, 400);
  } finally {
    server.close();
  }
});

test('purchase idempotency replays one committed operation without rejecting separate purchases', async () => {
  const { server, baseUrl, database } = await startTestServer();
  const makePurchase = (idempotencyKey) => fetch(`${baseUrl}/api/purchase`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    },
    body: JSON.stringify({ clientId: 'idempotent-client', productId: 'prod-101' }),
  });

  try {
    const duplicateResponses = await Promise.all(
      Array.from({ length: 8 }, () => makePurchase('operation-retry-key'))
    );
    const duplicateBodies = await Promise.all(duplicateResponses.map((response) => response.json()));
    assert.ok(duplicateResponses.every((response) => response.status === 200));
    assert.equal(new Set(duplicateBodies.map((body) => body.requestId)).size, 1);
    assert.equal(database.logs.length, 1);
    assert.equal(database.orderCounts.get('prod-101'), 1);

    const mismatchedRetry = await fetch(`${baseUrl}/api/purchase`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'operation-retry-key',
      },
      body: JSON.stringify({ clientId: 'different-client', productId: 'prod-101' }),
    });
    assert.equal(mismatchedRetry.status, 409);
    assert.equal(database.logs.length, 1);

    const separateResponses = await Promise.all([
      makePurchase('separate-purchase-one'),
      makePurchase('separate-purchase-two'),
    ]);
    assert.ok(separateResponses.every((response) => response.status === 200));
    const separateBodies = await Promise.all(separateResponses.map((response) => response.json()));
    assert.equal(new Set(separateBodies.map((body) => body.requestId)).size, 2);
    assert.equal(database.logs.length, 3);
    assert.equal(database.orderCounts.get('prod-101'), 3);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('product creation is persisted, listed, and rejects duplicate primary keys', async () => {
  const { server, baseUrl, database } = await startTestServer();
  const product = {
    id: 'api-created-product',
    name: 'API Created Product',
    category: 'Accessories',
    originalPrice: 100,
    flashPrice: 80,
    discountPercent: 20,
    stockAvailable: 4,
    badge: 'New',
    image: '/products/charger.svg',
    description: 'Created through the product API.',
  };

  try {
    const createdResponse = await fetch(`${baseUrl}/api/products`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(product),
    });
    assert.equal(createdResponse.status, 201);
    assert.equal((await createdResponse.json()).product.id, product.id);
    assert.equal((await database.getProducts()).filter((item) => item.id === product.id).length, 1);

    const catalogResponse = await fetch(`${baseUrl}/api/products`);
    const catalog = await catalogResponse.json();
    assert.equal(catalog.products.filter((item) => item.id === product.id).length, 1);

    const duplicateResponse = await fetch(`${baseUrl}/api/products`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(product),
    });
    assert.equal(duplicateResponse.status, 409);
    assert.equal((await database.getProducts()).filter((item) => item.id === product.id).length, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('test database adapter preserves products, settings, purchases, and logs across a service restart', async () => {
  const database = new MemoryDatabase();
  const firstRun = await startTestServer(database);

  try {
    const configRes = await fetch(`${firstRun.baseUrl}/api/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ algorithm: 'token-bucket', limit: 2, windowMs: 10000 }),
    });
    assert.equal(configRes.status, 200);

    const purchaseRes = await fetch(`${firstRun.baseUrl}/api/purchase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'persistent-client', productId: 'prod-101' }),
    });
    assert.equal(purchaseRes.status, 200);
  } finally {
    await new Promise((resolve) => firstRun.server.close(resolve));
  }

  const secondRun = await startTestServer(database);
  try {
    const config = await (await fetch(`${secondRun.baseUrl}/api/config`)).json();
    assert.equal(config.config.algorithm, 'token-bucket');
    assert.equal(config.config.limit, 2);

    const products = await (await fetch(`${secondRun.baseUrl}/api/products`)).json();
    assert.equal(products.products.find((product) => product.id === 'prod-101').acceptedOrders, 1);

    const logs = await (await fetch(`${secondRun.baseUrl}/api/logs`)).json();
    assert.equal(logs.total, 1);
    assert.equal(logs.logs[0].clientId, 'persistent-client');
  } finally {
    await new Promise((resolve) => secondRun.server.close(resolve));
  }
});

test('database health is explicit when the service has not connected', async () => {
  const { app } = createApp({
    database: {
      initialize: async () => {
        throw new DatabaseUnavailableError('Test database is unavailable.');
      },
    },
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/health`);
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, 'Service Unavailable');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('database outages return 503 for purchases and resume safely after recovery', async () => {
  const database = new MemoryDatabase();
  let databaseAvailable = true;
  const healthCheck = database.healthCheck.bind(database);
  database.healthCheck = async () => {
    if (!databaseAvailable) {
      throw new DatabaseUnavailableError('MySQL is temporarily unavailable.');
    }
    return healthCheck();
  };
  const { server, baseUrl } = await startTestServer(database);
  const purchase = () => fetch(`${baseUrl}/api/purchase`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId: 'outage-client', productId: 'prod-101' }),
  });

  try {
    databaseAvailable = false;
    const unavailableResponse = await purchase();
    assert.equal(unavailableResponse.status, 503);
    assert.equal((await unavailableResponse.json()).error, 'Service Unavailable');
    assert.equal((await database.getRequestLogs({ page: 1, pageSize: 10 })).totalRecords, 0);

    databaseAvailable = true;
    const recoveredResponse = await purchase();
    assert.equal(recoveredResponse.status, 200);
    assert.equal((await database.getRequestLogs({ page: 1, pageSize: 10 })).totalRecords, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('unexpected persistence failures return HTTP 500 instead of a success response', async () => {
  const database = new MemoryDatabase();
  database.recordRequest = async () => {
    throw new Error('simulated persistence failure');
  };
  const { server, baseUrl } = await startTestServer(database);

  try {
    const response = await fetch(`${baseUrl}/api/purchase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'error-client', productId: 'prod-101' }),
    });
    const body = await response.json();

    assert.equal(response.status, 500);
    assert.equal(body.error, 'Internal Server Error');
    assert.equal(body.message, 'simulated persistence failure');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('POST /api/purchase enforces rate limits across all 3 algorithms and returns 200/429/400', async () => {
  const { server, baseUrl } = await startTestServer();
  try {
    // 400 validation checks
    const missingClient = await fetch(`${baseUrl}/api/purchase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ productId: 'prod-101' }),
    });
    assert.equal(missingClient.status, 400);

    const badProduct = await fetch(`${baseUrl}/api/purchase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: 'user-1', productId: 'prod-missing' }),
    });
    assert.equal(badProduct.status, 400);

    for (const algo of ['fixed-window', 'sliding-window', 'token-bucket']) {
      await fetch(`${baseUrl}/api/reset`, { method: 'POST' });
      await fetch(`${baseUrl}/api/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ algorithm: algo, limit: 3, windowMs: 10000 }),
      });

      const statuses = [];
      for (let i = 0; i < 4; i += 1) {
        const res = await fetch(`${baseUrl}/api/purchase`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clientId: 'buyer-1', productId: 'prod-101' }),
        });
        const body = await res.json();
        statuses.push(res.status);
        if (i < 3) {
          assert.equal(res.status, 200);
          assert.equal(body.message, ALLOWED_MESSAGE);
          assert.equal(body.decision, 'ALLOW');
        } else {
          assert.equal(res.status, 429);
          assert.ok(Number(res.headers.get('retry-after')) >= 1);
          assert.equal(body.message, BLOCKED_MESSAGE);
          assert.equal(body.decision, 'BLOCK');
        }
      }
      assert.deepEqual(statuses, [200, 200, 200, 429]);
    }
  } finally {
    server.close();
  }
});

test('POST /api/purchase concurrent burst never exceeds limit', async () => {
  const { server, baseUrl } = await startTestServer();
  try {
    await fetch(`${baseUrl}/api/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ algorithm: 'sliding-window', limit: 4, windowMs: 10000 }),
    });

    const responses = await Promise.all(
      Array.from({ length: 12 }, () =>
        fetch(`${baseUrl}/api/purchase`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clientId: 'concurrent-user', productId: 'prod-102' }),
        })
      )
    );

    const allowed = responses.filter((r) => r.status === 200).length;
    const blocked = responses.filter((r) => r.status === 429).length;
    assert.equal(allowed, 4);
    assert.equal(blocked, 8);
  } finally {
    server.close();
  }
});

test('POST /api/simulate, GET /api/dashboard, GET /api/sliding-window-state, and GET /api/logs stay consistent', async () => {
  const { server, baseUrl } = await startTestServer();
  try {
    const simRes = await fetch(`${baseUrl}/api/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientId: 'sim-buyer',
        productId: 'prod-103',
        algorithm: 'sliding-window',
        limit: 5,
        windowMs: 10000,
        requestCount: 8,
      }),
    });
    assert.equal(simRes.status, 200);
    const simData = await simRes.json();
    assert.equal(simData.summary.totalRequests, 8);
    assert.equal(simData.summary.allowedCount, 5);
    assert.equal(simData.summary.blockedCount, 3);

    const dashRes = await fetch(`${baseUrl}/api/dashboard`);
    const dashData = await dashRes.json();
    assert.equal(dashData.totalRequests, 8);
    assert.equal(dashData.allowedRequests, 5);
    assert.equal(dashData.blockedRequests, 3);
    assert.equal(dashData.clientStats[0].clientId, 'sim-buyer');

    const swRes = await fetch(`${baseUrl}/api/sliding-window-state?clientId=sim-buyer`);
    const swData = await swRes.json();
    assert.equal(swData.activeClient.clientId, 'sim-buyer');
    assert.equal(swData.activeClient.currentCount, 5);
    assert.equal(swData.activeClient.limit, 5);

    const logsRes = await fetch(`${baseUrl}/api/logs?decision=BLOCK`);
    const logsData = await logsRes.json();
    assert.equal(logsData.total, 3);
    assert.ok(logsData.logs.every((l) => l.httpStatus === 429));

    const benchRes = await fetch(`${baseUrl}/api/benchmarks`);
    assert.equal(benchRes.status, 200);
    const benchData = await benchRes.json();
    assert.equal(benchData.available, true);
    assert.equal(benchData.results.headlineFinding.fixedWindowExcessRequests, 10);
    assert.equal(benchData.results.headlineFinding.slidingWindowExcessRequests, 0);
  } finally {
    server.close();
  }
});

test('GET /api/logs paginates filtered results and reports navigation metadata', async () => {
  const { server, baseUrl } = await startTestServer();
  try {
    await fetch(`${baseUrl}/api/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ algorithm: 'fixed-window', limit: 100, windowMs: 10000 }),
    });

    for (let index = 0; index < 23; index += 1) {
      const response = await fetch(`${baseUrl}/api/purchase`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: 'pagination-client',
          productId: 'prod-101',
        }),
      });
      assert.equal(response.status, 200);
    }

    const fetchPage = async (page) => {
      const response = await fetch(
        `${baseUrl}/api/logs?clientId=pagination-client&page=${page}&pageSize=10`
      );
      assert.equal(response.status, 200);
      return response.json();
    };
    const first = await fetchPage(1);
    const second = await fetchPage(2);
    const third = await fetchPage(3);

    assert.equal(first.totalRecords, 23);
    assert.equal(first.logs.length, 10);
    assert.equal(first.page, 1);
    assert.equal(first.hasPreviousPage, false);
    assert.equal(first.nextPage, 2);
    assert.equal(second.logs.length, 10);
    assert.equal(second.hasPreviousPage, true);
    assert.equal(second.previousPage, 1);
    assert.equal(third.logs.length, 3);
    assert.equal(third.hasNextPage, false);
    assert.equal(third.nextPage, null);

    const invalidPageSize = await fetch(`${baseUrl}/api/logs?pageSize=101`);
    assert.equal(invalidPageSize.status, 400);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('global policy activation controls Storefront Buy Now while ignoring customer-supplied algorithm', async () => {
  const { server, baseUrl } = await startTestServer();
  try {
    // Reject invalid activation inputs
    const invalidActivation = await fetch(`${baseUrl}/api/policy/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ algorithm: 'token-bucket', capacity: 0, refillRatePerSec: -2 }),
    });
    assert.equal(invalidActivation.status, 400);

    // 1. Activate Fixed Window globally
    const fwActivate = await fetch(`${baseUrl}/api/policy/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ algorithm: 'fixed-window', limit: 2, windowMs: 10000 }),
    });
    assert.equal(fwActivate.status, 200);
    const fwBody = await fwActivate.json();
    assert.equal(fwBody.activeAlgorithm, 'fixed-window');
    assert.ok(fwBody.updatedAt);

    // Customer tries to spoof algorithm='token-bucket' in Storefront Buy Now; backend must ignore it
    const buySpoof = await fetch(`${baseUrl}/api/purchase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'sf-key-1' },
      body: JSON.stringify({
        clientId: 'sf-buyer',
        productId: 'prod-101',
        algorithm: 'token-bucket',
      }),
    });
    assert.equal(buySpoof.status, 200);
    const buySpoofBody = await buySpoof.json();
    assert.equal(buySpoofBody.algorithm, 'fixed-window');

    const buy2 = await fetch(`${baseUrl}/api/purchase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'sf-key-2' },
      body: JSON.stringify({ clientId: 'sf-buyer', productId: 'prod-101' }),
    });
    assert.equal(buy2.status, 200);

    const buy3 = await fetch(`${baseUrl}/api/purchase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'sf-key-3' },
      body: JSON.stringify({ clientId: 'sf-buyer', productId: 'prod-101' }),
    });
    assert.equal(buy3.status, 429);
    assert.equal((await buy3.json()).algorithm, 'fixed-window');

    // 2. Activate Sliding Window globally; previous fixed-window counter is preserved, sliding-window starts fresh
    const swActivate = await fetch(`${baseUrl}/api/policy/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ algorithm: 'sliding-window', limit: 3, windowMs: 10000 }),
    });
    assert.equal(swActivate.status, 200);
    assert.equal((await swActivate.json()).activeAlgorithm, 'sliding-window');

    const swBuy = await fetch(`${baseUrl}/api/purchase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'sf-key-4' },
      body: JSON.stringify({ clientId: 'sf-buyer', productId: 'prod-102' }),
    });
    assert.equal(swBuy.status, 200);
    assert.equal((await swBuy.json()).algorithm, 'sliding-window');

    // 3. Re-activate Fixed Window with unchanged config -> prior sf-buyer counter (2/2) is preserved (not silently wiped)
    await fetch(`${baseUrl}/api/policy/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ algorithm: 'fixed-window', limit: 2, windowMs: 10000 }),
    });
    const fwStillBlocked = await fetch(`${baseUrl}/api/purchase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'sf-key-5' },
      body: JSON.stringify({ clientId: 'sf-buyer', productId: 'prod-101' }),
    });
    assert.equal(fwStillBlocked.status, 429);

    // 4. Activate Token Bucket with capacity and refillRatePerSec
    const tbActivate = await fetch(`${baseUrl}/api/policy/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ algorithm: 'token-bucket', capacity: 2, refillRatePerSec: 1 }),
    });
    assert.equal(tbActivate.status, 200);
    const tbCfg = await tbActivate.json();
    assert.equal(tbCfg.activeAlgorithm, 'token-bucket');
    assert.equal(tbCfg.config.limit, 2);
    assert.equal(tbCfg.config.refillRatePerSec, 1);

    const tb1 = await fetch(`${baseUrl}/api/purchase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'sf-key-tb-1' },
      body: JSON.stringify({ clientId: 'tb-shopper', productId: 'prod-101' }),
    });
    assert.equal(tb1.status, 200);
    assert.equal((await tb1.json()).algorithm, 'token-bucket');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('independent algorithm tests and simulator do not alter global policy or mix with storefront counters', async () => {
  const { server, baseUrl, database } = await startTestServer();
  try {
    await fetch(`${baseUrl}/api/policy/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ algorithm: 'fixed-window', limit: 2, windowMs: 10000 }),
    });

    // Run independent test on Token Bucket using same clientId as Storefront
    for (let i = 0; i < 4; i += 1) {
      const testRes = await fetch(`${baseUrl}/api/test/token-bucket`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: 'shared-client-id',
          productId: 'prod-101',
          capacity: 2,
          refillRatePerSec: 0.1,
        }),
      });
      const testBody = await testRes.json();
      assert.equal(testBody.algorithm, 'token-bucket');
      assert.equal(testBody.globalActiveAlgorithm, 'fixed-window');
      assert.equal(testRes.status, i < 2 ? 200 : 429);
    }

    // Run Simulator on Sliding Window
    const simRes = await fetch(`${baseUrl}/api/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientId: 'shared-client-id',
        productId: 'prod-102',
        algorithm: 'sliding-window',
        limit: 1,
        windowMs: 10000,
        requestCount: 3,
      }),
    });
    assert.equal(simRes.status, 200);
    const simData = await simRes.json();
    assert.equal(simData.summary.algorithm, 'sliding-window');
    assert.equal(simData.summary.globalActiveAlgorithm, 'fixed-window');
    assert.equal(simData.summary.allowedCount, 1);
    assert.equal(simData.summary.blockedCount, 2);

    // Global active algorithm must STILL be fixed-window, and Storefront quota for shared-client-id is untouched
    const cfgAfter = await (await fetch(`${baseUrl}/api/config`)).json();
    assert.equal(cfgAfter.config.algorithm, 'fixed-window');

    const sf1 = await fetch(`${baseUrl}/api/purchase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'iso-sf-1' },
      body: JSON.stringify({ clientId: 'shared-client-id', productId: 'prod-101' }),
    });
    const sf2 = await fetch(`${baseUrl}/api/purchase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'iso-sf-2' },
      body: JSON.stringify({ clientId: 'shared-client-id', productId: 'prod-101' }),
    });
    const sf3 = await fetch(`${baseUrl}/api/purchase`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'iso-sf-3' },
      body: JSON.stringify({ clientId: 'shared-client-id', productId: 'prod-101' }),
    });
    assert.equal(sf1.status, 200);
    assert.equal(sf2.status, 200);
    assert.equal(sf3.status, 429);

    // Independent tests and simulator must NOT create Storefront purchase orders
    assert.equal(database.orderCounts.get('prod-101'), 2);
    assert.equal(database.orderCounts.get('prod-102') || 0, 0);

    // Logs filter cleanly by source
    const sfLogs = await (await fetch(`${baseUrl}/api/logs?source=storefront`)).json();
    const testLogs = await (await fetch(`${baseUrl}/api/logs?source=test`)).json();
    assert.equal(sfLogs.total, 3);
    assert.equal(testLogs.total, 7);

    // Simultaneous policy activation resolves deterministically to one active algorithm
    await Promise.all([
      fetch(`${baseUrl}/api/policy/activate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ algorithm: 'fixed-window', limit: 4, windowMs: 5000 }),
      }),
      fetch(`${baseUrl}/api/policy/activate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ algorithm: 'sliding-window', limit: 6, windowMs: 8000 }),
      }),
      fetch(`${baseUrl}/api/policy/activate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ algorithm: 'token-bucket', capacity: 5, refillRatePerSec: 2 }),
      }),
    ]);
    const finalCfg = (await (await fetch(`${baseUrl}/api/config`)).json()).config;
    assert.ok(['fixed-window', 'sliding-window', 'token-bucket'].includes(finalCfg.algorithm));
    assert.ok(finalCfg.algorithms['fixed-window'].limit === 4);
    assert.ok(finalCfg.algorithms['sliding-window'].limit === 6);
    assert.ok(finalCfg.algorithms['token-bucket'].capacity === 5);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
