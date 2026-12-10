import React, { useEffect, useState } from 'react';
import AdminLayout from '../components/AdminLayout';
import {
  AlertCircleIcon,
  CheckCircleIcon,
  RefreshIcon,
  SearchIcon,
} from '../components/Icons';
import { extractApiError, fetchLogs } from '../services/api';

export default function LogsPage({ activeConfig, activePage, onNavigate }) {
  const [logs, setLogs] = useState([]);
  const [total, setTotal] = useState(0);
  const [decision, setDecision] = useState('ALL');
  const [algorithm, setAlgorithm] = useState('ALL');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('newest');
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');

  async function loadLogs(customFilters) {
    setLoading(true);
    setErrorMsg('');
    try {
      const filters = customFilters || { decision, algorithm, search, sort };
      const data = await fetchLogs(filters);
      setLogs(data.logs);
      setTotal(data.total);
    } catch (err) {
      setErrorMsg(extractApiError(err).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadLogs();
  }, [decision, algorithm, sort]);

  function handleSearchSubmit(e) {
    e.preventDefault();
    loadLogs({ decision, algorithm, search, sort });
  }

  return (
    <AdminLayout
      activePage={activePage}
      onNavigate={onNavigate}
      activeAlgorithm={activeConfig?.algorithm}
    >
      <div className="section-heading" style={{ marginTop: 0 }}>
        <div>
          <h2>Request Audit Logs</h2>
          <p>Showing {total} recorded backend evaluations persisted from live traffic.</p>
        </div>
        <button type="button" className="btn btn-secondary" onClick={() => loadLogs()}>
          <RefreshIcon size={15} />
          <span>Refresh Logs</span>
        </button>
      </div>

      <div className="panel">
        <form onSubmit={handleSearchSubmit} className="form-grid">
          <div className="field">
            <label htmlFor="log-search">Search Request / Client / Product</label>
            <div style={{ position: 'relative' }}>
              <input
                id="log-search"
                type="text"
                className="input"
                style={{ width: '100%', paddingLeft: '2.15rem' }}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="REQ-00001, shopper-1..."
              />
              <span
                style={{
                  position: 'absolute',
                  left: '0.68rem',
                  top: '50%',
                  transform: 'translateY(-50%)',
                  color: 'var(--muted)',
                  display: 'inline-flex',
                }}
              >
                <SearchIcon size={15} />
              </span>
            </div>
          </div>

          <div className="field">
            <label htmlFor="log-decision">Decision</label>
            <select
              id="log-decision"
              value={decision}
              onChange={(e) => setDecision(e.target.value)}
            >
              <option value="ALL">All Decisions</option>
              <option value="ALLOW">ALLOW (200)</option>
              <option value="BLOCK">BLOCK (429)</option>
            </select>
          </div>

          <div className="field">
            <label htmlFor="log-algo">Algorithm</label>
            <select
              id="log-algo"
              value={algorithm}
              onChange={(e) => setAlgorithm(e.target.value)}
            >
              <option value="ALL">All Algorithms</option>
              <option value="fixed-window">Fixed Window</option>
              <option value="sliding-window">Sliding Window</option>
              <option value="token-bucket">Token Bucket</option>
            </select>
          </div>

          <div className="field">
            <label htmlFor="log-sort">Sort Order</label>
            <select id="log-sort" value={sort} onChange={(e) => setSort(e.target.value)}>
              <option value="newest">Newest First</option>
              <option value="oldest">Oldest First</option>
              <option value="slowest">Highest Latency</option>
            </select>
          </div>

          <div className="field" style={{ justifyContent: 'flex-end' }}>
            <button type="submit" className="btn btn-primary">
              Apply Filter
            </button>
          </div>
        </form>
      </div>

      {errorMsg && (
        <div className="alert alert-danger" role="alert">
          <AlertCircleIcon size={18} />
          <span>{errorMsg}</span>
        </div>
      )}

      <div className="panel" style={{ padding: 0, overflow: 'hidden' }}>
        {loading && logs.length === 0 ? (
          <div style={{ padding: '1.5rem', color: 'var(--muted)' }}>Loading request logs...</div>
        ) : logs.length === 0 ? (
          <div style={{ padding: '1.75rem', color: 'var(--muted)', textAlign: 'center' }}>
            No matching request logs found. Trigger Buy Now on the Storefront or run the Simulator.
          </div>
        ) : (
          <div className="table-wrap" style={{ border: 'none', borderRadius: 0 }}>
            <table>
              <thead>
                <tr>
                  <th>Request ID</th>
                  <th>Client ID</th>
                  <th>Product</th>
                  <th>Algorithm</th>
                  <th>Timestamp</th>
                  <th>Decision</th>
                  <th>HTTP Status</th>
                  <th>Response Time</th>
                </tr>
              </thead>
              <tbody>
                {logs.map((log) => (
                  <tr key={log.requestId}>
                    <td className="mono">{log.requestId}</td>
                    <td className="mono">{log.clientId}</td>
                    <td className="wrap">
                      <span style={{ fontWeight: 500 }}>{log.productName || log.productId}</span>
                      <div className="mono" style={{ color: 'var(--muted)', fontSize: '0.75rem' }}>
                        {log.productId}
                      </div>
                    </td>
                    <td>
                      <span className="badge badge-algo">{log.algorithm}</span>
                    </td>
                    <td className="mono">{new Date(log.timestamp).toLocaleTimeString()}</td>
                    <td>
                      <span
                        className={`badge ${
                          log.decision === 'ALLOW' ? 'badge-allow' : 'badge-block'
                        }`}
                      >
                        {log.decision === 'ALLOW' ? (
                          <CheckCircleIcon size={12} />
                        ) : (
                          <AlertCircleIcon size={12} />
                        )}
                        <span>{log.decision}</span>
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
    </AdminLayout>
  );
}
