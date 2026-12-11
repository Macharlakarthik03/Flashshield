<<<<<<< HEAD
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
│   │   ├── database/
│   │   │   └── mysqlDatabase.js    # MySQL pool, schema, and persistence
│   │   ├── middleware/errorHandler.js
│   │   ├── routes/api.js           # Express REST routes
│   │   ├── services/rateLimitService.js
│   │   ├── app.js                  # Express app factory
│   │   └── server.js               # HTTP server entrypoint (port 5000)
│   └── tests/
│       ├── algorithms.test.js      # Deterministic unit & concurrency tests
│       ├── api.test.js             # API, pagination, and test-adapter checks
│       └── mysql.integration.test.js # Disposable-MySQL persistence and concurrency checks
├── benchmarks/
│   ├── benchmark.js                # Member 3: Boundary burst + sustained + memory benchmark
│   └── results/
│       ├── benchmark-results.json  # Machine-readable measured outputs
│       └── benchmark-summary.md    # Human-readable benchmark report
├── frontend/
│   ├── public/products/*.svg       # Local product illustrations
│   └── src/
│       ├── components/             # Navbar, ProductCard
│       ├── pages/                  # Nine customer, simulator, algorithm, and reporting pages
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
- **Backend:** Node.js (`v24.18.0`), Express.js, `cors`, `mysql2`
- **Data Storage:** MySQL persists products, accepted purchase requests, request logs, active policy, per-client limiter state, and each state's safe expiry time. Limiter state changes and request records are committed in one transaction; row locks coordinate multiple backend instances. `products.json` only seeds missing catalog rows.
- **Testing:** Built-in Node.js test runner (`node --test`)
- **Frontend pages:** Home / Shopping, Products, Request Simulator, Admin Dashboard, Fixed Window, Sliding Window, Token Bucket, Request Logs, and Algorithm Comparison.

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

- **Fixed Window Counter** has the least per-request bookkeeping, but can admit twice the configured limit in a short boundary-spanning burst.
- **Sliding Window Counter** carries a weighted portion of the previous window and blocks the demonstrated burst; it can be stricter than a fixed-window quota during transitions.
- **Token Bucket** allows a configured initial burst and replenishes gradually; capacity and refill rate determine the balance between burst tolerance and sustained throughput.
- Microbenchmark timings are local algorithm-only measurements, not production/API capacity guarantees. See the latest generated report for actual values and its caveats.

---

## 10. API Documentation

Base URL (local): `http://localhost:5000/api`

| Method | Endpoint | Purpose | Status Codes |
|---|---|---|---|
| `GET` | `/api/health` | Health check and active algorithm | `200`, `503` |
| `GET` | `/api/health/database` | Verify MySQL connectivity | `200`, `503` |
| `GET` | `/api/products` | List flash-sale products and accepted queue counts | `200` |
| `POST` | `/api/products` | Validate and add a product to MySQL | `201`, `400`, `409`, `503` |
| `GET` | `/api/config` | Read active `{ algorithm, limit, windowMs, refillRatePerSec }` | `200` |
| `PUT` | `/api/config` | Update rate-limit policy | `200`, `400` |
| `POST` | `/api/purchase` | Evaluate `{ clientId, productId, algorithm? }`; accepts `Idempotency-Key` header | `200`, `429`, `400`, `409`, `503` |
| `POST` | `/api/simulate` | Execute real request burst & return per-request breakdown | `200`, `400` |
| `GET` | `/api/dashboard` | Aggregated totals, success rate, per-client & per-algo stats | `200` |
| `GET` | `/api/sliding-window-state` | Live `previousCount`, `currentCount`, `elapsedMs`, `weightedCount` | `200`, `400` |
| `GET` | `/api/logs` | Search/filter/sort recorded request logs | `200` |
| `GET` | `/api/benchmarks` | Serve measured results from `benchmark-results.json` | `200` |
| `POST` | `/api/reset` | Clear counters, logs, and queue counts | `200` |

Purchase requests from the storefront and algorithm dashboards send a unique `Idempotency-Key`. A retry with that key and the same request payload returns the originally committed response without advancing limiter state or adding another log/order. Reusing the key for a different payload returns `409 Conflict`. New user actions use new keys, so legitimate purchases by the same customer for the same product remain separate. MySQL enforces this with a unique nullable index on `request_logs.idempotency_key`; each accepted purchase is also uniquely tied to one request log by `purchase_requests.request_log_id`.

The Products catalog includes a validated add-product form backed by `POST /api/products`. Product IDs are primary keys; duplicate IDs return `409` rather than creating another row. Catalog and dashboard reads are served from MySQL, and the frontend refreshes catalog data after successful creation or purchase.

---

## 11. Setup Instructions (Windows PowerShell)

Prerequisites: **Node.js 20+**, **npm**, and a running **MySQL 8.0+** instance with the `flashshield_db` database available.

```powershell
# From the FlashShield project folder
if ((Get-Service MySQL80).Status -ne 'Running') {
  Start-Service MySQL80
}

# Only create backend\.env if it does not already exist. Never overwrite real credentials.
if (-not (Test-Path .\backend\.env)) {
  Copy-Item .\backend\.env.example .\backend\.env
}

# Install backend (includes mysql2 and dotenv) and frontend packages
npm --prefix backend install
npm --prefix frontend install
```

Set `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, and `DB_NAME=flashshield_db` in `backend\.env`. Use the credentials for your existing MySQL account; do not commit `.env`. The configured user needs permission to create and modify the project tables. If the database itself has not yet been created, create it once:

```sql
CREATE DATABASE IF NOT EXISTS flashshield_db
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
```

At startup Express creates `products`, `purchase_requests`, `request_logs`, `app_settings`, and `rate_limit_states`, and seeds missing catalog rows from `backend\src\data\products.json`. That JSON file is seed data only; the application does not fall back to JSON or in-memory persistence when MySQL is unavailable.

Limiter state expiry is calculated and stored with every transactional state update, then cleaned immediately at startup and every 60 seconds by a scheduled job. Fixed Window state expires after the end of its fixed window plus a 60-second safety grace; Sliding Window state expires after its two contributing windows plus the grace; Token Bucket state expires only after enough time to refill a full bucket plus the grace. Cleanup processes at most 500 rows per algorithm pass and uses `FOR UPDATE SKIP LOCKED`, so a request holding a state-row lock is not deleted or blocked by cleanup. Startup migrates older state tables and backfills their expiry timestamps. If MySQL is unavailable, the API returns HTTP `503`; it does not make unmetered purchase decisions. Later requests retry initialization when the server started in degraded mode.

---

## 12. Execution Commands (Windows PowerShell)

Run Backend and Frontend in two separate terminals:

```powershell
# Terminal 1 — Start Express Backend (http://localhost:5000)
npm --prefix backend start

# Terminal 2 — Start Vite React Frontend (http://localhost:5173)
npm --prefix frontend run dev
```

Verify API and database connectivity at `http://localhost:5000/api/health` and `http://localhost:5000/api/health/database`. Database-backed endpoints return HTTP 503 with a clear message if MySQL is unavailable.

Other commands from `FlashShield/`:
- **Run all tests:** `npm run test:backend`
- **Run isolated MySQL integration tests:** `npm run test:mysql`
- **Run benchmarks:** `node benchmarks/benchmark.js`
- **Build production frontend:** `npm run build:frontend`

The MySQL integration suite creates a uniquely named `flashshield_it_<pid>_<random>` database, verifies that its connection selects that database (not `DB_NAME`), and drops only that generated database during test cleanup. The MySQL test account needs permission to create and drop databases as well as create tables. Optional `MYSQL_TEST_HOST`, `MYSQL_TEST_PORT`, `MYSQL_TEST_USER`, and `MYSQL_TEST_PASSWORD` variables can provide a dedicated test account; otherwise the test uses connection credentials from `backend\.env`. Do not interrupt the test process if possible, so its cleanup hook can drop the temporary database.

---

## 13. Test Cases

Verified via the configured Node.js test runner:
- **Backend suite (`npm run test:backend`, 25 passed, 0 failed):**
  - **Algorithm unit tests (`backend/tests/algorithms.test.js`, 13 tests):**
  - SNIST Example 1 (`[0, 1, 2, 3, 6, 7]`)
  - SNIST Example 2 boundary flaw (`[3, 4, 5, 6]`)
  - SNIST Exercise (`[8, 9, 10, 11, 18, 19]`)
  - First request, below/at/above limit, window reset, multi-window idle gap
  - 2× Fixed Window boundary burst
  - Token Bucket lazy refill, fractional refill, capacity cap
  - Multi-client isolation, virtual clock injection, concurrent same-millisecond race safety (`Promise.all`), invalid configuration rejection
  - **API tests (`backend/tests/api.test.js`, 11 tests):**
  - Health, products, and config validation (`200`/`400`)
  - Purchase idempotency under simultaneous retries, payload-mismatch `409`, and multiple distinct purchases
  - Product creation appears in catalog reads; duplicate product IDs return `409`
  - `POST /api/purchase` across all 3 algorithms (`200`/`429`/`400`)
  - Unexpected persistence failure returns HTTP `500`; blocked responses include `Retry-After`
  - Concurrent HTTP purchase burst enforcement
  - `POST /api/simulate`, `GET /api/dashboard`, `GET /api/sliding-window-state`, `GET /api/logs`, and `GET /api/benchmarks` consistency
  - Persistence rehydration after service restart using the test database adapter, outage `503` behavior, and recovery
  - **Benchmark test (`backend/tests/benchmark.test.js`, 1 test):** checks the shared 100-request boundary workload and all three algorithms' measured decisions.
- **MySQL integration suite (`npm run test:mysql`, 11 passed, 0 failed):** uses a disposable database to exercise legacy-schema migration, restart recovery for all algorithms, cross-instance concurrency, concurrent idempotent retries and valid separate purchases, post-restart replay, product insert/read/duplicate handling, second-service visibility, pagination, expiry boundaries and locked-row safety, a real backend OS-process restart, scheduled cleanup, and HTTP `503` behavior during a MySQL outage. It never uses the configured development database.
- **Frontend production build:** `npm run build:frontend` completed successfully.

---

## 14. Benchmark Methodology

Script: [`benchmarks/benchmark.js`](benchmarks/benchmark.js)
- **Workload 1 (Boundary Burst Cluster):** 100 requests for a single client clustered in `990ms` across a `10,000ms` boundary (`50` at `9500..9990ms`, `50` at `10000..10490ms`) with `limit = 10`, `windowMs = 10000ms` (Token Bucket `capacity = 10`, `refillRatePerSec = 1`). Timed over `1,000` repetitions (`100,000` operations/algorithm) using `process.hrtime.bigint()`.
- **Workload 2 (Sustained Traffic):** 200 requests spaced every `200ms` over `40s` (4 windows), timed over `500` repetitions (`100,000` operations/algorithm).
- **Memory Footprint:** Approximate V8 heap delta across `10,000` distinct client IDs.
- Deterministic timestamps are simulated; execution time is measured separately. Timing excludes limiter construction but includes loop overhead and state reset between repetitions. It excludes HTTP, MySQL, and React overhead.
- Heap deltas vary with V8 garbage collection and are estimates, not exact retained bytes per client.
- “Excess over limit” means admissions beyond the configured 10 requests during the boundary dataset's sub-window (990ms) span. It is not reported for the 40-second workload.

---

## 15. Actual Benchmark Results

Measured on **Node.js `v24.18.0` (`win32-x64`)** (full data in [`benchmarks/results/benchmark-summary.md`](benchmarks/results/benchmark-summary.md)):

### Headline Finding
> Within a `990ms` boundary cluster (`limit = 10` per `10s`), **Fixed Window Counter admitted `20` requests (`10` excess, 2× limit)**, whereas **Sliding Window Counter admitted `10` (`0` excess)** and **Token Bucket admitted `10` (`0` excess)**.

### Workload 1 — Boundary Burst Cluster (100 requests)

| Algorithm | Allowed | Blocked | Excess Over Limit | Avg Time / Req | Throughput |
|---|---:|---:|---:|---:|---:|
| `fixed-window` | 20 | 80 | **10** | 0.0586 us | 17,054,660 req/s |
| `sliding-window` | 10 | 90 | **0** | 0.6513 us | 1,535,374 req/s |
| `token-bucket` | 10 | 90 | **0** | 0.4689 us | 2,132,824 req/s |

### Workload 2 — Sustained Traffic (200 requests over 40s)

| Algorithm | Allowed | Blocked | Avg Time / Req | Throughput |
|---|---:|---:|---:|---:|
| `fixed-window` | 40 | 160 | 0.0147 us | 67,815,001 req/s |
| `sliding-window` | 37 | 163 | 0.603 us | 1,658,248 req/s |
| `token-bucket` | 49 | 151 | 0.4547 us | 2,199,112 req/s |

### Memory Footprint (10,000 Active Clients)

| Algorithm | Heap Delta | Est. Bytes / Client |
|---|---:|---:|
| `fixed-window` | 1349.09 KB | ~138.1 B |
| `sliding-window` | 1513.95 KB | ~155 B |
| `token-bucket` | 1469.02 KB | ~150.4 B |

---

## 16. Project Visual & Screenshot Status

- System architecture diagram included above: [`docs/architecture.svg`](docs/architecture.svg).
- See [`screenshots/README.md`](screenshots/README.md) for local UI screenshot and demo video backup instructions.

---

## 17. Team Member Contributions

- **Member 1:** Fixed Window Counter (`backend/src/algorithms/fixedWindow.js`), Node.js + Express backend (`app.js`, `server.js`, `routes/api.js`, `services/rateLimitService.js`), API integration tests.
- **Member 2:** Sliding Window Counter (`backend/src/algorithms/slidingWindow.js`), React + Vite frontend (`App.jsx`, `Navbar.jsx`, `ProductCard.jsx`, `api.js`), all 9 frontend pages including Buy Now, Simulator, algorithm dashboards, and Logs.
- **Member 3:** Token Bucket (`backend/src/algorithms/tokenBucket.js`), benchmark harness (`benchmarks/benchmark.js`), performance & memory analysis, algorithm unit tests, and Algorithm Comparison metrics.

---

## 18. Interview Preparation

1. **Why can Fixed Window allow a 2× burst?** The counter resets at a hard boundary, so a client can use the full limit just before it and again just after it.
2. **How does Sliding Window reduce the burst?** It weights the previous window's count by the portion overlapping the current rolling window, then adds the current count before admitting another request.
3. **How does Token Bucket refill without a background timer?** It computes elapsed time at each request, adds `elapsed × refillRate`, caps at capacity, and stores the new refill time.
4. **What if two requests arrive in the same millisecond?** The synchronous state check/update has no `await` between reading and writing; async callers use a per-client mutex queue.
5. **How are race conditions prevented?** `allowRequestAsync` serializes calls for the same client in a single process. Multiple server processes would need shared atomic state, such as Redis scripts.
6. **What is the complexity?** Each algorithm uses amortized `O(1)` Map lookup/update and fixed-size state per client: `O(1)` time/request and `O(1)` space/client, assuming ordinary hash-map behavior.
7. **Why these three algorithms?** Fixed Window is a simple baseline that exposes the boundary flaw; Sliding Window smooths it; Token Bucket models controlled bursts and gradual refill.
8. **How was benchmarking done?** The same deterministic 100-request timestamp dataset spans a 10-second boundary in 990ms; decisions are counted once and execution time is measured over repeated passes separately.
9. **HTTP 200 vs HTTP 429?** `200` means the request was allowed for processing; `429` means it exceeded the active rate limit and includes retry guidance.
10. **How does the frontend communicate with the backend?** React pages call the shared Axios client; Vite proxies `/api` to Express on port 5000; Express invokes the limiter and persists request logs and accepted purchases through MySQL.

---

## 19. Requirement Audit Snapshot

| Requirement area | Status | Notes |
|---|---|---|
| Three algorithm implementations and supplied timestamp examples | Completed | Deterministic clock tests cover the faculty samples, weighted math, refill, client isolation, and concurrency. |
| 50+ boundary-clustered same-dataset benchmark | Completed | Actual 100-request run compares all algorithms; generated JSON and Markdown include counts and measured runtime. |
| React + Express + MySQL integration | Completed for the configured single instance | Live health endpoints confirmed MySQL; products, accepted purchases, config, and request logs are database-backed. |
| All nine frontend pages | Implemented | See the page list in the Technology Stack; production build is run separately from Node tests. |
| Multi-instance / restart-persistent rate-limit state | Implemented and integration-tested | MySQL stores each client's algorithm state and serializes concurrent updates with transactions and row locks. |
| Long-history reporting | Implemented and integration-tested | Request log filters, counts, and page results are queried from MySQL; the frontend offers page size and previous/next navigation. |

---

## 20. Limitations

1. Expiry safety assumes backend and MySQL hosts have synchronized clocks. Extremely small token refill rates whose full-refill horizon exceeds JavaScript's safe integer range are conservatively retained rather than expired.
2. Cross-instance coordination is provided by a single MySQL server; database availability and transaction throughput remain dependencies for every purchase decision.
3. Browser checks cover the locally shared running app. A fully responsive-device matrix and all browser-engine combinations have not been tested.
4. No authentication, login, or payment gateway is included by design. A successful purchase API response means the request was accepted for processing, not that payment or stock reservation completed.
=======
# Flashshield
>>>>>>> db422bcb22960a83e9400688f4ce1f5b7b219ca4
#   F l a s h s h i e l d 1  
 