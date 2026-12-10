import React, { useEffect, useState } from 'react';
import AdminLayout from '../components/AdminLayout';
import {
  ActivityIcon,
  AlertCircleIcon,
  CheckCircleIcon,
  RefreshIcon,
  ShieldIcon,
} from '../components/Icons';
import {
  extractApiError,
  fetchDashboard,
  resetBackendState,
  updateConfig,
} from '../services/api';

export default function AdminDashboardPage({ onDataChanged, activePage, onNavigate }) {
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
        `Policy updated: ${res.config.algorithm} (${res.config.limit} req / ${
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
      setStatusMsg('All rate limiter counters, logs, and dashboard statistics have been reset.');
      await loadDashboard();
      if (onDataChanged) onDataChanged();
    } catch (err) {
      setErrorMsg(extractApiError(err).message);
    }
  }

  const maxAlgoTotal = dashboard
    ? Math.max(1, ...dashboard.algorithmBreakdown.map((item) => item.total))
    : 1;

  return (
    <AdminLayout
      activePage={activePage}
      onNavigate={onNavigate}
      activeAlgorithm={dashboard?.selectedAlgorithm}
    >
      <div className="section-heading" style={{ marginTop: 0 }}>
        <div>
          <h2>Monitoring Overview</h2>
          <p>Live request telemetry, algorithm traffic distribution, and policy management.</p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-secondary" onClick={loadDashboard}>
            <RefreshIcon size={15} />
            <span>Refresh</span>
          </button>
          <button type="button" className="btn btn-danger-outline" onClick={handleReset}>
            Reset Data
          </button>
        </div>
      </div>

      {statusMsg && (
        <div className="alert alert-success" role="status">
          <CheckCircleIcon size={18} />
          <span>{statusMsg}</span>
        </div>
      )}
      {errorMsg && (
        <div className="alert alert-danger" role="alert">
          <AlertCircleIcon size={18} />
          <span>{errorMsg}</span>
        </div>
      )}

      {loading && !dashboard ? (
        <div className="panel">Loading dashboard telemetry...</div>
      ) : dashboard ? (
        <>
          <div className="grid-stats">
            <div className="stat-card">
              <div className="stat-label">
                <span>Total Requests</span>
                <ActivityIcon size={14} />
              </div>
              <div className="stat-value">{dashboard.totalRequests}</div>
              <div className="stat-hint">Avg latency: {dashboard.avgResponseTimeMs} ms</div>
            </div>

            <div className="stat-card">
              <div className="stat-label">Allowed (200)</div>
              <div className="stat-value text-success">{dashboard.allowedRequests}</div>
              <div className="stat-hint">Admitted to order queue</div>
            </div>

            <div className="stat-card">
              <div className="stat-label">Blocked (429)</div>
              <div className="stat-value text-danger">{dashboard.blockedRequests}</div>
              <div className="stat-hint">Rejected by rate limiter</div>
            </div>

            <div className="stat-card">
              <div className="stat-label">Success Rate</div>
              <div className="stat-value text-royal">{dashboard.successRate}%</div>
              <div className="stat-hint">Accepted / total ratio</div>
            </div>

            <div className="stat-card">
              <div className="stat-label">
                <span>Algorithm Status</span>
                <ShieldIcon size={14} />
              </div>
              <div className="stat-value" style={{ fontSize: '1.1rem', paddingTop: '0.25rem' }}>
                {dashboard.selectedAlgorithm}
              </div>
              <div className="stat-hint">
                Quota: {dashboard.config.limit} / {dashboard.config.windowMs / 1000}s
              </div>
            </div>
          </div>

          <div className="split-grid">
            <div className="panel">
              <div className="panel-header">
                <div>
                  <h3 className="panel-title">Request Activity by Algorithm</h3>
                  <p className="panel-subtitle">
                    Real allowed vs blocked request distribution across algorithms.
                  </p>
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                {dashboard.algorithmBreakdown.map((item) => {
                  const allowedPct = Math.round((item.allowed / maxAlgoTotal) * 100);
                  const blockedPct = Math.round((item.blocked / maxAlgoTotal) * 100);
                  return (
                    <div key={item.algorithm}>
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          fontSize: '0.84rem',
                          marginBottom: '0.35rem',
                        }}
                      >
                        <span style={{ fontWeight: 600, color: 'var(--navy)' }}>
                          {item.algorithm}
                        </span>
                        <span className="mono" style={{ color: 'var(--muted)' }}>
                          {item.allowed} allowed · {item.blocked} blocked ({item.total} total)
                        </span>
                      </div>
                      <div
                        style={{
                          display: 'flex',
                          height: '12px',
                          background: 'var(--surface-muted)',
                          borderRadius: '999px',
                          overflow: 'hidden',
                          border: '1px solid var(--border)',
                        }}
                      >
                        <div
                          style={{ width: `${allowedPct}%`, background: 'var(--teal)' }}
                          title={`Allowed: ${item.allowed}`}
                        />
                        <div
                          style={{ width: `${blockedPct}%`, background: 'var(--danger)' }}
                          title={`Blocked: ${item.blocked}`}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              <div style={{ marginTop: '1.35rem' }}>
                <div
                  style={{
                    fontSize: '0.78rem',
                    fontWeight: 600,
                    color: 'var(--muted)',
                    textTransform: 'uppercase',
                    letterSpacing: '0.04em',
                    marginBottom: '0.45rem',
                  }}
                >
                  Recent 20 Requests Stream (Newest Left)
                </div>
                {dashboard.recentActivity.length === 0 ? (
                  <p style={{ margin: 0, fontSize: '0.84rem', color: 'var(--muted)' }}>
                    No recent activity recorded yet.
                  </p>
                ) : (
                  <div style={{ display: 'flex', gap: '4px', alignItems: 'flex-end', height: '40px' }}>
                    {dashboard.recentActivity.map((entry) => (
                      <div
                        key={entry.requestId}
                        title={`${entry.requestId} • ${entry.clientId} • ${entry.decision} (${entry.responseTimeMs}ms)`}
                        style={{
                          flex: 1,
                          maxWidth: '18px',
                          height: entry.decision === 'ALLOW' ? '34px' : '22px',
                          borderRadius: '4px',
                          background:
                            entry.decision === 'ALLOW' ? 'var(--teal)' : 'var(--danger)',
                        }}
                      />
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="panel">
              <div className="panel-header">
                <div>
                  <h3 className="panel-title">Active Policy Configuration</h3>
                  <p className="panel-subtitle">
                    Updates active limiter settings across Storefront and API.
                  </p>
                </div>
              </div>

              <form onSubmit={handleSaveConfig} style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
                <div className="field">
                  <label htmlFor="cfg-algo">Rate-Limiting Algorithm</label>
                  <select
                    id="cfg-algo"
                    value={algorithm}
                    onChange={(e) => setAlgorithm(e.target.value)}
                  >
                    <option value="fixed-window">Fixed Window Counter (Baseline)</option>
                    <option value="sliding-window">Sliding Window Counter</option>
                    <option value="token-bucket">Token Bucket</option>
                  </select>
                </div>

                <div className="form-grid">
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
                    <label htmlFor="cfg-window">Window Duration (sec)</label>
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

                <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
                  <button type="submit" className="btn btn-primary">
                    Apply Policy
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => onNavigate(algorithm)}
                  >
                    Inspect {algorithm} Dashboard
                  </button>
                </div>
              </form>
            </div>
          </div>

          <div className="panel">
            <div className="panel-header">
              <div>
                <h3 className="panel-title">Recent Request Logs</h3>
                <p className="panel-subtitle">Latest backend decisions from MySQL / API log.</p>
              </div>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => onNavigate('logs')}
              >
                View All Logs
              </button>
            </div>

            {dashboard.recentActivity.length === 0 ? (
              <p style={{ color: 'var(--muted)', margin: 0 }}>
                No requests logged yet. Try clicking Buy Now or running the Simulator.
              </p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Request ID</th>
                      <th>Client ID</th>
                      <th>Product</th>
                      <th>Algorithm</th>
                      <th>Decision</th>
                      <th>HTTP Status</th>
                      <th>Latency</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dashboard.recentActivity.slice(0, 8).map((log) => (
                      <tr key={log.requestId}>
                        <td className="mono">{log.requestId}</td>
                        <td className="mono">{log.clientId}</td>
                        <td>{log.productName || log.productId}</td>
                        <td>
                          <span className="badge badge-algo">{log.algorithm}</span>
                        </td>
                        <td>
                          <span
                            className={`badge ${
                              log.decision === 'ALLOW' ? 'badge-allow' : 'badge-block'
                            }`}
                          >
                            {log.decision}
                          </span>
                        </td>
                        <td className="mono">{log.httpStatus}</td>
                        <td className="mono">{log.responseTimeMs} ms</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="panel">
            <div className="panel-header">
              <div>
                <h3 className="panel-title">Client-Wise Request Statistics</h3>
                <p className="panel-subtitle">Per-client quota consumption and block ratios.</p>
              </div>
            </div>

            {dashboard.clientStats.length === 0 ? (
              <p style={{ color: 'var(--muted)', margin: 0 }}>
                No client traffic recorded yet.
              </p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Client ID</th>
                      <th>Total</th>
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
                        <td className="mono">{client.clientId}</td>
                        <td>{client.total}</td>
                        <td className="text-success" style={{ fontWeight: 600 }}>
                          {client.allowed}
                        </td>
                        <td className="text-danger" style={{ fontWeight: 600 }}>
                          {client.blocked}
                        </td>
                        <td>{client.successRate}%</td>
                        <td>
                          <span className="badge badge-algo">{client.lastAlgorithm}</span>
                        </td>
                        <td className="mono">{new Date(client.lastSeen).toLocaleTimeString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      ) : null}
    </AdminLayout>
  );
}
