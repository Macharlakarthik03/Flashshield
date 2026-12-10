import React from 'react';
import ProductCard from '../components/ProductCard';

export default function HomePage({
  products,
  clientId,
  onClientIdChange,
  activeConfig,
  onBuyNow,
  buyingProductId,
  lastPurchaseResult,
  errorBanner,
  onNavigate,
}) {
  return (
    <div>
      <section className="hero-banner">
        <div>
          <span className="hero-tag">SNIST Y24 Phase-2 • ApiRateManager</span>
          <h1>FlashShield Flash Sale Protection</h1>
          <p>
            Real-time purchase traffic protection powered by Fixed Window Counter, Sliding Window
            Counter, and Token Bucket rate-limiting algorithms. Every Buy Now click sends a live
            HTTP request to the Express API.
          </p>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', minWidth: '230px' }}>
          <div className="stat-card" style={{ margin: 0 }}>
            <div className="stat-label">Active Shield Policy</div>
            <div style={{ fontWeight: 700, fontSize: '1.05rem', marginTop: '0.25rem' }}>
              {activeConfig ? activeConfig.algorithm : 'Loading...'}
            </div>
            <div style={{ fontSize: '0.82rem', color: 'var(--muted)' }}>
              {activeConfig
                ? `Limit: ${activeConfig.limit} req / ${activeConfig.windowMs / 1000}s`
                : 'Connecting to backend'}
            </div>
          </div>
          <button type="button" className="btn btn-secondary" onClick={() => onNavigate('simulator')}>
            Open Burst Simulator
          </button>
        </div>
      </section>

      <div className="client-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
          <label htmlFor="home-client-id" style={{ fontWeight: 600, fontSize: '0.9rem' }}>
            Simulated Customer Client ID:
          </label>
          <input
            id="home-client-id"
            type="text"
            value={clientId}
            onChange={(e) => onClientIdChange(e.target.value)}
            style={{
              background: '#0f172a',
              border: '1px solid var(--border)',
              color: 'var(--text)',
              padding: '0.45rem 0.7rem',
              borderRadius: '8px',
            }}
            placeholder="e.g. shopper-1"
          />
          <span style={{ fontSize: '0.82rem', color: 'var(--muted)' }}>
            Rate limits are tracked independently per Client ID.
          </span>
        </div>
        <button type="button" className="btn btn-secondary" onClick={() => onNavigate('admin')}>
          Configure Algorithm
        </button>
      </div>

      {errorBanner && <div className="alert alert-danger">{errorBanner}</div>}

      {lastPurchaseResult && (
        <div className={`alert ${lastPurchaseResult.allowed ? 'alert-success' : 'alert-danger'}`}>
          <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
            <strong>
              {lastPurchaseResult.allowed ? 'ACCEPTED (HTTP 200)' : 'RATE LIMITED (HTTP 429)'}:{' '}
              {lastPurchaseResult.message}
            </strong>
            <span>
              {lastPurchaseResult.requestId} • {lastPurchaseResult.responseTimeMs} ms
            </span>
          </div>
          <div style={{ fontSize: '0.84rem', marginTop: '0.35rem', opacity: 0.9 }}>
            Product: {lastPurchaseResult.product?.name} | Algorithm: {lastPurchaseResult.algorithm} |
            Remaining quota: {lastPurchaseResult.remaining}
            {!lastPurchaseResult.allowed && lastPurchaseResult.retryAfterMs > 0
              ? ` | Retry after ~${Math.ceil(lastPurchaseResult.retryAfterMs / 1000)}s`
              : ''}
            {lastPurchaseResult.allowed
              ? ' | Note: Accepted into processing queue (inventory checkout occurs asynchronously).'
              : ''}
          </div>
        </div>
      )}

      <div className="grid-products">
        {products.map((product) => (
          <ProductCard
            key={product.id}
            product={product}
            onBuyNow={onBuyNow}
            isBuying={buyingProductId === product.id}
          />
        ))}
      </div>
    </div>
  );
}
