import React, { useEffect, useMemo, useState } from 'react';
import AdminLayout from '../components/AdminLayout';
import {
  AlertCircleIcon,
  CheckCircleIcon,
  ClockIcon,
  RefreshIcon,
  ZapIcon,
} from '../components/Icons';
import {
  extractApiError,
  fetchDashboard,
  fetchLogs,
  sendPurchaseRequest,
} from '../services/api';

export default function FixedWindowPage({
  defaultClientId,
  activeConfig,
  onDataChanged,
  activePage,
  onNavigate,
}) {
  const [clientId, setClientId] = useState(defaultClientId || 'shopper-1');
  const [dashboard, setDashboard] = useState(null);
  const [fwLogs, setFwLogs] = useState([]);
  const [nowMs, setNowMs] = useState(Date.now());
  const [loading, setLoading] = useState(true);
  const [probeInfo, setProbeInfo] = useState(null);
  const [errorMsg, setErrorMsg] = useState('');

  async function loadData() {
    setLoading(true);
    setErrorMsg('');
    try {
      const [dashData, logsData] = await Promise.all([
        fetchDashboard(),
        fetchLogs({ algorithm: 'fixed-window', sort: 'newest' }),
      ]);
      setDashboard(dashData);
      setFwLogs(logsData.logs || []);
      setNowMs(Date.now());
    } catch (err) {
      setErrorMsg(extractApiError(err).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadData();
    const timer = setInterval(() => setNowMs(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);

  async function handleProbe() {
    setErrorMsg('');
    try {
      const res = await sendPurchaseRequest({
        clientId: clientId.trim() || 'shopper-1',
        productId: 'prod-101',
        algorithm: 'fixed-window',
      });
      setProbeInfo(res);
      await loadData();
      if (onDataChanged) onDataChanged();
    } catch (err) {
      setErrorMsg(extractApiError(err).message);
    }
  }

  const config = dashboard?.config || activeConfig || { limit: 5, windowMs: 10000 };
  const windowDurationMs = config.windowMs || 10000;
  const limit = config.limit || 5;
  const currentWindowId = Math.floor(nowMs / windowDurationMs);
  const windowStartMs = currentWindowId * windowDurationMs;
  const resetAtMs = windowStartMs + windowDurationMs;
  const msUntilReset = Math.max(0, resetAtMs - nowMs);
  const elapsedMs = Math.max(0, nowMs - windowStartMs);
  const windowElapsedPct = Math.min(100, Math.round((elapsedMs / windowDurationMs) * 100));

  const cleanClient = clientId.trim() || 'shopper-1';

  const latestClientLog = useMemo(() => {
    return fwLogs.find((l) => l.clientId === cleanClient) || null;
  }, [fwLogs, cleanClient]);

  const currentCount = useMemo(() => {
    if (
      latestClientLog &&
      latestClientLog.details &&
      latestClientLog.details.windowId === currentWindowId
    ) {
      return latestClientLog.details.currentCount;
    }
    return 0;
  }, [latestClientLog, currentWindowId]);

  const remaining = Math.max(0, limit - currentCount);
  const usagePct = Math.min(100, Math.round((currentCount / limit) * 100));

  const fwSummary = dashboard?.algorithmBreakdown?.find((a) => a.algorithm === 'fixed-window') || {
    total: 0,
    allowed: 0,
    blocked: 0,
  };

  return (
    <AdminLayout
      activePage={activePage}
      onNavigate={onNavigate}
      activeAlgorithm={config.algorithm}
    >
      <div className="section-heading" style={{ marginTop: 0 }}>
        <div>
          <h2>Fixed Window Counter Dashboard</h2>
          <p>
            Naive baseline algorithm: counts requests in discrete{' '}
            <span className="mono">{windowDurationMs / 1000}s</span> intervals and resets at every
            window boundary.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-secondary" onClick={loadData}>
            <RefreshIcon size={15} />
            <span>Refresh</span>
          </button>
          <button type="button" className="btn btn-primary" onClick={handleProbe}>
            <ZapIcon size={15} />
            <span>Send 1 Fixed-Window Request</span>
          </button>
        </div>
      </div>

      <div className="panel">
        <div className="form-grid">
          <div className="field">
            <label htmlFor="fw-client">Inspect / Test Client ID</label>
            <input
              id="fw-client"
              type="text"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
            />
          </div>
          <div className="field">
            <label>Active Window ID</label>
            <input type="text" className="mono" value={currentWindowId} readOnly />
          </div>
          <div className="field">
            <label>Next Window Reset Time</label>
            <input
              type="text"
              className="mono"
              value={new Date(resetAtMs).toLocaleTimeString()}
              readOnly
            />
          </div>
        </div>
      </div>

      {probeInfo && (
        <div className={`alert ${probeInfo.allowed ? 'alert-success' : 'alert-danger'}`} role="status">
          {probeInfo.allowed ? <CheckCircleIcon size={18} /> : <AlertCircleIcon size={18} />}
          <div>
            <strong>
              {probeInfo.decision} (HTTP {probeInfo.httpStatus})
            </strong>{' '}
            — Count in window <span className="mono">{probeInfo.details.windowId}</span>:{' '}
            <strong>
              {probeInfo.details.currentCount} / {probeInfo.limit}
            </strong>{' '}
            ({probeInfo.responseTimeMs} ms)
          </div>
        </div>
      )}

      {errorMsg && (
        <div className="alert alert-danger" role="alert">
          <AlertCircleIcon size={18} />
          <span>{errorMsg}</span>
        </div>
      )}

      {loading && !dashboard ? (
        <div className="panel">Loading Fixed Window telemetry...</div>
      ) : (
        <>
          <div className="grid-stats">
            <div className="stat-card">
              <div className="stat-label">Request Limit</div>
              <div className="stat-value">{limit}</div>
              <div className="stat-hint">Max per fixed window</div>
            </div>

            <div className="stat-card">
              <div className="stat-label">Current Request Count</div>
              <div className="stat-value text-royal">{currentCount}</div>
              <div className="stat-hint">Client: {cleanClient}</div>
            </div>

            <div className="stat-card">
              <div className="stat-label">Window Duration</div>
              <div className="stat-value">{(windowDurationMs / 1000).toFixed(1)}s</div>
              <div className="stat-hint">{windowDurationMs} ms</div>
            </div>

            <div className="stat-card">
              <div className="stat-label">Remaining Requests</div>
              <div className={`stat-value ${remaining === 0 ? 'text-danger' : 'text-success'}`}>
                {remaining}
              </div>
              <div className="stat-hint">Before HTTP 429</div>
            </div>

            <div className="stat-card">
              <div className="stat-label">
                <span>Window Resets In</span>
                <ClockIcon size={14} />
              </div>
              <div className="stat-value text-teal">{(msUntilReset / 1000).toFixed(1)}s</div>
              <div className="stat-hint">At {new Date(resetAtMs).toLocaleTimeString()}</div>
            </div>
          </div>

          <div className="split-grid">
            <div className="panel">
              <div className="panel-header">
                <div>
                  <h3 className="panel-title">Window Utilization &amp; Reset Cycle</h3>
                  <p className="panel-subtitle">
                    Counter resets immediately to 0 when the window timer reaches 100%.
                  </p>
                </div>
              </div>

              <div style={{ marginBottom: '1rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.84rem' }}>
                  <span>Quota Used ({cleanClient})</span>
                  <span className="mono">
                    {currentCount} / {limit} ({usagePct}%)
                  </span>
                </div>
                <div className="bar-track" style={{ marginTop: '0.35rem' }}>
                  <div
                    className={`bar-fill ${usagePct >= 100 ? 'danger' : ''}`}
                    style={{ width: `${usagePct}%` }}
                  />
                </div>
              </div>

              <div style={{ marginBottom: '1.15rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.84rem' }}>
                  <span>Current Window Progress</span>
                  <span className="mono">{windowElapsedPct}% elapsed</span>
                </div>
                <div className="bar-track" style={{ marginTop: '0.35rem' }}>
                  <div className="bar-fill teal" style={{ width: `${windowElapsedPct}%` }} />
                </div>
              </div>

              <div className="formula-box">
                windowId = Math.floor(timestampMs / {windowDurationMs}) ={' '}
                <span className="formula-highlight">{currentWindowId}</span>
                <br />
                decision = currentCount ({currentCount}) &lt; limit ({limit}) →{' '}
                <span className="formula-highlight">
                  {currentCount < limit ? 'ALLOW (200)' : 'BLOCK (429)'}
                </span>
              </div>
            </div>

            <div className="panel">
              <div className="panel-header">
                <div>
                  <h3 className="panel-title">Fixed Window Historical Totals</h3>
                  <p className="panel-subtitle">
                    Cumulative traffic recorded under <code>fixed-window</code>.
                  </p>
                </div>
              </div>

              <div className="grid-stats" style={{ marginBottom: '1rem' }}>
                <div className="stat-card">
                  <div className="stat-label">Total Logged</div>
                  <div className="stat-value">{fwSummary.total}</div>
                </div>
                <div className="stat-card">
                  <div className="stat-label">Allowed</div>
                  <div className="stat-value text-success">{fwSummary.allowed}</div>
                </div>
                <div className="stat-card">
                  <div className="stat-label">Blocked</div>
                  <div className="stat-value text-danger">{fwSummary.blocked}</div>
                </div>
              </div>

              <div className="alert alert-info" style={{ marginBottom: 0 }}>
                <AlertCircleIcon size={18} />
                <div style={{ fontSize: '0.84rem' }}>
                  <strong>Boundary Burst Limitation:</strong> Up to <code>{limit}</code> requests
                  near the end of a window plus <code>{limit}</code> requests right after reset
                  admits <strong>{limit * 2} requests</strong> across a single window span.
                </div>
              </div>
            </div>
          </div>
        </>
      )}
    </AdminLayout>
  );
}
