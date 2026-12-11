# FlashShield — 10-Minute SNIST Expo Script, One-Slide Blueprint & Viva Q&A

> **Important Note on Source Attribution:** This guide was prepared from the complete FlashShield / `ApiRateManager` specification provided in the project prompt (original external SNIST PDFs were not supplied in the workspace). All benchmark numbers below come directly from `benchmarks/results/benchmark-results.json`.

---

## 1. 10-Minute Expo Time Structure (All 3 Members Speak)

### 0:00–1:00 — STAR Pitch (Member 1)
- **Situation:** During an e-commerce flash sale, thousands of purchase requests hit the checkout endpoint within seconds, overloading backend services and letting automated scripts monopolize limited-time inventory.
- **Task:** Build *FlashShield* (`ApiRateManager`), a rate-limiting protection layer that classifies every incoming purchase request as `ALLOW` (HTTP `200`) or `BLOCK` (HTTP `429`), compares a naive baseline against improved algorithms, and proves the improvement with real measurements.
- **Action:** We implemented three `O(1)` rate-limiting algorithms in Node.js (Fixed Window Counter, Sliding Window Counter, Token Bucket), wrapped them in an Express REST API with concurrency protection, built a 9-page React + Vite + Axios frontend, and benchmarked all three against identical boundary-clustered traffic.
- **Result:** Under a 100-request boundary burst (limit = `10` per `10s`), the naive Fixed Window Counter admitted **`20` requests (`10` excess, 2× the limit)**, whereas Sliding Window Counter and Token Bucket each admitted **`10` requests (`0` excess)** while executing in roughly **~1 microsecond per request**.

### 1:00–4:00 — Live Demonstration (Member 2)
1. **Customer Flow (`Flash Sale Home`):** Enter Client ID `shopper-1` and click **Buy Now** repeatedly. Show HTTP `200` (`"Your purchase request has been accepted for processing."`) up to the configured limit, then HTTP `429` (`"Too many requests! Please try again later."`).
2. **Boundary Burst & Simulator (`Request Simulator`):** Run `12` requests with limit `5` using `fixed-window` vs `sliding-window`, then inspect the real-time formula on **Sliding Window Live** (`Previous Count`, `Current Count`, `Elapsed Time`, `Weighted Count`, `Remaining Capacity`).
3. **Auditability (`Admin Dashboard` & `Request Logs`):** Show total/allowed/blocked counts, client-wise breakdown, and searchable HTTP `200`/`429` logs.

### 4:00–6:00 — Algorithm Explanation & Complexity (Member 1 & Member 2)
- **Fixed Window Counter (Member 1 — Naive Baseline):** Counts requests per fixed `[k * W, (k+1) * W)` bucket. Resets at every boundary, creating the **2× boundary burst flaw**. Time `O(1)`, Space `O(1)` per client.
- **Sliding Window Counter (Member 2):** Combines previous and current windows using:
  `Estimated Count = Previous Count × (1 − Elapsed Time / Window Duration) + Current Count`
  Admits a request only when `Estimated Count + 1 <= Limit`. Smooths boundary spikes in `O(1)` time and `O(1)` space per client.
- **Token Bucket (Member 3):** Stores `tokens` and `lastRefillMs` per client. On each request, lazily refills `(elapsedMs / 1000) * refillRatePerSec` tokens capped at `capacity`, consuming 1 token if `tokens >= 1`. Time `O(1)`, Space `O(1)` per client—no background timer needed.

### 6:00–8:00 — Real Benchmark Analysis (Member 3)
Open the **Algorithm Comparison** page (backed by `benchmarks/results/benchmark-results.json`):
- **Workload 1 (100 requests clustered in 990ms across the 10s boundary, limit = 10):**
  - Fixed Window: `20` allowed, `80` blocked (**`10` excess**), `0.0586 us/req`
  - Sliding Window: `10` allowed, `90` blocked (**`0` excess**), `0.6513 us/req`
  - Token Bucket: `10` allowed, `90` blocked (**`0` excess**), `0.4689 us/req`
- **Trade-off highlighted (Workload 2: 200 requests over 40s):**
  - Fixed Window admitted `40`, Sliding Window admitted `37` (slightly stricter across window transitions due to weighted carryover), and Token Bucket admitted `49` (initial full bucket of 10 + 1 token/sec over 39.8s).

### 8:00–10:00 — Live Q&A (All Members)

---

## 2. Single-Slide Blueprint (Max 1 Slide Rule)

- **Header:** *FlashShield: Flash-Sale Rate Limiting (`ApiRateManager`)*
- **Top Left (Problem & Flow):** Customer `Buy Now` → React + Axios → Express API → Rate Limiter (`ALLOW 200` / `BLOCK 429`).
- **Top Right (Algorithms — O(1) Time & O(1) Space/Client):**
  - Fixed Window (Naive): Simple counter, 2× boundary flaw.
  - Sliding Window: `Prev × (1 − Elapsed/Window) + Curr`
  - Token Bucket: Lazy refill `(elapsed / 1000) × rate`, capped at capacity.
- **Bottom (Real Benchmark Headline):** 100 requests in 990ms around boundary (Limit 10 / 10s) → Fixed Window: **20 allowed (+10 excess)** | Sliding Window: **10 allowed (0 excess)** | Token Bucket: **10 allowed (0 excess)**.

---

## 3. Mandatory `ApiRateManager` Interview Questions & Answers

### Q1: Why does Fixed Window Counter allow a 2× burst at window boundaries?
Because the counter resets strictly when the window ID (`Math.floor(timestamp / windowMs)`) increments. If the limit is `N` per `10s`, a client can send `N` requests at `t = 9.9s` (Window 0) and `N` more requests at `t = 10.0s` (Window 1). Both windows individually observe `<= N` requests, yet `2N` requests are admitted inside a `0.1s` span—twice the intended rate.

### Q2: How does Sliding Window Counter reduce boundary bursts?
It stores counts for the previous and current fixed windows and weights the previous count by its remaining overlap: `previousCount × (1 − elapsed/windowDuration) + currentCount`. It admits the request only if the weighted estimate plus one is within the limit. The estimate decays smoothly instead of resetting abruptly.

### Q3: How does Token Bucket calculate refills without a continuous background timer?
Using **lazy refill on request arrival**. Each client stores `{ tokens, lastRefillMs }`. On arrival it calculates `elapsedMs × refillRatePerSec / 1000`, caps tokens at `capacity`, and consumes one token if available. This is `O(1)` without background timers.

### Q4: What can go wrong when two requests from the same client arrive at the same millisecond, and how can it be prevented?
If two concurrent requests read the client's state before either updates it (check-then-act race condition), both see `count = limit - 1` (or `tokens = 1`) and both are admitted, exceeding the configured limit.
- **How FlashShield prevents it:**
  1. Each limiter's core `allowRequest()` executes read-check-update synchronously without yielding (`await`) inside the Node.js event loop.
  2. For async pipelines (`allowRequestAsync()`), `ClientMutex` (`backend/src/algorithms/validation.js`) serializes operations per `clientId` via a promise chain so concurrent requests for the same client execute strictly one after another, while different clients still run without blocking each other.
   3. This mutex is process-local; multiple backend instances require shared atomic state such as Redis.

### Q5: What is the time and space complexity?
Each request uses amortized `O(1)` JavaScript `Map` lookup/update and a fixed number of arithmetic operations, so it is `O(1)` time and `O(1)` state per tracked client. Total memory is `O(C)` for `C` distinct clients retained by the process.

### Q6: Why were these three algorithms selected?
Fixed Window is the simple baseline and exposes the boundary flaw; Sliding Window demonstrates weighted smoothing; Token Bucket models a configurable burst allowance with gradual refill.

### Q7: How was benchmarking conducted?
The same deterministic 100-request dataset is used for all algorithms: 50 requests before and 50 after a 10-second boundary, all within a 990ms span. Allowed/blocked counts come from a single deterministic pass; CPU time is separately measured with `process.hrtime.bigint()` over repeated in-process passes. It excludes HTTP, MySQL, and React overhead.

### Q8: What do HTTP 200 and HTTP 429 mean?
`200` means the request was allowed for processing. `429` means the rate limit blocked it; the response includes retry guidance.

### Q9: How does the frontend communicate with the backend?
React pages call a shared Axios client. Vite proxies `/api` requests to Express on port 5000; Express runs the limiter and stores request logs and accepted purchases in MySQL.

### Q10: Which project pages can be demonstrated?
The nine views are Home / Shopping, Products, Request Simulator, Admin Dashboard, Fixed Window, Sliding Window, Token Bucket, Request Logs, and Algorithm Comparison.

---

## 4. Additional Likely Viva Questions

1. **Why do you check `Estimated Count + 1 <= Limit` in Sliding Window Counter?**
   `Estimated Count` represents the weighted count of requests *already* admitted before the current request arrives. Adding `+ 1` tests whether admitting the incoming request stays within `Limit` (verified by SNIST Example 2 `[3,4,5,6]` and Exercise `[8,9,10,11,18,19]`).
2. **Why is inventory separated from rate limiting in FlashShield?**
   Rate limiting protects server capacity and fairness at the API gateway (`200 Accepted for processing` vs `429 Too Many Requests`) before expensive database transactions or payment/inventory locks run.
3. **What are the assumptions behind `O(1)` time and `O(1)` space complexity?**
   We assume hash map (`Map`) lookup/insertion is amortized `O(1)` and each client entry holds a fixed number of primitive numbers (`2` or `3`), without storing per-request timestamp arrays (unlike a Sliding Window Log which takes `O(N)` space per client).
4. **In production across multiple Node.js servers, what would need to change?**
   The in-memory `Map` and `ClientMutex` work on a single Express instance; across multiple horizontally scaled instances, state would be moved to Redis using atomic Lua scripts.
5. **Why did Token Bucket admit 49 requests in Workload 2 while Fixed Window admitted 40?**
   Token Bucket starts full with `10` burst tokens at `t = 0` and refills `1` token/second over `39.8s` (`~39` tokens), totaling `49` tokens over the 40-second run.

---

## 5. Deployment & Demo Backup Checklist

- **Backend (Render / Railway / Fly.io):**
  - Root directory: `backend`
  - Build command: `npm install`
  - Start command: `npm start`
  - Environment variable: `PORT` (provided automatically by host)
- **Frontend (Vercel / Netlify):**
  - Root directory: `frontend`
  - Build command: `npm run build`
  - Output directory: `dist`
  - Environment variable: `VITE_API_BASE_URL=https://<your-deployed-backend-url>`
- **Backup Recording:** Record a 3–4 minute MP4 screen capture showing `Buy Now` (`200` → `429`), `Request Simulator`, `Sliding Window Live`, `Admin Dashboard`, `Request Logs`, and `Algorithm Comparison` running locally so evaluation proceeds smoothly even if public Wi-Fi or free-tier hosting sleeps.
