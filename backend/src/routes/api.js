const express = require('express');

function createApiRouter(rateLimitService) {
  const router = express.Router();

  router.get('/health', (req, res) => {
    res.json({
      status: 'ok',
      service: 'FlashShield Rate Limiter API',
      algorithm: rateLimitService.getConfig().algorithm,
      timestamp: new Date().toISOString(),
    });
  });

  router.get('/products', (req, res) => {
    res.json({
      products: rateLimitService.getProducts(),
    });
  });

  router.get('/config', (req, res) => {
    res.json({
      config: rateLimitService.getConfig(),
    });
  });

  router.put('/config', (req, res, next) => {
    try {
      const updated = rateLimitService.updateConfig(req.body || {});
      res.json({
        message: 'Rate limit configuration updated.',
        config: updated,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/purchase', async (req, res, next) => {
    try {
      const outcome = await rateLimitService.processPurchase(req.body || {});
      if (outcome.httpStatus === 429 && outcome.retryAfterMs > 0) {
        res.set('Retry-After', String(Math.ceil(outcome.retryAfterMs / 1000)));
      }
      res.status(outcome.httpStatus).json(outcome);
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

  router.get('/dashboard', (req, res) => {
    res.json(rateLimitService.getDashboardStats());
  });

  router.get('/sliding-window-state', (req, res, next) => {
    try {
      const { clientId } = req.query;
      res.json(rateLimitService.getSlidingWindowState(clientId));
    } catch (err) {
      next(err);
    }
  });

  router.get('/logs', (req, res) => {
    const { decision, algorithm, clientId, search, sort } = req.query;
    res.json(rateLimitService.getLogs({ decision, algorithm, clientId, search, sort }));
  });

  router.get('/benchmarks', (req, res, next) => {
    try {
      res.json(rateLimitService.getBenchmarks());
    } catch (err) {
      next(err);
    }
  });

  router.post('/reset', (req, res) => {
    rateLimitService.resetAll();
    res.json({
      message: 'All rate limiter counters, logs, and dashboard statistics have been reset.',
      config: rateLimitService.getConfig(),
    });
  });

  return router;
}

module.exports = createApiRouter;
