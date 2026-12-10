import React, { useState } from 'react';
import { extractApiError, runSimulation } from '../services/api';

export default function SimulatorPage({ products, activeConfig, onDataChanged }) {
  const [clientId, setClientId] = useState('sim-customer-1');
  const [productId, setProductId] = useState(products[0]?.id || 'prod-101');
  const [algorithm, setAlgorithm] = useState(activeConfig?.algorithm || 'sliding-window');
  const [limit, setLimit] = useState(activeConfig?.limit || 5);
  const [windowSeconds, setWindowSeconds] = useState((activeConfig?.windowMs || 10000) / 1000);
  const [requestCount, setRequestCount] = useState(12);
  const [isRunning, setIsRunning] = useState(false);
  const [report, setReport] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');

  async function handleRun(e) {
    e.preventDefault();
    setIsRunning(true);
    setErrorMsg('');
    try {
      const data = await runSimulation({
        clientId,
        productId,
        algorithm,
        limit: Number(limit),
        windowMs: Number(windowSeconds) * 1000,
        requestCount: Number(requestCount),
        delayMs: 0,
      });
      setReport(data);
      if (onDataChanged) {
        onDataChanged();
      }
    } catch (err) {
      setErrorMsg(extractApiError(err).message);
    } finally {
      setIsRunning(false);
    }
  }

  return (
    <div>
      <div className="panel">
        <h2>Purchase Request Burst Simulator</h2>
        <p style={{ color: 'var(--muted)', marginTop: 0 }}>
          Dispatch a real batch of purchase requests to <code>POST /api/simulate</code> and observe
          each backend decision, HTTP status code, and execution latency.
        </p>

        <form onSubmit={handleRun}>
          <div className="form-grid">
            <div className="field">
              <label htmlFor="sim-client">Client ID</label>
              <input
                id="sim-client"
                type="text"
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                required
              />
            </div>

            <div className="field">
              <label htmlFor="sim-product">Product</label>
              <select
                id="sim-product"
                value={productId}
                onChange={(e) => setProductId(e.target.value)}
              >
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label htmlFor="sim-algo">Algorithm</label>
              <select
                id="sim-algo"
                value={algorithm}
                onChange={(e) => setAlgorithm(e.target.value)}
              >
                <option value="fixed-window">Fixed Window Counter (Baseline)</option>
                <option value="sliding-window">Sliding Window Counter</option>
                <option value="token-bucket">Token Bucket</option>
              </select>
            </div>

            <div className="field">
              <label htmlFor="sim-limit">Request Limit</label>
              <input
                id="sim-limit"
                type="number"
                min="1"
                max="500"
                value={limit}
                onChange={(e) => setLimit(e.target.value)}
                required
              />
            </div>

            <div className="field">
              <label htmlFor="sim-window">Time Window (seconds)</label>
              <input
                id="sim-window"
                type="number"
                min="1"
                max="3600"
                step="1"
                value={windowSeconds}
                onChange={(e) => setWindowSeconds(e.target.value)}
                required
              />
            </div>

            <div className="field">
              <label htmlFor="sim-count">Number of Requests (1-200)</label>
              <input
                id="sim-count"
                type="number"
                min="1"
                max="200"
                value={requestCount}
                onChange={(e) => setRequestCount(e.target.value)}
                required
              />
            </div>
          </div>

          <div style={{ marginTop: '1rem', display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
            <button type="submit" className="btn btn-primary" disabled={isRunning}>
              {isRunning ? 'Sending Requests...' : 'Send Requests'}
            </button>
          </div>
        </form>
      </div>

      {errorMsg && <div className="alert alert-danger">{errorMsg}</div>}

      {report && (
        <>
          <div className="grid-stats">
            <div className="stat-card">
              <div className="stat-label">Total Requests</div>
              <div className="stat-value">{report.summary.totalRequests}</div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Allowed Requests</div>
              <div className="stat-value" style={{ color: 'var(--success)' }}>
                {report.summary.allowedCount}
              </div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Blocked Requests</div>
              <div className="stat-value" style={{ color: 'var(--danger)' }}>
                {report.summary.blockedCount}
              </div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Batch Duration</div>
              <div className="stat-value">{report.summary.totalDurationMs} ms</div>
            </div>
          </div>

          <div className="panel">
            <h3>Individual Request Outcomes ({report.summary.algorithm})</h3>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Request ID</th>
                    <th>Decision</th>
                    <th>HTTP Status</th>
                    <th>Remaining</th>
                    <th>Response Time</th>
                    <th>Backend Message</th>
                  </tr>
                </thead>
                <tbody>
                  {report.results.map((item, idx) => (
                    <tr key={item.requestId}>
                      <td>{idx + 1}</td>
                      <td>
                        <code>{item.requestId}</code>
                      </td>
                      <td>
                        <span className={`badge ${item.allowed ? 'badge-allow' : 'badge-block'}`}>
                          {item.decision}
                        </span>
                      </td>
                      <td>{item.httpStatus}</td>
                      <td>{item.remaining}</td>
                      <td>{item.responseTimeMs} ms</td>
                      <td>{item.message}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
