# FlashShield — E-Commerce Flash Sale Protection System Using API Rate Limiting Algorithms

> **Academic Mapping:** SNIST Y24 Phase-2 Project — **ApiRateManager**  
> **Source Note:** Built strictly from the requirements provided in the FlashShield / `ApiRateManager` specification. No external SNIST PDF files were present in the workspace, and no team member names were supplied (credited as Member 1, Member 2, and Member 3).

---

## 1. Project Title

**FlashShield**: E-Commerce Flash Sale Protection System Using API Rate Limiting Algorithms

---

## 2. Problem Statement

During high-demand online flash sales, thousands of purchase requests arrive in a short time window from legitimate shoppers and automated scripts. Without API rate limiting:
- Checkout and order-processing endpoints get overwhelmed.
- Bots and aggressive clients monopolize limited flash-sale inventory.
- Naive rate limiting (Fixed Window Counter) suffers from a **2× boundary burst flaw**, admitting up to double the stated request limit across window edges.

FlashShield evaluates every incoming request and returns an explicit decision: **`ALLOW`** (`HTTP 200`) or **`BLOCK`** (`HTTP 429`).

---

## 3. Real-World Application

FlashShield simulates a focused flash-sale storefront where customers browse discounted products and click **Buy Now**:
1. The React UI sends a real HTTP `POST /api/purchase` request via Axios.
2. The Express backend invokes the active rate-limiting algorithm for that `clientId`.
3. **If `ALLOW` (`HTTP 200`):** Returns `"Your purchase request has been accepted for processing."` (Inventory checkout is deliberately decoupled from rate limiting so admitted requests represent queued processing rather than completed payment).
4. **If `BLOCK` (`HTTP 429`):** Returns `"Too many requests! Please try again later."` along with `Retry-After` guidance.

---

## 4. Chosen Algorithms & Why They Were Selected

| Algorithm | Role in FlashShield | Why Selected |
|---|---|---|
| **Fixed Window Counter** | Naive Baseline (Member 1) | Simplest per-window counter; demonstrates the boundary burst flaw clearly. |
| **Sliding Window Counter** | Improved Approach (Member 2) | Smooths boundary bursts with a weighted overlap formula in `O(1)` time and `O(1)` space. |
| **Token Bucket** | Comparative Improved Approach (Member 3) | Supports controlled burst capacity with smooth lazy token refill and zero background timers. |

---

## 5. Architecture

![FlashShield Architecture](docs/architecture.svg)

```text
FlashShield/
├── backend/
│   ├── src/
│   │   ├── algorithms/
│   │   │   ├── fixedWindow.js      # Member 1: Fixed Window Counter
│   │   │   ├── slidingWindow.js    # Member 2: Sliding Window Counter
│   │   │   ├── tokenBucket.js      # Member 3: Token Bucket (Lazy Refill)
│   │   │   ├── validation.js       # Shared input validation & per-client ClientMutex
│   │   │   └── index.js            # Unified algorithm factory
│   │   ├── data/products.json      # Flash-sale product catalog
│   │   ├── middleware/errorHandler.js
│   │   ├── routes/api.js           # Express REST routes
│   │   ├── services/rateLimitService.js
│   │   ├── app.js                  # Express app factory
│   │   └── server.js               # HTTP server entrypoint (port 5000)
│   └── tests/
│       ├── algorithms.test.js      # 12 deterministic unit & concurrency tests
│       └── api.test.js             # 4 HTTP API integration tests
├── benchmarks/
│   ├── benchmark.js                # Member 3: Boundary burst + sustained + memory benchmark
│   └── results/
│       ├── benchmark-results.json  # Machine-readable measured outputs
│       └── benchmark-summary.md    # Human-readable benchmark report
├── frontend/
│   ├── public/products/*.svg       # Local product illustrations
│   └── src/
│       ├── components/             # Navbar, ProductCard
│       ├── pages/                  # All 7 required pages
│       ├── services/api.js         # Axios API client
│       └── styles/app.css
├── docs/
│   ├── architecture.svg            # System architecture diagram
│   └── EXPO_PRESENTATION_AND_VIVA.md
└── screenshots/
    └── README.md                   # Capture checklist (see Limitations)
```

---

## 6. Technology Stack

- **Frontend:** React 18, Vite 6, JavaScript (ES modules), CSS, Axios
- **Backend:** Node.js (`v24.18.0`), Express.js, `cors`
- **Data Storage:** In-memory `Map` structures for O(1) rate-limit state + local `products.json` + JSON benchmark artifacts (no unnecessary database or auth infrastructure)
- **Testing:** Built-in Node.js test runner (`node --test`)

---

## 7. Algorithm Explanations & Supplied Examples

### Algorithm 1 — Fixed Window Counter (`backend/src/algorithms/fixedWindow.js`)
- Maps any timestamp `ts` to `windowId = Math.floor(ts / windowMs)`.
- Resets `count = 0` when `windowId` advances.
- Admits request if `count < limit`, then increments `count`.

**SNIST Example 1 (`limit = 3`, `window = 5s`, timestamps `[0, 1, 2, 3, 6, 7]`):**
- `t=0,1,2` (Window 0): counts `1, 2, 3` → `ALLOW, ALLOW, ALLOW`
- `t=3` (Window 0): count already `3` → `BLOCK`
- `t=6,7` (Window 1): counter reset → `ALLOW, ALLOW`
- Output: `[ALLOW, ALLOW, ALLOW, BLOCK, ALLOW, ALLOW]`

**SNIST Example 2 — Boundary Flaw (`limit = 3`, `window = 5s`, timestamps `[3, 4, 5, 6]`):**
- `t=3,4` (Window 0): `ALLOW, ALLOW` (2 requests in `[0,5)`)
- `t=5,6` (Window 1): counter resets at `t=5` → `ALLOW, ALLOW` (2 requests in `[5,10)`)
- Output: `[ALLOW, ALLOW, ALLOW, ALLOW]` — **4 requests admitted within a 3-second span `[3,6]`** even though the limit is 3 per 5 seconds.

### Algorithm 2 — Sliding Window Counter (`backend/src/algorithms/slidingWindow.js`)
Uses the exact weighted-count formula:
$$\text{Estimated Count} = \text{Previous Count} \times \left(1 - \frac{\text{Elapsed Time}}{\text{Window Duration}}\right) + \text{Current Count}$$
A request is admitted only if `Estimated Count + 1 <= Limit`.

**SNIST Example 2 under Sliding Window (`[3, 4, 5, 6]`):**
- `t=3,4` (Window 0): `ALLOW, ALLOW` (`curr = 2`)
- `t=5` (Window 1, `prev=2, elapsed=0`): `2 * (1 - 0/5) + 0 = 2.0`, `2.0 + 1 <= 3` → `ALLOW` (`curr = 1`)
- `t=6` (Window 1, `prev=2, elapsed=1`): `2 * (1 - 1/5) + 1 = 2.6`, `2.6 + 1 = 3.6 > 3` → **`BLOCK`**

**SNIST Exercise (`limit = 4`, `window = 10s`, timestamps `[8, 9, 10, 11, 18, 19]`):**
- **Fixed Window Counter:** `[ALLOW, ALLOW, ALLOW, ALLOW, ALLOW, ALLOW]` (`t=8,9` in Window 0; `t=10,11,18,19` in Window 1).
- **Sliding Window Counter:** `[ALLOW, ALLOW, ALLOW, ALLOW, ALLOW, BLOCK]`:
  - `t=8,9` (Win 0): `ALLOW, ALLOW` (`prev` becomes `2` at Win 1)
  - `t=10` (`elapsed=0`): `2*(1-0)+0 = 2.0` (`+1 = 3.0 <= 4`) → `ALLOW` (`curr=1`)
  - `t=11` (`elapsed=1`): `2*(0.9)+1 = 2.8` (`+1 = 3.8 <= 4`) → `ALLOW` (`curr=2`)
  - `t=18` (`elapsed=8`): `2*(0.2)+2 = 2.4` (`+1 = 3.4 <= 4`) → `ALLOW` (`curr=3`)
  - `t=19` (`elapsed=9`): `2*(0.1)+3 = 3.2` (`+1 = 4.2 > 4`) → **`BLOCK`** (differs from Fixed Window at `t=19`).

### Algorithm 3 — Token Bucket (`backend/src/algorithms/tokenBucket.js`)
- Each client starts with `capacity` tokens and `lastRefillMs`.
- On arrival (lazy refill, no background timer):
  `refilled = (elapsedMs / 1000) * refillRatePerSec`
  `tokens = min(capacity, tokens + refilled)`
- Consumes 1 token (`ALLOW`) if `tokens >= 1`, otherwise `BLOCK`.

---

## 8. Time and Space Complexity

| Algorithm | Time Complexity | Space Complexity | Assumptions |
|---|---|---|---|
| **Fixed Window Counter** | `O(1)` per request | `O(1)` per active client | Amortized `O(1)` JS `Map` lookup; stores 2 integers (`windowId`, `count`) per client. |
| **Sliding Window Counter** | `O(1)` per request | `O(1)` per active client | Amortized `O(1)` JS `Map` lookup; stores 3 integers (`windowId`, `previousCount`, `currentCount`) per client rather than timestamp logs. |
| **Token Bucket** | `O(1)` per request | `O(1)` per active client | Amortized `O(1)` JS `Map` lookup; stores 2 numbers (`tokens`, `lastRefillMs`) per client with lazy refill. |

Total server memory across `C` distinct clients is `O(C)`.

---

## 9. Trade-Offs

- **Fixed Window Counter** is fastest in raw arithmetic (`~0.24 us/req`) and simplest to debug, but fails fairness under boundary bursts (admitting 2× limit).
- **Sliding Window Counter** eliminates the boundary burst in `~1.19 us/req`, at the cost of slight strictness on sustained steady traffic (`37` vs `40` allowed in Workload 2) due to weighted previous-window carry-over.
- **Token Bucket** handles both boundary control (`0` excess) and configurable burst absorption (`~0.91 us/req`), admitting initial full capacity plus steady refill (`49` allowed across 40s in Workload 2), but requires tuning `capacity` and `refillRatePerSec`.

---

## 10. API Documentation

Base URL (local): `http://localhost:5000/api`

| Method | Endpoint | Purpose | Status Codes |
|---|---|---|---|
| `GET` | `/api/health` | Health check and active algorithm | `200` |
| `GET` | `/api/products` | List flash-sale products and accepted queue counts | `200` |
| `GET` | `/api/config` | Read active `{ algorithm, limit, windowMs, refillRatePerSec }` | `200` |
| `PUT` | `/api/config` | Update rate-limit policy | `200`, `400` |
| `POST` | `/api/purchase` | Evaluate `{ clientId, productId, algorithm? }` | `200`, `429`, `400` |
| `POST` | `/api/simulate` | Execute real request burst & return per-request breakdown | `200`, `400` |
| `GET` | `/api/dashboard` | Aggregated totals, success rate, per-client & per-algo stats | `200` |
| `GET` | `/api/sliding-window-state` | Live `previousCount`, `currentCount`, `elapsedMs`, `weightedCount` | `200`, `400` |
| `GET` | `/api/logs` | Search/filter/sort recorded request logs | `200` |
| `GET` | `/api/benchmarks` | Serve measured results from `benchmark-results.json` | `200` |
| `POST` | `/api/reset` | Clear counters, logs, and queue counts | `200` |

---

## 11. Setup Instructions (Windows PowerShell)

Prerequisites: **Node.js 20+** (verified on `v24.18.0`) and **npm**.

```powershell
# 1. Install backend dependencies
cd FlashShield\backend
npm install

# 2. Install frontend dependencies
cd ..\frontend
npm install
```

Optional environment files are provided at `backend/.env.example` and `frontend/.env.example`.

---

## 12. Execution Commands (Windows PowerShell)

Run Backend and Frontend in two separate terminals:

```powershell
# Terminal 1 — Start Express Backend (http://localhost:5000)
cd FlashShield\backend
npm start

# Terminal 2 — Start Vite React Frontend (http://localhost:5173)
cd FlashShield\frontend
npm run dev
```

Other commands from `FlashShield/`:
- **Run all tests:** `cd backend; npm test`
- **Run benchmarks:** `node benchmarks/benchmark.js`
- **Build production frontend:** `cd frontend; npm run build`

---

## 13. Test Cases

Verified via `node --test tests/*.test.js` (`16/16` passing):
- **Algorithm unit tests (`backend/tests/algorithms.test.js`, 12 tests):**
  - SNIST Example 1 (`[0, 1, 2, 3, 6, 7]`)
  - SNIST Example 2 boundary flaw (`[3, 4, 5, 6]`)
  - SNIST Exercise (`[8, 9, 10, 11, 18, 19]`)
  - First request, below/at/above limit, window reset, multi-window idle gap
  - 2× Fixed Window boundary burst
  - Token Bucket lazy refill, fractional refill, capacity cap
  - Multi-client isolation, virtual clock injection, concurrent same-millisecond race safety (`Promise.all`), invalid configuration rejection
- **API integration tests (`backend/tests/api.test.js`, 4 tests):**
  - Health, products, and config validation (`200`/`400`)
  - `POST /api/purchase` across all 3 algorithms (`200`/`429`/`400`)
  - Concurrent HTTP purchase burst enforcement
  - `POST /api/simulate`, `GET /api/dashboard`, `GET /api/sliding-window-state`, `GET /api/logs`, and `GET /api/benchmarks` consistency

---

## 14. Benchmark Methodology

Script: [`benchmarks/benchmark.js`](benchmarks/benchmark.js)
- **Workload 1 (Boundary Burst Cluster):** 100 requests for a single client clustered in `990ms` across a `10,000ms` boundary (`50` at `9500..9990ms`, `50` at `10000..10490ms`) with `limit = 10`, `windowMs = 10000ms` (Token Bucket `capacity = 10`, `refillRatePerSec = 1`). Timed over `1,000` repetitions (`100,000` operations/algorithm) using `process.hrtime.bigint()`.
- **Workload 2 (Sustained Traffic):** 200 requests spaced every `200ms` over `40s` (4 windows), timed over `500` repetitions (`100,000` operations/algorithm).
- **Memory Footprint:** Heap delta across `10,000` distinct client IDs.

---

## 15. Actual Benchmark Results

Measured on **Node.js `v24.18.0` (`win32-x64`)** (full data in [`benchmarks/results/benchmark-summary.md`](benchmarks/results/benchmark-summary.md)):

### Headline Finding
> Within a `990ms` boundary cluster (`limit = 10` per `10s`), **Fixed Window Counter admitted `20` requests (`10` excess, 2× limit)**, whereas **Sliding Window Counter admitted `10` (`0` excess)** and **Token Bucket admitted `10` (`0` excess)**.

### Workload 1 — Boundary Burst Cluster (100 requests)

| Algorithm | Allowed | Blocked | Excess Over Limit | Avg Time / Req | Throughput |
|---|---:|---:|---:|---:|---:|
| `fixed-window` | 20 | 80 | **10** | 0.241 us | 4,148,534 req/s |
| `sliding-window` | 10 | 90 | **0** | 1.1909 us | 839,736 req/s |
| `token-bucket` | 10 | 90 | **0** | 0.91 us | 1,098,949 req/s |

### Workload 2 — Sustained Traffic (200 requests over 40s)

| Algorithm | Allowed | Blocked | Avg Time / Req | Throughput |
|---|---:|---:|---:|---:|
| `fixed-window` | 40 | 160 | 0.0415 us | 24,080,719 req/s |
| `sliding-window` | 37 | 163 | 1.2943 us | 772,613 req/s |
| `token-bucket` | 49 | 151 | 0.8743 us | 1,143,743 req/s |

### Memory Footprint (10,000 Active Clients)

| Algorithm | Heap Delta | Est. Bytes / Client |
|---|---:|---:|
| `fixed-window` | 2295.55 KB | ~235.1 B |
| `sliding-window` | 1535.4 KB | ~157.2 B |
| `token-bucket` | 1480.2 KB | ~151.6 B |

---

## 16. Project Visual & Screenshot Status

- System architecture diagram included above: [`docs/architecture.svg`](docs/architecture.svg).
- See [`screenshots/README.md`](screenshots/README.md) for the local UI screenshot & demo video backup instructions (automated browser screenshots could not be captured because Chrome remote debugging was unavailable in this session).

---

## 17. Team Member Contributions

- **Member 1:** Fixed Window Counter (`backend/src/algorithms/fixedWindow.js`), Node.js + Express backend (`app.js`, `server.js`, `routes/api.js`, `services/rateLimitService.js`), API integration tests.
- **Member 2:** Sliding Window Counter (`backend/src/algorithms/slidingWindow.js`), React + Vite frontend (`App.jsx`, `Navbar.jsx`, `ProductCard.jsx`, `api.js`), all 7 frontend pages including Buy Now, Simulator, Dashboards, and Logs.
- **Member 3:** Token Bucket (`backend/src/algorithms/tokenBucket.js`), benchmark harness (`benchmarks/benchmark.js`), performance & memory analysis, algorithm unit tests, and Algorithm Comparison metrics.

---

## 18. Limitations

1. Rate-limit state and request logs are stored in process memory (`Map` / array) for simplicity; restarting the Express server resets live counters and logs, and multi-instance horizontal scaling would require a shared store such as Redis.
2. Live public cloud deployment and interactive Chrome browser screenshots/screen recording were not executed inside this offline/sandboxed session; local execution and production build (`vite build`) were verified, and deployment instructions are provided in [`docs/EXPO_PRESENTATION_AND_VIVA.md`](docs/EXPO_PRESENTATION_AND_VIVA.md).
3. No authentication, login, or payment gateway is included by design per SNIST Phase-2 project scope.
