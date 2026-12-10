const FixedWindowCounter = require('./fixedWindow');
const SlidingWindowCounter = require('./slidingWindow');
const TokenBucket = require('./tokenBucket');

const ALGORITHMS = {
  FIXED_WINDOW: 'fixed-window',
  SLIDING_WINDOW: 'sliding-window',
  TOKEN_BUCKET: 'token-bucket',
};

function createRateLimiter(algorithm, config) {
  switch (algorithm) {
    case ALGORITHMS.FIXED_WINDOW:
      return new FixedWindowCounter(config);
    case ALGORITHMS.SLIDING_WINDOW:
      return new SlidingWindowCounter(config);
    case ALGORITHMS.TOKEN_BUCKET:
      return new TokenBucket(config);
    default:
      throw new Error(`Unsupported rate-limiting algorithm: ${algorithm}`);
  }
}

module.exports = {
  ALGORITHMS,
  FixedWindowCounter,
  SlidingWindowCounter,
  TokenBucket,
  createRateLimiter,
};
