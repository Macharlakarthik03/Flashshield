const express = require('express');
const cors = require('cors');
const { RateLimitService } = require('./services/rateLimitService');
const createApiRouter = require('./routes/api');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');

function createApp(options = {}) {
  const app = express();
  const rateLimitService = options.rateLimitService || new RateLimitService(options);

  app.use(cors());
  app.use(express.json());

  app.get('/', (req, res) => {
    res.json({
      name: 'FlashShield API',
      description: 'E-Commerce Flash Sale Protection System using Rate Limiting Algorithms',
      endpoints: [
        'GET /api/health',
        'GET /api/health/database',
        'GET /api/products',
        'POST /api/products',
        'GET /api/config',
        'PUT /api/config',
        'POST /api/policy/activate',
        'POST /api/purchase',
        'POST /api/test/:algorithm',
        'GET /api/algorithms/:algorithm/state',
        'POST /api/simulate',
        'GET /api/dashboard',
        'GET /api/sliding-window-state',
        'GET /api/logs',
        'GET /api/benchmarks',
        'POST /api/reset',
      ],
    });
  });

  app.use('/api', createApiRouter(rateLimitService));
  app.use(notFoundHandler);
  app.use(errorHandler);

  return { app, rateLimitService };
}

module.exports = { createApp };
