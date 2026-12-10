import React, { useMemo, useState } from 'react';
import ProductCard from '../components/ProductCard';

export default function ProductsPage({
  products,
  clientId,
  onClientIdChange,
  onBuyNow,
  buyingProductId,
  lastPurchaseResult,
}) {
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [searchTerm, setSearchTerm] = useState('');

  const categories = useMemo(() => {
    const unique = Array.from(new Set(products.map((p) => p.category)));
    return ['All', ...unique];
  }, [products]);

  const filteredProducts = useMemo(() => {
    return products.filter((p) => {
      const matchesCategory = selectedCategory === 'All' || p.category === selectedCategory;
      const q = searchTerm.trim().toLowerCase();
      const matchesSearch =
        !q || p.name.toLowerCase().includes(q) || p.description.toLowerCase().includes(q);
      return matchesCategory && matchesSearch;
    });
  }, [products, selectedCategory, searchTerm]);

  return (
    <div>
      <div className="panel">
        <h2 style={{ marginBottom: '0.4rem' }}>Flash Sale Product Catalog</h2>
        <p style={{ marginTop: 0, color: 'var(--muted)' }}>
          Filter deals by category or name. Every Buy Now action invokes the real{' '}
          <code>POST /api/purchase</code> endpoint.
        </p>

        <div className="form-grid" style={{ marginTop: '0.9rem' }}>
          <div className="field">
            <label htmlFor="prod-search">Search Products</label>
            <input
              id="prod-search"
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search headphones, SSD, charger..."
            />
          </div>

          <div className="field">
            <label htmlFor="prod-category">Category Filter</label>
            <select
              id="prod-category"
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value)}
            >
              {categories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label htmlFor="prod-client">Customer Client ID</label>
            <input
              id="prod-client"
              type="text"
              value={clientId}
              onChange={(e) => onClientIdChange(e.target.value)}
            />
          </div>
        </div>
      </div>

      {lastPurchaseResult && (
        <div className={`alert ${lastPurchaseResult.allowed ? 'alert-success' : 'alert-danger'}`}>
          <strong>
            {lastPurchaseResult.allowed ? 'HTTP 200' : 'HTTP 429'}: {lastPurchaseResult.message}
          </strong>{' '}
          ({lastPurchaseResult.product?.name} • Remaining: {lastPurchaseResult.remaining})
        </div>
      )}

      {filteredProducts.length === 0 ? (
        <div className="panel">No products match your filter criteria.</div>
      ) : (
        <div className="grid-products">
          {filteredProducts.map((product) => (
            <ProductCard
              key={product.id}
              product={product}
              onBuyNow={onBuyNow}
              isBuying={buyingProductId === product.id}
            />
          ))}
        </div>
      )}
    </div>
  );
}
