import React, { useEffect, useState } from 'react';
import { extractApiError, fetchLogs } from '../services/api';

export default function LogsPage() {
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
    <div>
      <div className="panel">
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '0.75rem',
          }}
        >
          <div>
            <h2 style={{ marginBottom: '0.25rem' }}>Request Audit Logs</h2>
            <p style={{ margin: 0, color: 'var(--muted)' }}>
              Showing {total} recorded backend API rate-limit evaluations.
            </p>
          </div>
          <button type="button" className="btn btn-secondary" onClick={() => loadLogs()}>
            Refresh Logs
          </button>
        </div>

        <form onSubmit={handleSearchSubmit} className="form-grid" style={{ marginTop: '1rem' }}>
          <div className="field">
            <label htmlFor="log-search">Search Request / Client / Product</label>
            <input
              id="log-search"
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="REQ-00001, shopper-1, prod-101..."
            />
          </div>

          <div className="field">
            <label htmlFor="log-decision">Decision Filter</label>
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
            <label htmlFor="log-algo">Algorithm Filter</label>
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
              <option value="slowest">Highest Response Time</option>
            </select>
          </div>

          <div className="field" style={{ justifyContent: 'flex-end' }}>
            <button type="submit" className="btn btn-primary">
              Apply Search
            </button>
          </div>
        </form>
      </div>

      {errorMsg && <div className="alert alert-danger">{errorMsg}</div>}

      <div className="panel">
        {loading && logs.length === 0 ? (
          <p>Loading request logs...</p>
        ) : logs.length === 0 ? (
          <p style={{ color: 'var(--muted)', margin: 0 }}>
            No matching request logs yet. Submit a Buy Now click or run the Simulator.
          </p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Request ID</th>
                  <th>Client ID</th>
                  <th>Product ID</th>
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
                    <td>
                      <code>{log.requestId}</code>
                    </td>
                    <td>
                      <code>{log.clientId}</code>
                    </td>
                    <td>
                      <code>{log.productId}</code>
                    </td>
                    <td>
                      <span className="badge badge-algo">{log.algorithm}</span>
                    </td>
                    <td>{new Date(log.timestamp).toLocaleTimeString()}</td>
                    <td>
                      <span className={`badge ${log.decision === 'ALLOW' ? 'badge-allow' : 'badge-block'}`}>
                        {log.decision}
                      </span>
                    </td>
                    <td>{log.httpStatus}</td>
                    <td>{log.responseTimeMs} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
