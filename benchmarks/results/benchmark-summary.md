# FlashShield Benchmark Results

- **Generated At:** 2026-12-11T05:36:46.383Z
- **Runtime:** Node.js v24.18.0 (win32-x64)
- **Configuration:** Limit = 10 requests / 10000ms (Token Bucket capacity = 10, refill = 1 tokens/sec)

## Headline Result (Boundary Burst)

> Within a 990ms boundary cluster (limit=10 per 10s), Fixed Window Counter admitted 20 requests (10 excess, 2x limit), whereas Sliding Window Counter admitted 10 (0 excess) and Token Bucket admitted 10 (0 excess).

## Workload 1: Boundary Burst Cluster (100 requests in 990ms across 10s window boundary)

| Algorithm | Total Requests | Allowed | Blocked | Excess Over Limit | Avg Time / Req | Throughput |
|---|---:|---:|---:|---:|---:|---:|
| fixed-window | 100 | 20 | 80 | 10 | 0.0586 us | 17,054,660 req/s |
| sliding-window | 100 | 10 | 90 | 0 | 0.6513 us | 1,535,374 req/s |
| token-bucket | 100 | 10 | 90 | 0 | 0.4689 us | 2,132,824 req/s |

## Workload 2: Sustained Traffic (200 requests across 40s / 4 windows)

| Algorithm | Total Requests | Allowed | Blocked | Avg Time / Req | Throughput |
|---|---:|---:|---:|---:|---:|
| fixed-window | 200 | 40 | 160 | 0.0147 us | 67,815,001 req/s |
| sliding-window | 200 | 37 | 163 | 0.603 us | 1,658,248 req/s |
| token-bucket | 200 | 49 | 151 | 0.4547 us | 2,199,112 req/s |

## Memory Footprint (10,000 Active Clients)

| Algorithm | Clients | Heap Delta | Est. Bytes / Client |
|---|---:|---:|---:|
| fixed-window | 10,000 | 1349.09 KB | ~138.1 B |
| sliding-window | 10,000 | 1513.95 KB | ~155 B |
| token-bucket | 10,000 | 1469.02 KB | ~150.4 B |

## Measurement Notes

- Timestamps above are simulated inputs. Execution time is measured separately with `process.hrtime.bigint()` over repeated in-process algorithm calls; limiter construction is excluded and client state is reset between passes.
- Throughput excludes HTTP, MySQL, and frontend overhead, so it is not an end-to-end server capacity measurement.
- Heap delta is a noisy V8 process-level estimate, not the exact retained size of a client entry. This run did not force garbage collection.
- Excess over limit is reported only when the complete dataset spans less than one configured window; it is not a meaningful single-window metric for the sustained workload.
