import React, { useEffect, useMemo, useState } from 'react';
import AdminLayout from '../components/AdminLayout';
import {
  AlertCircleIcon,
  CheckCircleIcon,
  DropletIcon,
  RefreshIcon,
  ZapIcon,
} from '../components/Icons';
import {
  extractApiError,
  fetchDashboard,
  fetchLogs,
  sendPurchaseRequest,
} from '../services/api';

export default function TokenBucketPage({
  defaultClientId,
  activeConfig,
  onDataChanged,
  activePage,
  onNavigate,
}) {
  const [clientId, setClientId] = useState(defaultClientId || 'shopper-1');
  const [dashboard, setDashboard] = useState(null);
  const [tbLogs, setTbLogs] = useState([]);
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
        fetchLogs({ algorithm: 'token-bucket', sort: 'newest' }),
      ]);
      setDashboard(dashData);
      setTbLogs(logsData.logs || []);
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
        algorithm: 'token-bucket',
      });
      setProbeInfo(res);
      await loadData();
      if (onDataChanged) onDataChanged();
    } catch (err) {
      setErrorMsg(extractApiError(err).message);
    }
  }

  const config = dashboard?.config || activeConfig || {
    limit: 5,
    windowMs: 10000,
    refillRatePerSec: 0.5,
  };
  const capacity = config.limit || 5;
  const refillRatePerSec = config.refillRatePerSec || capacity / ((config.windowMs || 10000) / 1000);
  const cleanClient = clientId.trim() || 'shopper-1';

  const latestClientLog = useMemo(() => {
    return tbLogs.find((l) => l.clientId === cleanClient) || null;
  }, [tbLogs, cleanClient]);

  // Compute live lazy-refill token estimate grounded in backend's lastRefillMs and tokensAvailable
  const availableTokens = useMemo(() => {
    if (!latestClientLog || !latestClientLog.details) {
      return capacity;
    }
    const d = latestClientLog.details;
    const baseTokens = Number(d.tokensAvailable ?? capacity);
    const lastRefill = Number(d.lastRefillMs ?? latestClientLog.timestampMs ?? nowMs);
    const elapsedSec = Math.max(0, (nowMs - lastRefill) / 1000);
    const refilled = elapsedSec * Number(d.refillRatePerSec ?? refillRatePerSec);
    return Number(Math.min(d.capacity ?? capacity, baseTokens + refilled).toFixed(2));
  }, [latestClientLog, nowMs, capacity, refillRatePerSec]);

  const fillPct = Math.min(100, Math.round((availableTokens / capacity) * 100));
  const wholeTokens = Math.floor(availableTokens);

  const tbSummary = dashboard?.algorithmBreakdown?.find((a) => a.algorithm === 'token-bucket') || {
    total: 0,
    allowed: 0,
    blocked: 0,
  };

  const slotCount = Math.min(capacity, 20);

  return (
    <AdminLayout
      activePage={activePage}
      onNavigate={onNavigate}
      activeAlgorithm={config.algorithm}
    >
      <div className="section-heading" style={{ marginTop: 0 }}>
        <div>
          <h2>Token Bucket Dashboard</h2>
          <p>
            Lazy-refill bucket model: bursts up to capacity while refilling continuously at{' '}
            <span className="mono">{refillRatePerSec} tokens/sec</span> without background timers.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button type="button" className="btn btn-secondary" onClick={loadData}>
            <RefreshIcon size={15} />
            <span>Refresh</span>
          </button>
          <button type="button" className="btn btn-primary" onClick={handleProbe}>
            <ZapIcon size={15} />
            <span>Send 1 Token-Bucket Request</span>
          </button>
        </div>
      </div>

      <div className="panel">
        <div className="form-grid">
          <div className="field">
            <label htmlFor="tb-client">Inspect / Test Client ID</label>
            <input
              id="tb-client"
              type="text"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
            />
          </div>
          <div className="field">
            <label>Last Backend Refill Timestamp</label>
            <input
              type="text"
              className="mono"
              value={
                latestClientLog
                  ? new Date(latestClientLog.timestamp).toLocaleTimeString()
                  : 'Full bucket (no requests yet)'
              }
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
            — Tokens remaining: <strong>{probeInfo.details.tokensAvailable}</strong> /{' '}
            {probeInfo.details.capacity} (refilled +{probeInfo.details.refilledTokens} over{' '}
            {probeInfo.details.elapsedMs} ms)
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
        <div className="panel">Loading Token Bucket telemetry...</div>
      ) : (
        <>
          <div className="grid-stats">
            <div className="stat-card">
              <div className="stat-label">Bucket Capacity</div>
              <div className="stat-value">{capacity}</div>
              <div className="stat-hint">Maximum stored tokens</div>
            </div>

            <div className="stat-card">
              <div className="stat-label">
                <span>Available Tokens</span>
                <DropletIcon size={14} />
              </div>
              <div className={`stat-value ${wholeTokens >= 1 ? 'text-teal' : 'text-danger'}`}>
                {availableTokens}
              </div>
              <div className="stat-hint">Client: {cleanClient}</div>
            </div>

            <div className="stat-card">
              <div className="stat-label">Refill Rate</div>
              <div className="stat-value text-royal">{refillRatePerSec}/s</div>
              <div className="stat-hint">1 token every {(1 / refillRatePerSec).toFixed(2)}s</div>
            </div>

            <div className="stat-card">
              <div className="stat-label">Allowed Requests</div>
              <div className="stat-value text-success">{tbSummary.allowed}</div>
              <div className="stat-hint">Across all clients</div>
            </div>

            <div className="stat-card">
              <div className="stat-label">Blocked Requests</div>
              <div className="stat-value text-danger">{tbSummary.blocked}</div>
              <div className="stat-hint">Insufficient token (&lt; 1)</div>
            </div>
          </div>

          <div className="panel">
            <div className="panel-header">
              <div>
                <h3 className="panel-title">Bucket Level &amp; Lazy Refill Telemetry</h3>
                <p className="panel-subtitle">
                  Each admitted request consumes 1 token. Tokens regenerate proportionally with
                  elapsed time.
                </p>
              </div>
              <span className={`badge ${wholeTokens >= 1 ? 'badge-allow' : 'badge-block'}`}>
                {wholeTokens >= 1 ? 'Tokens Ready (ALLOW)' : 'Bucket Empty (BLOCK)'}
              </span>
            </div>

            <div style={{ marginBottom: '1rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.84rem' }}>
                <span>Bucket Fill Level</span>
                <span className="mono">
                  {availableTokens} / {capacity} tokens ({fillPct}%)
                </span>
              </div>
              <div className="bar-track" style={{ marginTop: '0.35rem' }}>
                <div
                  className={`bar-fill ${wholeTokens < 1 ? 'danger' : 'teal'}`}
                  style={{ width: `${fillPct}%` }}
                />
              </div>

              <div className="token-slots" aria-label="Token slots">
                {Array.from({ length: slotCount }, (_, idx) => {
                  const filled = idx < wholeTokens;
                  return (
                    <div key={idx} className={`token-slot ${filled ? 'filled' : ''}`}>
                      {idx + 1}
                    </div>
                  );
                })}
                {capacity > slotCount && (
                  <span style={{ alignSelf: 'center', fontSize: '0.82rem', color: 'var(--muted)' }}>
                    +{capacity - slotCount} more
                  </span>
                )}
              </div>
            </div>

            <div className="formula-box">
              refilled = ((nowMs - lastRefillMs) / 1000) × {refillRatePerSec}
              <br />
              availableTokens = min({capacity}, lastTokens + refilled) ={' '}
              <span className="formula-highlight">{availableTokens}</span>
              <br />
              decision = availableTokens &gt;= 1 ?{' '}
              <span className="formula-highlight">
                {wholeTokens >= 1 ? 'ALLOW (consume 1 token)' : 'BLOCK (429)'}
              </span>
            </div>
          </div>
        </>
      )}
    </AdminLayout>
  );
}
