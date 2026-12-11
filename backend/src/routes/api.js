const express = require('express');

function createApiRouter(rateLimitService) {
  const router = express.Router();

  async function getHealthResponse() {
    await rateLimitService.checkDatabase();
    return {
      status: 'ok',
      service: 'FlashShield Rate Limiter API',
      database: { status: 'connected', engine: rateLimitService.database.engine },
      algorithm: (await rateLimitService.refreshConfig()).algorithm,
      timestamp: new Date().toISOString(),
    };
  }

  router.get('/health', async (req, res, next) => {
    try {
      res.json(await getHealthResponse());
    } catch (err) {
      next(err);
    }
  });

  router.get('/health/database', async (req, res, next) => {
    try {
      await rateLimitService.checkDatabase();
      res.json({ status: 'connected', database: rateLimitService.database.engine });
    } catch (err) {
      next(err);
    }
  });

  router.use(async (req, res, next) => {
    try {
      await rateLimitService.checkDatabase();
      next();
    } catch (err) {
      next(err);
    }
  });

  router.get('/products', async (req, res, next) => {
    try {
      res.json({ products: await rateLimitService.getProducts() });
    } catch (err) {
      next(err);
    }
  });

  router.post('/products', async (req, res, next) => {
    try {
      const product = await rateLimitService.createProduct(req.body);
      res.status(201).json({ product });
    } catch (err) {
      next(err);
    }
  });

  router.get('/config', async (req, res, next) => {
    try {
      res.json({ config: await rateLimitService.refreshConfig() });
    } catch (err) {
      next(err);
    }
  });

  router.put('/config', async (req, res, next) => {
    try {
      const updated = await rateLimitService.updateConfig(req.body || {});
      res.json({
        message: 'Rate limit configuration updated.',
        activeAlgorithm: updated.algorithm,
        updatedAt: updated.updatedAt,
        config: updated,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/policy/activate', async (req, res, next) => {
    try {
      const updated = await rateLimitService.activatePolicy(req.body || {});
      res.json({
        message: `Global algorithm activated: ${updated.algorithm}.`,
        activeAlgorithm: updated.algorithm,
        updatedAt: updated.updatedAt,
        config: updated,
      });
    } catch (err) {
      next(err);
    }
  });

  // Storefront Buy Now endpoint: backend strictly enforces the globally active algorithm from MySQL.
  router.post('/purchase', async (req, res, next) => {
    try {
      const { clientId, productId, idempotencyKey } = req.body || {};
      const outcome = await rateLimitService.processPurchase({
        clientId,
        productId,
        source: 'storefront',
        idempotencyKey: req.get('Idempotency-Key') || idempotencyKey,
      });
      if (outcome.httpStatus === 429 && outcome.retryAfterMs > 0) {
        res.set('Retry-After', String(Math.ceil(outcome.retryAfterMs / 1000)));
      }
      res.status(outcome.httpStatus).json(outcome);
    } catch (err) {
      next(err);
    }
  });

  async function handleIndependentTest(req, res, next) {
    try {
      const outcome = await rateLimitService.runIndependentTest({
        ...(req.body || {}),
        algorithm: req.params.algorithm,
        source: 'independent-test',
      });
      if (outcome.httpStatus === 429 && outcome.retryAfterMs > 0) {
        res.set('Retry-After', String(Math.ceil(outcome.retryAfterMs / 1000)));
      }
      res.status(outcome.httpStatus).json(outcome);
    } catch (err) {
      next(err);
    }
  }

  router.post('/test/:algorithm', handleIndependentTest);
  router.post('/algorithms/:algorithm/test', handleIndependentTest);

  router.get('/algorithms/:algorithm/state', async (req, res, next) => {
    try {
      const { clientId, scope } = req.query;
      res.json(
        await rateLimitService.getAlgorithmState(req.params.algorithm, {
          clientId,
          scope: scope || 'test',
        })
      );
    } catch (err) {
      next(err);
    }
  });

  router.post('/simulate', async (req, res, next) => {
    try {
      const report = await rateLimitService.simulateBurst(req.body || {});
      res.status(200).json(report);
    } catch (err) {
      next(err);
    }
  });

  router.get('/dashboard', async (req, res, next) => {
    try {
      res.json(await rateLimitService.getDashboardStats());
    } catch (err) {
      next(err);
    }
  });

  router.get('/sliding-window-state', async (req, res, next) => {
    try {
      const { clientId, scope } = req.query;
      res.json(await rateLimitService.getSlidingWindowState(clientId, scope));
    } catch (err) {
      next(err);
    }
  });

  router.get('/logs', async (req, res, next) => {
    try {
      const { decision, algorithm, source, clientId, search, sort, page, pageSize } = req.query;
      res.json(
        await rateLimitService.getLogs({
          decision,
          algorithm,
          source,
          clientId,
          search,
          sort,
          page,
          pageSize,
        })
      );
    } catch (err) {
      next(err);
    }
  });

  router.get('/benchmarks', (req, res, next) => {
    try {
      res.json(rateLimitService.getBenchmarks());
    } catch (err) {
      next(err);
    }
  });

  router.post('/reset', async (req, res, next) => {
    try {
      await rateLimitService.resetAll();
      res.json({
        message: 'All rate limiter counters, logs, and dashboard statistics have been reset.',
        config: rateLimitService.getConfig(),
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = createApiRouter;
