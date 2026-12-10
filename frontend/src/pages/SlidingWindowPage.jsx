import React, { useEffect, useState } from 'react';
import AdminLayout from '../components/AdminLayout';
import {
  AlertCircleIcon,
  CheckCircleIcon,
  RefreshIcon,
  ZapIcon,
} from '../components/Icons';
import {
  extractApiError,
  fetchSlidingWindowState,
  sendPurchaseRequest,
} from '../services/api';

export default function SlidingWindowPage({
  defaultClientId,
  activeConfig,
  onDataChanged,
  activePage,
  onNavigate,
}) {
  const [clientId, setClientId] = useState(defaultClientId || 'shopper-1');
  const [stateData, setStateData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [lastProbe, setLastProbe] = useState(null);

  async function loadState(targetClientId = clientId) {
    setLoading(true);
    setErrorMsg('');
    try {
      const data = await fetchSlidingWindowState(targetClientId);
      setStateData(data);
    } catch (err) {
      setErrorMsg(extractApiError(err).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadState(clientId);
  }, []);

  async function handleProbeRequest() {
    setErrorMsg('');
    try {
      const res = await sendPurchaseRequest({
        clientId: clientId.trim() || 'shopper-1',
        productId: 'prod-101',
        algorithm: 'sliding-window',
      });
      setLastProbe(res);
      await loadState(clientId.trim() || 'shopper-1');
      if (onDataChanged) onDataChanged();
    } catch (err) {
      setErrorMsg(extractApiError(err).message);
    }
  }

  const active = stateData?.activeClient;
  const elapsedPct = active
    ? Math.min(100, Math.round((active.elapsedMs / active.windowDurationMs) * 100))
    : 0;
  const capacityPct = active
    ? Math.min(100, Math.round((active.weightedCount / active.limit) * 100))
    : 0;

  return (
    <AdminLayout
      activePage={activePage}
      onNavigate={onNavigate}
      activeAlgorithm={activeConfig?.algorithm}
    >
      <div className="section-heading" style={{ marginTop: 0 }}>
        <div>
          <h2>Sliding Window Counter Dashboard</h2>
          <p>
            Live inspection from <code>GET /api/sliding-window-state</code> showing weighted
            previous-window carry-over and remaining capacity.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-secondary" onClick={() => loadState(clientId)}>
            <RefreshIcon size={15} />
            <span>Refresh State</span>
          </button>
          <button type="button" className="btn btn-primary" onClick={handleProbeRequest}>
            <ZapIcon size={15} />
            <span>Send 1 Sliding-Window Request</span>
          </button>
        </div>
      </div>

      <div className="panel">
        <div className="form-grid">
          <div className="field">
            <label htmlFor="sw-client-input">Inspect Client ID</label>
            <input
              id="sw-client-input"
              type="text"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
            />
          </div>

          {stateData?.clients?.length > 0 && (
            <div className="field">
              <label htmlFor="sw-client-select">Tracked Active Clients</label>
              <select
                id="sw-client-select"
                value={clientId}
                onChange={(e) => {
                  setClientId(e.target.value);
                  loadState(e.target.value);
                }}
              >
                {stateData.clients.map((c) => (
                  <option key={c.clientId} value={c.clientId}>
                    {c.clientId} (curr: {c.currentCount}, prev: {c.previousCount})
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      </div>

      {lastProbe && (
        <div className={`alert ${lastProbe.allowed ? 'alert-success' : 'alert-danger'}`} role="status">
          {lastProbe.allowed ? <CheckCircleIcon size={18} /> : <AlertCircleIcon size={18} />}
          <div>
            <strong>
              {lastProbe.decision} (HTTP {lastProbe.httpStatus})
            </strong>{' '}
            — Weighted count: <strong>{lastProbe.details.weightedCount}</strong> / Limit:{' '}
            {lastProbe.limit} ({lastProbe.responseTimeMs} ms)
          </div>
        </div>
      )}

      {errorMsg && (
        <div className="alert alert-danger" role="alert">
          <AlertCircleIcon size={18} />
          <span>{errorMsg}</span>
        </div>
      )}

      {loading && !active ? (
        <div className="panel">Loading Sliding Window state...</div>
      ) : active ? (
        <>
          <div className="grid-stats">
            <div className="stat-card">
              <div className="stat-label">Previous Window Count</div>
              <div className="stat-value">{active.previousCount}</div>
              <div className="stat-hint">Weight: {(active.previousWeight * 100).toFixed(1)}%</div>
            </div>

            <div className="stat-card">
              <div className="stat-label">Current Window Count</div>
              <div className="stat-value">{active.currentCount}</div>
              <div className="stat-hint">Window ID: {active.windowId}</div>
            </div>

            <div className="stat-card">
              <div className="stat-label">Elapsed Time</div>
              <div className="stat-value">
                {(active.elapsedMs / 1000).toFixed(2)}s
              </div>
              <div className="stat-hint">Out of {(active.windowDurationMs / 1000).toFixed(1)}s</div>
            </div>

            <div className="stat-card">
              <div className="stat-label">Weighted Estimate</div>
              <div className="stat-value text-royal">{active.weightedCount}</div>
              <div className="stat-hint">Prev × weight + Curr</div>
            </div>

            <div className="stat-card">
              <div className="stat-label">Request Limit</div>
              <div className="stat-value">{active.limit}</div>
              <div className="stat-hint">Configured cap</div>
            </div>

            <div className="stat-card">
              <div className="stat-label">Remaining Capacity</div>
              <div
                className={`stat-value ${
                  active.nextRequestDecision === 'ALLOW' ? 'text-success' : 'text-danger'
                }`}
              >
                {active.remainingCapacity}
              </div>
              <div className="stat-hint">Next request: {active.nextRequestDecision}</div>
            </div>
          </div>

          <div className="panel">
            <div className="panel-header">
              <div>
                <h3 className="panel-title">Weighted-Count Calculation &amp; Utilization</h3>
                <p className="panel-subtitle">
                  Eliminates the Fixed Window 2× spike by carrying over previous-window weight.
                </p>
              </div>
              <span
                className={`badge ${
                  active.nextRequestDecision === 'ALLOW' ? 'badge-allow' : 'badge-block'
                }`}
              >
                Next Decision: {active.nextRequestDecision}
              </span>
            </div>

            <div className="formula-box" style={{ marginBottom: '1.15rem' }}>
              Estimated Count = Previous Count × (1 − Elapsed Time / Window Duration) + Current
              Count
              <br />
              Estimated Count = {active.previousCount} × (1 − {active.elapsedMs} /{' '}
              {active.windowDurationMs}) + {active.currentCount} ={' '}
              <span className="formula-highlight">{active.weightedCount}</span>
              <br />
              Admission Check (Estimated + 1 ≤ Limit): {active.weightedCount} + 1 ≤ {active.limit} →{' '}
              <span className="formula-highlight">{active.nextRequestDecision}</span>
            </div>

            <div style={{ marginBottom: '1rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.84rem' }}>
                <span>Current Window Elapsed Time</span>
                <span className="mono">{elapsedPct}%</span>
              </div>
              <div className="bar-track" style={{ marginTop: '0.35rem' }}>
                <div className="bar-fill teal" style={{ width: `${elapsedPct}%` }} />
              </div>
            </div>

            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.84rem' }}>
                <span>Weighted Limit Utilization</span>
                <span className="mono">
                  {active.weightedCount} / {active.limit} ({capacityPct}%)
                </span>
              </div>
              <div className="bar-track" style={{ marginTop: '0.35rem' }}>
                <div
                  className={`bar-fill ${capacityPct >= 100 ? 'danger' : ''}`}
                  style={{ width: `${capacityPct}%` }}
                />
              </div>
            </div>
          </div>
        </>
      ) : null}
    </AdminLayout>
  );
}
