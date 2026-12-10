const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../src/app');
const { ALLOWED_MESSAGE, BLOCKED_MESSAGE } = require('../src/services/rateLimitService');

async function startTestServer() {
  const { app, rateLimitService } = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return { server, baseUrl, rateLimitService };
}

test('API health, products, and config endpoints work with validation', async () => {
  const { server, baseUrl } = await startTestServer();
  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthData = await healthRes.json();
    assert.equal(healthData.status, 'ok');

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
