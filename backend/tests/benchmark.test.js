const test = require('node:test');
const assert = require('node:assert/strict');
const { ALGORITHMS } = require('../src/algorithms');
const {
  benchmarkDataset,
  generateBoundaryClusterDataset,
} = require('../../benchmarks/benchmark');

test('boundary benchmark compares all algorithms on the same 100-request dataset', () => {
  const dataset = generateBoundaryClusterDataset();
  const config = { limit: 10, windowMs: 10000 };
  const algorithms = [
    ALGORITHMS.FIXED_WINDOW,
    ALGORITHMS.SLIDING_WINDOW,
    ALGORITHMS.TOKEN_BUCKET,
  ];

  assert.equal(dataset.length, 100);
  assert.equal(dataset[dataset.length - 1] - dataset[0], 990);
  assert.ok(dataset.slice(0, 50).every((timestamp) => timestamp < config.windowMs));
  assert.ok(dataset.slice(50).every((timestamp) => timestamp >= config.windowMs));

  const results = algorithms.map((algorithm) =>
    benchmarkDataset(algorithm, dataset, config, 10)
  );

  assert.deepEqual(
    results.map(({ algorithm, allowed, blocked, excessOverLimit }) => ({
      algorithm,
      allowed,
      blocked,
      excessOverLimit,
    })),
    [
      { algorithm: 'fixed-window', allowed: 20, blocked: 80, excessOverLimit: 10 },
      { algorithm: 'sliding-window', allowed: 10, blocked: 90, excessOverLimit: 0 },
      { algorithm: 'token-bucket', allowed: 10, blocked: 90, excessOverLimit: 0 },
    ]
  );
  assert.ok(results.every((result) => result.totalExecMs > 0));
  assert.ok(results.every((result) => result.totalOperations === 1000));
});
