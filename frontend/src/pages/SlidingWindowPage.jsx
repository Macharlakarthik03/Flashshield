import React, { useEffect, useState } from 'react';
import {
  extractApiError,
  fetchSlidingWindowState,
  sendPurchaseRequest,
} from '../services/api';

export default function SlidingWindowPage({ defaultClientId, onDataChanged }) {
  const [clientId, setClientId] = useState(defaultClientId || 'shopper-1');
  const [stateData, setStateData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [lastProbeMsg, setLastProbeMsg] = useState('');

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
        clientId,
        productId: 'prod-101',
        algorithm: 'sliding-window',
      });
      setLastProbeMsg(
        `${res.decision} (HTTP ${res.httpStatus}) — Weighted count now ${res.details.weightedCount} / limit ${res.limit}`
      );
      await loadState(clientId);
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
            <h2 style={{ marginBottom: '0.25rem' }}>Sliding Window Counter — Live State</h2>
            <p style={{ margin: 0, color: 'var(--muted)' }}>
              Inspect exact real-time window counters and the weighted-count formula directly from
              the backend <code>SlidingWindowCounter</code> instance.
            </p>
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-secondary" onClick={() => loadState(clientId)}>
              Refresh State
            </button>
            <button type="button" className="btn btn-primary" onClick={handleProbeRequest}>
              Send 1 Sliding-Window Request
            </button>
          </div>
        </div>

        <div className="form-grid" style={{ marginTop: '1rem' }}>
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
              <label htmlFor="sw-client-select">Or Choose Tracked Client</label>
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

      {lastProbeMsg && <div className="alert alert-info">{lastProbeMsg}</div>}
      {errorMsg && <div className="alert alert-danger">{errorMsg}</div>}

      {loading && !active ? (
        <div className="panel">Loading Sliding Window state...</div>
      ) : active ? (
        <>
          <div className="grid-stats">
            <div className="stat-card">
              <div className="stat-label">Previous Window Count</div>
              <div className="stat-value">{active.previousCount}</div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Current Window Count</div>
              <div className="stat-value">{active.currentCount}</div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Elapsed Time</div>
              <div className="stat-value">
                {(active.elapsedMs / 1000).toFixed(2)}s{' '}
                <span style={{ fontSize: '0.85rem', color: 'var(--muted)' }}>
                  / {(active.windowDurationMs / 1000).toFixed(1)}s
                </span>
              </div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Weighted Request Count</div>
              <div className="stat-value" style={{ color: 'var(--primary)' }}>
                {active.weightedCount}
              </div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Configured Limit</div>
              <div className="stat-value">{active.limit}</div>
            </div>
            <div className="stat-card">
              <div className="stat-label">Remaining Capacity</div>
              <div className="stat-value">{active.remainingCapacity}</div>
            </div>
          </div>

          <div className="panel">
            <h3>Live Weighted-Count Formula</h3>
            <div className="formula-box">
              Estimated Count = Previous Count × (1 − Elapsed Time / Window Duration) + Current
              Count
              <br />
              Estimated Count = {active.previousCount} × (1 − {active.elapsedMs} /{' '}
              {active.windowDurationMs}) + {active.currentCount} ={' '}
              <strong>{active.weightedCount}</strong>
              <br />
              Next Request Check (Estimated + 1 ≤ Limit): {active.weightedCount} + 1 ≤{' '}
              {active.limit} →{' '}
              <strong
                style={{
                  color: active.nextRequestDecision === 'ALLOW' ? '#86efac' : '#fca5a5',
                }}
              >
                {active.nextRequestDecision}
              </strong>
            </div>

            <div style={{ marginTop: '1.1rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.85rem' }}>
                <span>Current Window Elapsed Progress</span>
                <span>{elapsedPct}%</span>
              </div>
              <div className="bar-track" style={{ marginTop: '0.35rem', marginBottom: '0.9rem' }}>
                <div className="bar-fill" style={{ width: `${elapsedPct}%` }} />
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.85rem' }}>
                <span>Weighted Limit Utilization</span>
                <span>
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
    </div>
  );
}
