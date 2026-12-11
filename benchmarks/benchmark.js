const fs = require('node:fs');
const path = require('node:path');
const {
  ALGORITHMS,
  FixedWindowCounter,
  SlidingWindowCounter,
  TokenBucket,
} = require('../backend/src/algorithms');

/**
 * Generates a deterministic dataset of 100 requests clustered tightly around
 * a 10,000ms window boundary (50 requests in [9500..9990], 50 in [10000..10490]).
 * All 100 requests fall inside a 990ms span (< 1 window duration).
 */
function generateBoundaryClusterDataset() {
  const timestamps = [];
  for (let i = 0; i < 50; i += 1) {
    timestamps.push(9500 + i * 10); // 9500..9990ms (Window 0)
  }
  for (let i = 0; i < 50; i += 1) {
    timestamps.push(10000 + i * 10); // 10000..10490ms (Window 1)
  }
  return timestamps;
}

/**
 * Generates 200 requests across 40 seconds (4 windows of 10s) with periodic mini-bursts.
 */
function generateSustainedDataset() {
  const timestamps = [];
  for (let i = 0; i < 200; i += 1) {
    // 5 requests per second across 40 seconds
    timestamps.push(i * 200);
  }
  return timestamps;
}

function createLimiterForBenchmark(algorithm, config) {
  switch (algorithm) {
    case ALGORITHMS.FIXED_WINDOW:
      return new FixedWindowCounter({ limit: config.limit, windowMs: config.windowMs });
    case ALGORITHMS.SLIDING_WINDOW:
      return new SlidingWindowCounter({ limit: config.limit, windowMs: config.windowMs });
    case ALGORITHMS.TOKEN_BUCKET:
      return new TokenBucket({
        capacity: config.limit,
        refillRatePerSec: config.limit / (config.windowMs / 1000),
        windowMs: config.windowMs,
      });
    default:
      throw new Error(`Unknown algorithm: ${algorithm}`);
  }
}

function benchmarkDataset(algorithm, dataset, config, iterations = 1000) {
  // Single deterministic pass for exact ALLOW / BLOCK counts
  const singleLimiter = createLimiterForBenchmark(algorithm, config);
  let allowed = 0;
  let blocked = 0;
  for (const ts of dataset) {
    const res = singleLimiter.allowRequest('bench-client', ts);
    if (res.allowed) allowed += 1;
    else blocked += 1;
  }

  // Exclude limiter construction from timing; reset state between identical passes.
  const timedLimiter = createLimiterForBenchmark(algorithm, config);
  const startNs = process.hrtime.bigint();
  for (let iter = 0; iter < iterations; iter += 1) {
    for (let i = 0; i < dataset.length; i += 1) {
      timedLimiter.allowRequest('bench-client', dataset[i]);
    }
    if (iter + 1 < iterations) {
      timedLimiter.reset('bench-client');
    }
  }
  const elapsedNs = process.hrtime.bigint() - startNs;
  const totalExecMs = Number(elapsedNs) / 1e6;
  const totalOperations = dataset.length * iterations;
  const avgExecTimePerRequestUs = (totalExecMs * 1000) / totalOperations;
  const throughputReqPerSec = Math.round((totalOperations / totalExecMs) * 1000);

  const timestampSpanMs = dataset.length > 0
    ? dataset[dataset.length - 1] - dataset[0]
    : 0;
  const excessOverLimit = timestampSpanMs < config.windowMs
    ? Math.max(0, allowed - config.limit)
    : null;

  return {
    algorithm,
    totalRequests: dataset.length,
    allowed,
    blocked,
    configuredLimit: config.limit,
    excessOverLimit,
    iterations,
    totalOperations,
    totalExecMs: Number(totalExecMs.toFixed(3)),
    avgExecTimePerRequestUs: Number(avgExecTimePerRequestUs.toFixed(4)),
    throughputReqPerSec,
  };
}

function measureMemoryFootprint(algorithm, config, clientCount = 10000) {
  if (typeof global.gc === 'function') {
    global.gc();
  }
  const before = process.memoryUsage().heapUsed;
  const limiter = createLimiterForBenchmark(algorithm, config);
  for (let i = 0; i < clientCount; i += 1) {
    limiter.allowRequest(`client-${i}`, 1000 + (i % 500));
  }
  const after = process.memoryUsage().heapUsed;
  const deltaBytes = Math.max(0, after - before);
  return {
    algorithm,
    clientCount,
    heapDeltaKB: Number((deltaBytes / 1024).toFixed(2)),
    bytesPerClientEstimate: Number((deltaBytes / clientCount).toFixed(1)),
  };
}

function runAllBenchmarks() {
  const config = {
    limit: 10,
    windowMs: 10000,
  };

  const boundaryDataset = generateBoundaryClusterDataset();
  const sustainedDataset = generateSustainedDataset();

  const algorithms = [
    ALGORITHMS.FIXED_WINDOW,
    ALGORITHMS.SLIDING_WINDOW,
    ALGORITHMS.TOKEN_BUCKET,
  ];

  // Warm up JIT slightly before timing
  for (const algo of algorithms) {
    benchmarkDataset(algo, boundaryDataset, config, 50);
  }

  const boundaryResults = algorithms.map((algo) =>
    benchmarkDataset(algo, boundaryDataset, config, 1000)
  );
  const sustainedResults = algorithms.map((algo) =>
    benchmarkDataset(algo, sustainedDataset, config, 500)
  );
  const memoryResults = algorithms.map((algo) =>
    measureMemoryFootprint(algo, config, 10000)
  );

  const fwBoundary = boundaryResults.find((r) => r.algorithm === ALGORITHMS.FIXED_WINDOW);
  const swBoundary = boundaryResults.find((r) => r.algorithm === ALGORITHMS.SLIDING_WINDOW);
  const tbBoundary = boundaryResults.find((r) => r.algorithm === ALGORITHMS.TOKEN_BUCKET);

  const summary = {
    generatedAt: new Date().toISOString(),
    nodeVersion: process.version,
    platform: `${process.platform}-${process.arch}`,
    configuration: {
      limit: config.limit,
      windowMs: config.windowMs,
      tokenBucketCapacity: config.limit,
      tokenBucketRefillRatePerSec: config.limit / (config.windowMs / 1000),
    },
    headlineFinding: {
      boundaryClusterSpanMs: 990,
      requestsInDataset: boundaryDataset.length,
      statedLimitPerWindow: config.limit,
      fixedWindowAllowed: fwBoundary.allowed,
      fixedWindowExcessRequests: fwBoundary.excessOverLimit,
      slidingWindowAllowed: swBoundary.allowed,
      slidingWindowExcessRequests: swBoundary.excessOverLimit,
      tokenBucketAllowed: tbBoundary.allowed,
      tokenBucketExcessRequests: tbBoundary.excessOverLimit,
      burstReductionCount: fwBoundary.allowed - swBoundary.allowed,
      description: `Within a 990ms boundary cluster (limit=${config.limit} per 10s), Fixed Window Counter admitted ${fwBoundary.allowed} requests (${fwBoundary.excessOverLimit} excess, 2x limit), whereas Sliding Window Counter admitted ${swBoundary.allowed} (${swBoundary.excessOverLimit} excess) and Token Bucket admitted ${tbBoundary.allowed} (${tbBoundary.excessOverLimit} excess).`,
    },
    workloads: {
      boundaryCluster: {
        name: 'Boundary Burst Cluster (100 requests in 990ms across t=10s boundary)',
        datasetSize: boundaryDataset.length,
        timeSpanMs: [boundaryDataset[0], boundaryDataset[boundaryDataset.length - 1]],
        results: boundaryResults,
      },
      sustainedTraffic: {
        name: 'Sustained Multi-Window Traffic (200 requests across 40s / 4 windows)',
        datasetSize: sustainedDataset.length,
        timeSpanMs: [sustainedDataset[0], sustainedDataset[sustainedDataset.length - 1]],
        results: sustainedResults,
      },
    },
    memoryFootprint: {
      clientCount: 10000,
      results: memoryResults,
    },
  };

  return summary;
}

function writeOutputs(summary) {
  const resultsDir = path.join(__dirname, 'results');
  fs.mkdirSync(resultsDir, { recursive: true });

  const jsonPath = path.join(resultsDir, 'benchmark-results.json');
  fs.writeFileSync(jsonPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');

  const boundaryRows = summary.workloads.boundaryCluster.results
    .map(
      (r) =>
        `| ${r.algorithm} | ${r.totalRequests} | ${r.allowed} | ${r.blocked} | ${r.excessOverLimit} | ${r.avgExecTimePerRequestUs} us | ${r.throughputReqPerSec.toLocaleString('en-US')} req/s |`
    )
    .join('\n');

  const sustainedRows = summary.workloads.sustainedTraffic.results
    .map(
      (r) =>
        `| ${r.algorithm} | ${r.totalRequests} | ${r.allowed} | ${r.blocked} | ${r.avgExecTimePerRequestUs} us | ${r.throughputReqPerSec.toLocaleString('en-US')} req/s |`
    )
    .join('\n');

  const memoryRows = summary.memoryFootprint.results
    .map(
      (m) => `| ${m.algorithm} | ${m.clientCount.toLocaleString('en-US')} | ${m.heapDeltaKB} KB | ~${m.bytesPerClientEstimate} B |`
    )
    .join('\n');

  const md = `# FlashShield Benchmark Results

- **Generated At:** ${summary.generatedAt}
- **Runtime:** Node.js ${summary.nodeVersion} (${summary.platform})
- **Configuration:** Limit = ${summary.configuration.limit} requests / ${summary.configuration.windowMs}ms (Token Bucket capacity = ${summary.configuration.tokenBucketCapacity}, refill = ${summary.configuration.tokenBucketRefillRatePerSec} tokens/sec)

## Headline Result (Boundary Burst)

> ${summary.headlineFinding.description}

## Workload 1: Boundary Burst Cluster (100 requests in 990ms across 10s window boundary)

| Algorithm | Total Requests | Allowed | Blocked | Excess Over Limit | Avg Time / Req | Throughput |
|---|---:|---:|---:|---:|---:|---:|
${boundaryRows}

## Workload 2: Sustained Traffic (200 requests across 40s / 4 windows)

| Algorithm | Total Requests | Allowed | Blocked | Avg Time / Req | Throughput |
|---|---:|---:|---:|---:|---:|
${sustainedRows}

## Memory Footprint (10,000 Active Clients)

| Algorithm | Clients | Heap Delta | Est. Bytes / Client |
|---|---:|---:|---:|
${memoryRows}

## Measurement Notes

- Timestamps above are simulated inputs. Execution time is measured separately with \`process.hrtime.bigint()\` over repeated in-process algorithm calls; limiter construction is excluded and client state is reset between passes.
- Throughput excludes HTTP, MySQL, and frontend overhead, so it is not an end-to-end server capacity measurement.
- Heap delta is a noisy V8 process-level estimate, not the exact retained size of a client entry. This run did not force garbage collection.
- Excess over limit is reported only when the complete dataset spans less than one configured window; it is not a meaningful single-window metric for the sustained workload.
`;

  const mdPath = path.join(resultsDir, 'benchmark-summary.md');
  fs.writeFileSync(mdPath, md, 'utf8');
  return { jsonPath, mdPath };
}

if (require.main === module) {
  const summary = runAllBenchmarks();
  const { jsonPath, mdPath } = writeOutputs(summary);
  console.log('FlashShield Benchmark Complete');
  console.log(summary.headlineFinding.description);
  console.log(`JSON written to: ${jsonPath}`);
  console.log(`Markdown written to: ${mdPath}`);
}

module.exports = {
  benchmarkDataset,
  generateBoundaryClusterDataset,
  generateSustainedDataset,
  runAllBenchmarks,
  writeOutputs,
};
