import React from 'react';

export default function ProductCard({ product, onBuyNow, isBuying }) {
  return (
    <article className="product-card">
      <div className="product-img-wrap">
        <span className="discount-badge">{product.discountPercent}% OFF</span>
        <span className="deal-badge">{product.badge}</span>
        <img src={product.image} alt={product.name} />
      </div>

      <div className="product-body">
        <span className="product-category">{product.category}</span>
        <h3 className="product-title">{product.name}</h3>
        <p className="product-desc">{product.description}</p>

        <div className="price-row">
          <span className="flash-price">₹{product.flashPrice.toLocaleString('en-IN')}</span>
          <span className="orig-price">₹{product.originalPrice.toLocaleString('en-IN')}</span>
        </div>

        <div className="stock-row">
          <span>Demo Stock: {product.stockAvailable} units</span>
          <span>Queued Requests: {product.acceptedOrders || 0}</span>
        </div>

        <button
          type="button"
          className="btn btn-primary"
          onClick={() => onBuyNow(product)}
          disabled={isBuying}
        >
          {isBuying ? 'Checking Rate Limit...' : 'Buy Now'}
        </button>
      </div>
    </article>
  );
}
