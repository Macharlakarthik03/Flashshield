# FlashShield Benchmark Results

- **Generated At:** 2026-12-10T18:13:42.858Z
- **Runtime:** Node.js v24.18.0 (win32-x64)
- **Configuration:** Limit = 10 requests / 10000ms (Token Bucket capacity = 10, refill = 1 tokens/sec)

## Headline Result (Boundary Burst)

> Within a 990ms boundary cluster (limit=10 per 10s), Fixed Window Counter admitted 20 requests (10 excess, 2x limit), whereas Sliding Window Counter admitted 10 (0 excess) and Token Bucket admitted 10 (0 excess).

## Workload 1: Boundary Burst Cluster (100 requests in 990ms across 10s window boundary)

| Algorithm | Total Requests | Allowed | Blocked | Excess Over Limit | Avg Time / Req | Throughput |
|---|---:|---:|---:|---:|---:|---:|
| fixed-window | 100 | 20 | 80 | 10 | 0.241 us | 4,148,534 req/s |
| sliding-window | 100 | 10 | 90 | 0 | 1.1909 us | 839,736 req/s |
| token-bucket | 100 | 10 | 90 | 0 | 0.91 us | 1,098,949 req/s |

## Workload 2: Sustained Traffic (200 requests across 40s / 4 windows)

| Algorithm | Total Requests | Allowed | Blocked | Avg Time / Req | Throughput |
|---|---:|---:|---:|---:|---:|
| fixed-window | 200 | 40 | 160 | 0.0415 us | 24,080,719 req/s |
| sliding-window | 200 | 37 | 163 | 1.2943 us | 772,613 req/s |
| token-bucket | 200 | 49 | 151 | 0.8743 us | 1,143,743 req/s |

## Memory Footprint (10,000 Active Clients)

| Algorithm | Clients | Heap Delta | Est. Bytes / Client |
|---|---:|---:|---:|
| fixed-window | 10,000 | 2295.55 KB | ~235.1 B |
| sliding-window | 10,000 | 1535.4 KB | ~157.2 B |
| token-bucket | 10,000 | 1480.2 KB | ~151.6 B |
