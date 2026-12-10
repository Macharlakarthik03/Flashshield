import React, { useEffect, useState } from 'react';
import {
  extractApiError,
  fetchDashboard,
  resetBackendState,
  updateConfig,
} from '../services/api';

export default function AdminDashboardPage({ onDataChanged }) {
  const [dashboard, setDashboard] = useState(null);
  const [algorithm, setAlgorithm] = useState('sliding-window');
  const [limit, setLimit] = useState(5);
  const [windowSeconds, setWindowSeconds] = useState(10);
  const [loading, setLoading] = useState(true);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  async function loadDashboard() {
    setLoading(true);
    setErrorMsg('');
    try {
      const data = await fetchDashboard();
      setDashboard(data);
      setAlgorithm(data.config.algorithm);
      setLimit(data.config.limit);
      setWindowSeconds(data.config.windowMs / 1000);
    } catch (err) {
      setErrorMsg(extractApiError(err).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadDashboard();
  }, []);

  async function handleSaveConfig(e) {
    e.preventDefault();
    setStatusMsg('');
    setErrorMsg('');
    try {
      const res = await updateConfig({
        algorithm,
        limit: Number(limit),
        windowMs: Number(windowSeconds) * 1000,
      });
      setStatusMsg(
        `Updated configuration: ${res.config.algorithm} (${res.config.limit} req / ${
          res.config.windowMs / 1000
        }s).`
      );
      await loadDashboard();
      if (onDataChanged) onDataChanged();
    } catch (err) {
      setErrorMsg(extractApiError(err).message);
    }
  }

  async function handleReset() {
    setStatusMsg('');
    setErrorMsg('');
    try {
      await resetBackendState();
      setStatusMsg('All rate limiter counters and logs have been reset.');
      await loadDashboard();
      if (onDataChanged) onDataChanged();
    } catch (err) {
      setErrorMsg(extractApiError(err).message);
    }
  }

  return (
    <div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '1rem',
          flexWrap: 'wrap',
          gap: '0.75rem',
        }}
      >
        <h2 style={{ margin: 0 }}>Admin Rate-Limiting Dashboard</h2>
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <button type="button" className="btn btn-secondary" onClick={loadDashboard}>
            Refresh Stats
          </button>
          <button type="button" className="btn btn-danger" onClick={handleReset}>
            Reset Counters & Logs
          </button>
        </div>
      </div>

      {statusMsg && <div className="alert alert-success">{statusMsg}</div>}
      {errorMsg && <div className="alert alert-danger">{errorMsg}</div>}

      {loading && !dashboard ? (
        <div className="panel">Loading backend dashboard telemetry...</div>
      ) : dashboard ? (
        <>
          <div className="grid-stats">
            <div className="stat-card">
              <div className="stat-label">Total Requests</div>
              <div className="stat-value">{dashboard.totalRequests}</div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Allowed Requests</div>
              <div className="stat-value" style={{ color: 'var(--success)' }}>
                {dashboard.allowedRequests}
              </div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Blocked Requests</div>
              <div className="stat-value" style={{ color: 'var(--danger)' }}>
                {dashboard.blockedRequests}
              </div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Success Rate</div>
              <div className="stat-value">{dashboard.successRate}%</div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Active Algorithm</div>
              <div className="stat-value" style={{ fontSize: '1.15rem', paddingTop: '0.35rem' }}>
                {dashboard.selectedAlgorithm}
              </div>
            </div>
          </div>

          <div className="panel">
            <h3>Active Rate-Limit Policy Configuration</h3>
            <form onSubmit={handleSaveConfig}>
              <div className="form-grid">
                <div className="field">
                  <label htmlFor="cfg-algo">Rate-Limiting Algorithm</label>
                  <select
                    id="cfg-algo"
                    value={algorithm}
                    onChange={(e) => setAlgorithm(e.target.value)}
                  >
                    <option value="fixed-window">Fixed Window Counter (Naive)</option>
                    <option value="sliding-window">Sliding Window Counter</option>
                    <option value="token-bucket">Token Bucket</option>
                  </select>
                </div>

                <div className="field">
                  <label htmlFor="cfg-limit">Request Limit</label>
                  <input
                    id="cfg-limit"
                    type="number"
                    min="1"
                    max="10000"
                    value={limit}
                    onChange={(e) => setLimit(e.target.value)}
                    required
                  />
                </div>

                <div className="field">
                  <label htmlFor="cfg-window">Window Duration (seconds)</label>
                  <input
                    id="cfg-window"
                    type="number"
                    min="1"
                    max="3600"
                    value={windowSeconds}
                    onChange={(e) => setWindowSeconds(e.target.value)}
                    required
                  />
                </div>
              </div>

              <div style={{ marginTop: '1rem' }}>
                <button type="submit" className="btn btn-primary">
                  Apply Policy
                </button>
              </div>
            </form>
          </div>

          <div className="panel">
            <h3>Algorithm Traffic Breakdown</h3>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Algorithm</th>
                    <th>Total</th>
                    <th>Allowed</th>
                    <th>Blocked</th>
                  </tr>
                </thead>
                <tbody>
                  {dashboard.algorithmBreakdown.map((item) => (
                    <tr key={item.algorithm}>
                      <td>
                        <span className="badge badge-algo">{item.algorithm}</span>
                      </td>
                      <td>{item.total}</td>
                      <td style={{ color: 'var(--success)' }}>{item.allowed}</td>
                      <td style={{ color: 'var(--danger)' }}>{item.blocked}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="panel">
            <h3>Client-Wise Request Statistics</h3>
            {dashboard.clientStats.length === 0 ? (
              <p style={{ color: 'var(--muted)', marginBottom: 0 }}>
                No client traffic recorded yet. Try clicking Buy Now or running the Simulator.
              </p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Client ID</th>
                      <th>Total Requests</th>
                      <th>Allowed</th>
                      <th>Blocked</th>
                      <th>Success Rate</th>
                      <th>Last Algorithm</th>
                      <th>Last Seen</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dashboard.clientStats.map((client) => (
                      <tr key={client.clientId}>
                        <td>
                          <code>{client.clientId}</code>
                        </td>
                        <td>{client.total}</td>
                        <td style={{ color: 'var(--success)' }}>{client.allowed}</td>
                        <td style={{ color: 'var(--danger)' }}>{client.blocked}</td>
                        <td>{client.successRate}%</td>
                        <td>{client.lastAlgorithm}</td>
                        <td>{new Date(client.lastSeen).toLocaleTimeString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}
