import React from 'react';

const NAV_ITEMS = [
  { id: 'home', label: 'Flash Sale Home' },
  { id: 'products', label: 'Products' },
  { id: 'simulator', label: 'Request Simulator' },
  { id: 'admin', label: 'Admin Dashboard' },
  { id: 'sliding-window', label: 'Sliding Window Live' },
  { id: 'logs', label: 'Request Logs' },
  { id: 'comparison', label: 'Algorithm Comparison' },
];

export default function Navbar({ activePage, onNavigate, backendOnline, activeConfig }) {
  return (
    <header className="navbar">
      <div className="navbar-inner">
        <div className="brand">
          <span className="brand-badge">FS</span>
          <span>FlashShield</span>
        </div>

        <nav className="nav-links" aria-label="Main navigation">
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`nav-btn ${activePage === item.id ? 'active' : ''}`}
              onClick={() => onNavigate(item.id)}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
          {activeConfig && (
            <span className="status-pill">
              {activeConfig.algorithm} ({activeConfig.limit}/{activeConfig.windowMs / 1000}s)
            </span>
          )}
          <span className={`status-pill ${backendOnline ? 'online' : 'offline'}`}>
            {backendOnline ? 'API Connected' : 'API Offline'}
          </span>
        </div>
      </div>
    </header>
  );
}
