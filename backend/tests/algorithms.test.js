const test = require('node:test');
const assert = require('node:assert/strict');
const {
  ALGORITHMS,
  FixedWindowCounter,
  SlidingWindowCounter,
  TokenBucket,
  createRateLimiter,
} = require('../src/algorithms');

function createVirtualClock(initialMs = 0) {
  let timestampMs = initialMs;
  return {
    now: () => timestampMs,
    setSeconds: (seconds) => {
      timestampMs = seconds * 1000;
    },
    setMilliseconds: (milliseconds) => {
      timestampMs = milliseconds;
    },
  };
}

function runSequenceWithVirtualClock(limiter, timestampsSec, clock, clientId = 'client-1') {
  return timestampsSec.map((sec) => {
    clock.setSeconds(sec);
    return limiter.allowRequest(clientId);
  });
}

test('SNIST Example 1: Fixed Window Counter [0, 1, 2, 3, 6, 7] with limit=3, window=5s', () => {
  const clock = createVirtualClock();
  const fw = new FixedWindowCounter({ limit: 3, windowMs: 5000, now: clock.now });
  const decisions = runSequenceWithVirtualClock(fw, [0, 1, 2, 3, 6, 7], clock)
    .map((result) => result.decision);
  assert.deepEqual(decisions, ['ALLOW', 'ALLOW', 'ALLOW', 'BLOCK', 'ALLOW', 'ALLOW']);
});

test('SNIST Example 2 (Boundary Flaw): Fixed Window allows 4 vs Sliding Window blocks at t=6', () => {
  const fixedClock = createVirtualClock();
  const slidingClock = createVirtualClock();
  const fw = new FixedWindowCounter({ limit: 3, windowMs: 5000, now: fixedClock.now });
  const sw = new SlidingWindowCounter({ limit: 3, windowMs: 5000, now: slidingClock.now });

  const fwDecisions = runSequenceWithVirtualClock(fw, [3, 4, 5, 6], fixedClock)
    .map((result) => result.decision);
  assert.deepEqual(fwDecisions, ['ALLOW', 'ALLOW', 'ALLOW', 'ALLOW']);

  const swResults = runSequenceWithVirtualClock(sw, [3, 4, 5, 6], slidingClock);
  const swDecisions = swResults.map((r) => r.decision);
  assert.deepEqual(swDecisions, ['ALLOW', 'ALLOW', 'ALLOW', 'BLOCK']);
  // Verify exact weighted calculation at t=6s: prev=2, elapsed=1s, window=5s -> 2*(1-1/5)+1 = 2.6
  assert.equal(swResults[3].details.previousCount, 2);
  assert.equal(swResults[3].details.currentCount, 1);
  assert.equal(swResults[3].details.weightedCountBefore, 2.6);
});

test('SNIST Exercise: Limit 4 per 10s on [8, 9, 10, 11, 18, 19] Fixed vs Sliding Window', () => {
  const fixedClock = createVirtualClock();
  const slidingClock = createVirtualClock();
  const fw = new FixedWindowCounter({ limit: 4, windowMs: 10000, now: fixedClock.now });
  const sw = new SlidingWindowCounter({ limit: 4, windowMs: 10000, now: slidingClock.now });

  const timestamps = [8, 9, 10, 11, 18, 19];
  const fwDecisions = runSequenceWithVirtualClock(fw, timestamps, fixedClock)
    .map((result) => result.decision);
  const swResults = runSequenceWithVirtualClock(sw, timestamps, slidingClock);
  const swDecisions = swResults.map((r) => r.decision);

  assert.deepEqual(fwDecisions, ['ALLOW', 'ALLOW', 'ALLOW', 'ALLOW', 'ALLOW', 'ALLOW']);
  assert.deepEqual(swDecisions, ['ALLOW', 'ALLOW', 'ALLOW', 'ALLOW', 'ALLOW', 'BLOCK']);
  // At t=19s: prev=2 (from 8,9), elapsed=9s -> weight=0.1, currentCount=3 (10,11,18) -> 2*0.1+3 = 3.2; 3.2+1 = 4.2 > 4
  assert.equal(swResults[5].details.weightedCountBefore, 3.2);
});

test('Fixed Window Counter: first request, below/at/above limit, reset on new window', () => {
  const fw = new FixedWindowCounter({ limit: 5, windowMs: 10000 });

  // First 5 requests in [0..9999]
  for (let i = 0; i < 5; i += 1) {
    const res = fw.allowRequest('user-a', i * 100);
    assert.equal(res.allowed, true);
    assert.equal(res.remaining, 4 - i);
  }

  // 6th request exceeds limit
  const blocked = fw.allowRequest('user-a', 5000);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.decision, 'BLOCK');
  assert.equal(blocked.remaining, 0);
  assert.equal(blocked.retryAfterMs, 5000);

  // New window resets counter
  const nextWin = fw.allowRequest('user-a', 10000);
  assert.equal(nextWin.allowed, true);
  assert.equal(nextWin.remaining, 4);
  assert.equal(nextWin.details.currentCount, 1);
});

test('Fixed Window Counter: boundary burst admits 2x limit within 1 window span', () => {
  const fw = new FixedWindowCounter({ limit: 5, windowMs: 10000 });
  const results = [];
  for (let i = 0; i < 5; i += 1) {
    results.push(fw.allowRequest('burst-user', 9900 + i));
  }
  for (let i = 0; i < 5; i += 1) {
    results.push(fw.allowRequest('burst-user', 10000 + i));
  }
  const allowedCount = results.filter((r) => r.allowed).length;
  assert.equal(allowedCount, 10);
});

test('Sliding Window Counter: multi-window idle gap clears previousCount', () => {
  const sw = new SlidingWindowCounter({ limit: 3, windowMs: 5000 });
  assert.equal(sw.allowRequest('c1', 1000).allowed, true);
  assert.equal(sw.allowRequest('c1', 1500).allowed, true);
  assert.equal(sw.allowRequest('c1', 2000).allowed, true);

  // Jump 3 windows ahead (t=16000ms -> window 3, skipping windows 1 and 2)
  const afterGap = sw.allowRequest('c1', 16000);
  assert.equal(afterGap.allowed, true);
  assert.equal(afterGap.details.previousCount, 0);
  assert.equal(afterGap.details.currentCount, 1);
});

test('Sliding Window Counter: different window durations and same-timestamp requests', () => {
  const sw = new SlidingWindowCounter({ limit: 2, windowMs: 2000 });
  assert.equal(sw.allowRequest('c1', 500).allowed, true);
  assert.equal(sw.allowRequest('c1', 500).allowed, true);
  assert.equal(sw.allowRequest('c1', 500).allowed, false);

  // Halfway through next window (t=3000ms -> elapsed=1000ms, weight=0.5, prev=2 -> est=1.0)
  const r4 = sw.allowRequest('c1', 3000);
  assert.equal(r4.allowed, true);
  assert.equal(r4.details.weightedCountBefore, 1);
  // Next request at same t=3000ms -> est = 1 + 1 = 2; 2 + 1 = 3 > 2 -> BLOCK
  const r5 = sw.allowRequest('c1', 3000);
  assert.equal(r5.allowed, false);
});

test('Token Bucket: lazy refill, capacity cap, consumption, and blocking', () => {
  const clock = createVirtualClock();
  const tb = new TokenBucket({ capacity: 4, refillRatePerSec: 2, now: clock.now });

  // Starts full at capacity=4; 4 rapid requests at t=0 consume all 4 tokens
  for (let i = 0; i < 4; i += 1) {
    clock.setMilliseconds(0);
    const r = tb.allowRequest('c1');
    assert.equal(r.allowed, true);
    assert.equal(r.details.tokensAvailable, 3 - i);
  }

  // 5th request at t=0 is blocked
  clock.setMilliseconds(0);
  const blocked = tb.allowRequest('c1');
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterMs, 500);

  // After 250ms -> 0.5 tokens refilled (still < 1 -> BLOCK)
  clock.setMilliseconds(250);
  const partial = tb.allowRequest('c1');
  assert.equal(partial.allowed, false);
  assert.equal(partial.details.tokensAvailable, 0.5);

  // After another 250ms (t=500ms) -> 1.0 token available -> ALLOW
  clock.setMilliseconds(500);
  const refilled = tb.allowRequest('c1');
  assert.equal(refilled.allowed, true);
  assert.equal(refilled.details.tokensAvailable, 0);

  // Long idle (t=60000ms) must cap at capacity=4, never exceed
  clock.setMilliseconds(60000);
  const capped = tb.allowRequest('c1');
  assert.equal(capped.allowed, true);
  assert.equal(capped.details.tokensAvailable, 3);
});

test('Multiple clients remain completely isolated across all three algorithms', () => {
  for (const algo of Object.values(ALGORITHMS)) {
    const limiter = createRateLimiter(algo, { limit: 2, windowMs: 10000 });
    assert.equal(limiter.allowRequest('alice', 1000).allowed, true);
    assert.equal(limiter.allowRequest('alice', 1000).allowed, true);
    assert.equal(limiter.allowRequest('alice', 1000).allowed, false);

    // Bob must still have full capacity
    assert.equal(limiter.allowRequest('bob', 1000).allowed, true);
    assert.equal(limiter.allowRequest('bob', 1000).allowed, true);
    assert.equal(limiter.allowRequest('bob', 1000).allowed, false);
  }
});

test('Virtual clock injection works deterministically without explicit timestamps', () => {
  let fakeTime = 1000;
  const sw = new SlidingWindowCounter({ limit: 2, windowMs: 5000, now: () => fakeTime });

  assert.equal(sw.allowRequest('vc-client').allowed, true);
  fakeTime = 2000;
  assert.equal(sw.allowRequest('vc-client').allowed, true);
  fakeTime = 2500;
  assert.equal(sw.allowRequest('vc-client').allowed, false);

  fakeTime = 12500; // 2 windows later
  assert.equal(sw.allowRequest('vc-client').allowed, true);
});

test('all limiter state snapshots restore equivalent decisions', () => {
  const cases = [
    {
      limiter: new FixedWindowCounter({ limit: 2, windowMs: 1000 }),
      restored: () => new FixedWindowCounter({ limit: 2, windowMs: 1000 }),
      times: [500, 600],
    },
    {
      limiter: new SlidingWindowCounter({ limit: 2, windowMs: 2000 }),
      restored: () => new SlidingWindowCounter({ limit: 2, windowMs: 2000 }),
      times: [500, 500, 2000],
    },
    {
      limiter: new TokenBucket({ capacity: 2, refillRatePerSec: 1 }),
      restored: () => new TokenBucket({ capacity: 2, refillRatePerSec: 1 }),
      times: [0, 1000],
    },
  ];

  for (const { limiter, restored: createRestored, times } of cases) {
    for (const timestampMs of times.slice(0, -1)) {
      limiter.allowRequest('restore-client', timestampMs);
    }
    const snapshot = limiter.serializeClientState('restore-client');
    const restored = createRestored();
    restored.restoreClientState('restore-client', snapshot);
    assert.deepEqual(
      restored.allowRequest('restore-client', times[times.length - 1]),
      limiter.allowRequest('restore-client', times[times.length - 1])
    );
  }

  const fixedWindow = new FixedWindowCounter({ limit: 2, windowMs: 1000 });
  assert.throws(
    () => fixedWindow.restoreClientState('restore-client', { windowId: 0, count: 3 }),
    RangeError
  );
});

test('Concurrent requests at same millisecond never exceed configured limit', async () => {
  for (const algo of Object.values(ALGORITHMS)) {
    const limiter = createRateLimiter(algo, { limit: 5, windowMs: 10000 });
    const burst = Array.from({ length: 20 }, () => limiter.allowRequestAsync('race-client', 5000));
    const results = await Promise.all(burst);

    const allowed = results.filter((r) => r.allowed).length;
    const blocked = results.filter((r) => !r.allowed).length;
    assert.equal(allowed, 5, `${algo} allowed ${allowed} instead of 5`);
    assert.equal(blocked, 15, `${algo} blocked ${blocked} instead of 15`);
  }
});

test('Invalid configurations and inputs throw descriptive errors', () => {
  assert.throws(() => new FixedWindowCounter({ limit: 0, windowMs: 1000 }), RangeError);
  assert.throws(() => new FixedWindowCounter({ limit: 2.5, windowMs: 1000 }), RangeError);
  assert.throws(() => new SlidingWindowCounter({ limit: 3, windowMs: -500 }), RangeError);
  assert.throws(() => new TokenBucket({ capacity: 3, refillRatePerSec: 0 }), RangeError);
  assert.throws(() => createRateLimiter('unknown-algo', { limit: 3, windowMs: 1000 }), Error);

  const fw = new FixedWindowCounter({ limit: 2, windowMs: 1000 });
  assert.throws(() => fw.allowRequest('', 100), TypeError);
  assert.throws(() => fw.allowRequest('valid', -10), RangeError);
  assert.throws(() => fw.allowRequest('valid', Number.NaN), RangeError);
});
