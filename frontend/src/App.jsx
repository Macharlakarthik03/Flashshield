import React, { useEffect, useState } from 'react';
import Navbar from './components/Navbar';
import HomePage from './pages/HomePage';
import ProductsPage from './pages/ProductsPage';
import SimulatorPage from './pages/SimulatorPage';
import AdminDashboardPage from './pages/AdminDashboardPage';
import SlidingWindowPage from './pages/SlidingWindowPage';
import LogsPage from './pages/LogsPage';
import ComparisonPage from './pages/ComparisonPage';
import {
  extractApiError,
  fetchConfig,
  fetchHealth,
  fetchProducts,
  sendPurchaseRequest,
} from './services/api';

export default function App() {
  const [activePage, setActivePage] = useState('home');
  const [products, setProducts] = useState([]);
  const [activeConfig, setActiveConfig] = useState(null);
  const [backendOnline, setBackendOnline] = useState(false);
  const [clientId, setClientId] = useState('shopper-1');
  const [buyingProductId, setBuyingProductId] = useState(null);
  const [lastPurchaseResult, setLastPurchaseResult] = useState(null);
  const [errorBanner, setErrorBanner] = useState('');

  async function refreshCoreData() {
    try {
      const [, productList, config] = await Promise.all([
        fetchHealth(),
        fetchProducts(),
        fetchConfig(),
      ]);
      setBackendOnline(true);
      setProducts(productList);
      setActiveConfig(config);
      setErrorBanner('');
    } catch (err) {
      setBackendOnline(false);
      setErrorBanner(extractApiError(err).message);
    }
  }

  useEffect(() => {
    refreshCoreData();
  }, []);

  async function handleBuyNow(product) {
    const cleanClient = clientId.trim();
    if (!cleanClient) {
      setErrorBanner('Please enter a non-empty Client ID before clicking Buy Now.');
      return;
    }

    setBuyingProductId(product.id);
    setErrorBanner('');
    try {
      const outcome = await sendPurchaseRequest({
        clientId: cleanClient,
        productId: product.id,
      });
      setLastPurchaseResult(outcome);
      await refreshCoreData();
    } catch (err) {
      setErrorBanner(extractApiError(err).message);
    } finally {
      setBuyingProductId(null);
    }
  }

  return (
    <div className="app-shell">
      <Navbar
        activePage={activePage}
        onNavigate={setActivePage}
        backendOnline={backendOnline}
        activeConfig={activeConfig}
      />

      <main className="main-content">
        {activePage === 'home' && (
          <HomePage
            products={products}
            clientId={clientId}
            onClientIdChange={setClientId}
            activeConfig={activeConfig}
            onBuyNow={handleBuyNow}
            buyingProductId={buyingProductId}
            lastPurchaseResult={lastPurchaseResult}
            errorBanner={errorBanner}
            onNavigate={setActivePage}
          />
        )}

        {activePage === 'products' && (
          <ProductsPage
            products={products}
            clientId={clientId}
            onClientIdChange={setClientId}
            onBuyNow={handleBuyNow}
            buyingProductId={buyingProductId}
            lastPurchaseResult={lastPurchaseResult}
          />
        )}

        {activePage === 'simulator' && (
          <SimulatorPage
            products={products}
            activeConfig={activeConfig}
            onDataChanged={refreshCoreData}
          />
        )}

        {activePage === 'admin' && <AdminDashboardPage onDataChanged={refreshCoreData} />}

        {activePage === 'sliding-window' && (
          <SlidingWindowPage defaultClientId={clientId} onDataChanged={refreshCoreData} />
        )}

        {activePage === 'logs' && <LogsPage />}

        {activePage === 'comparison' && <ComparisonPage />}
      </main>

      <footer className="footer">
        FlashShield — SNIST Y24 Phase-2 ApiRateManager • Fixed Window, Sliding Window &amp; Token
        Bucket Rate Limiting
      </footer>
    </div>
  );
}
