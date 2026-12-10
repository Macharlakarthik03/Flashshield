import React, { useEffect, useState } from 'react';
import { extractApiError, fetchBenchmarks } from '../services/api';

const ALGORITHM_PROFILES = [
  {
    id: 'fixed-window',
    name: 'Fixed Window Counter (Naive Baseline)',
    timeComplexity: 'O(1) per request',
    spaceComplexity: 'O(1) per client (2 fields)',
    boundaryBehavior: 'Vulnerable to 2x boundary burst across window edges.',
    tradeOff: 'Simplest counter reset logic, but admits double the limit at boundaries.',
  },
  {
    id: 'sliding-window',
    name: 'Sliding Window Counter (Improved)',
    timeComplexity: 'O(1) per request',
    spaceComplexity: 'O(1) per client (3 fields)',
    boundaryBehavior: 'Eliminates boundary spike via weighted previous-window overlap.',
    tradeOff: 'Negligible arithmetic overhead (~1 us) for smooth burst protection.',
  },
  {
    id: 'token-bucket',
    name: 'Token Bucket (Lazy Refill)',
    timeComplexity: 'O(1) per request (no timers)',
    spaceComplexity: 'O(1) per client (2 fields)',
    boundaryBehavior: 'Caps initial burst to bucket capacity and refills smoothly over time.',
    tradeOff: 'Great for controlled bursts + steady refill; requires capacity and refill tuning.',
  },
];

export default function ComparisonPage() {
  const [benchPayload, setBenchPayload] = useState(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    async function loadBenchmarks() {
      setLoading(true);
      setErrorMsg('');
      try {
        const data = await fetchBenchmarks();
        setBenchPayload(data);
      } catch (err) {
        setErrorMsg(extractApiError(err).message);
      } finally {
        setLoading(false);
      }
    }
    loadBenchmarks();
  }, []);

  const results = benchPayload?.results;
  const boundaryRows = results?.workloads?.boundaryCluster?.results || [];
  const sustainedRows = results?.workloads?.sustainedTraffic?.results || [];
  const memoryRows = results?.memoryFootprint?.results || [];

  return (
    <div>
      <div className="panel">
        <h2>Algorithm Comparison & Measured Benchmarks</h2>
        <p style={{ color: 'var(--muted)', margin: 0 }}>
          Comparing the naive baseline (Fixed Window Counter) against Sliding Window Counter and
          Token Bucket using actual recorded benchmark measurements from{' '}
          <code>benchmarks/results/benchmark-results.json</code>.
        </p>
      </div>

      {errorMsg && <div className="alert alert-danger">{errorMsg}</div>}

      {loading ? (
        <div className="panel">Loading measured benchmark results...</div>
      ) : !benchPayload?.available || !results ? (
        <div className="alert alert-info">
          {benchPayload?.message || 'No benchmark results available yet.'}
        </div>
      ) : (
        <>
          <div className="alert alert-info">
            <strong>Headline Benchmark Result:</strong> {results.headlineFinding.description}
          </div>

          <div className="grid-stats">
            <div className="stat-card">
              <div className="stat-label">Configured Limit</div>
              <div className="stat-value">
                {results.configuration.limit} / {results.configuration.windowMs / 1000}s
              </div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Fixed Window Admitted</div>
              <div className="stat-value" style={{ color: 'var(--danger)' }}>
                {results.headlineFinding.fixedWindowAllowed} (
                +{results.headlineFinding.fixedWindowExcessRequests} excess)
              </div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Sliding Window Admitted</div>
              <div className="stat-value" style={{ color: 'var(--success)' }}>
                {results.headlineFinding.slidingWindowAllowed} (0 excess)
              </div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Token Bucket Admitted</div>
              <div className="stat-value" style={{ color: 'var(--success)' }}>
                {results.headlineFinding.tokenBucketAllowed} (0 excess)
              </div>
            </div>
          </div>

          <div className="panel">
            <h3>Workload 1: {results.workloads.boundaryCluster.name}</h3>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Algorithm</th>
                    <th>Total</th>
                    <th>Allowed</th>
                    <th>Blocked</th>
                    <th>Excess Over Limit</th>
                    <th>Avg Exec / Req</th>
                    <th>Throughput</th>
                    <th>Boundary Admission Visual</th>
                  </tr>
                </thead>
                <tbody>
                  {boundaryRows.map((row) => (
                    <tr key={row.algorithm}>
                      <td>
                        <span className="badge badge-algo">{row.algorithm}</span>
                      </td>
                      <td>{row.totalRequests}</td>
                      <td>{row.allowed}</td>
                      <td>{row.blocked}</td>
                      <td
                        style={{
                          color: row.excessOverLimit > 0 ? 'var(--danger)' : 'var(--success)',
                          fontWeight: 700,
                        }}
                      >
                        {row.excessOverLimit}
                      </td>
                      <td>{row.avgExecTimePerRequestUs} us</td>
                      <td>{row.throughputReqPerSec.toLocaleString()} req/s</td>
                      <td style={{ minWidth: '150px' }}>
                        <div className="bar-track">
                          <div
                            className={`bar-fill ${row.excessOverLimit > 0 ? 'danger' : ''}`}
                            style={{ width: `${Math.min(100, (row.allowed / 25) * 100)}%` }}
                          />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="panel">
            <h3>Workload 2: {results.workloads.sustainedTraffic.name}</h3>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Algorithm</th>
                    <th>Total</th>
                    <th>Allowed</th>
                    <th>Blocked</th>
                    <th>Avg Exec / Req</th>
                    <th>Throughput</th>
                  </tr>
                </thead>
                <tbody>
                  {sustainedRows.map((row) => (
                    <tr key={row.algorithm}>
                      <td>
                        <span className="badge badge-algo">{row.algorithm}</span>
                      </td>
                      <td>{row.totalRequests}</td>
                      <td>{row.allowed}</td>
                      <td>{row.blocked}</td>
                      <td>{row.avgExecTimePerRequestUs} us</td>
                      <td>{row.throughputReqPerSec.toLocaleString()} req/s</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="panel">
            <h3>
              Memory Footprint ({results.memoryFootprint.clientCount.toLocaleString()} Active Clients)
            </h3>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Algorithm</th>
                    <th>Clients</th>
                    <th>Measured Heap Delta</th>
                    <th>Est. Memory / Client</th>
                  </tr>
                </thead>
                <tbody>
                  {memoryRows.map((m) => (
                    <tr key={m.algorithm}>
                      <td>
                        <span className="badge badge-algo">{m.algorithm}</span>
                      </td>
                      <td>{m.clientCount.toLocaleString()}</td>
                      <td>{m.heapDeltaKB} KB</td>
                      <td>~{m.bytesPerClientEstimate} bytes</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      <div className="panel">
        <h3>Algorithm Characteristics, Complexity & Trade-Offs</h3>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Algorithm</th>
                <th>Time Complexity</th>
                <th>Space Complexity</th>
                <th>Boundary Burst Behavior</th>
                <th>Trade-Off Summary</th>
              </tr>
            </thead>
            <tbody>
              {ALGORITHM_PROFILES.map((p) => (
                <tr key={p.id}>
                  <td>
                    <strong>{p.name}</strong>
                  </td>
                  <td>{p.timeComplexity}</td>
                  <td>{p.spaceComplexity}</td>
                  <td>{p.boundaryBehavior}</td>
                  <td>{p.tradeOff}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
