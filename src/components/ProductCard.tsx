'use client';

import { useState } from 'react';
import { ArrowRight, Bookmark, CircleHelp, ShoppingBag } from 'lucide-react';
import type { Product } from '@/contracts';

type ProductCardProps = {
  product: Product;
  reason: string;
  onBuy: () => void;
  buyDisabledReason?: string;
  onFindAlternative: () => void;
};

export function ProductCard({ product, reason, onBuy, buyDisabledReason, onFindAlternative }: ProductCardProps) {
  const [saved, setSaved] = useState(false);
  const [showReason, setShowReason] = useState(false);

  return (
    <article className="product-card" id={'product-' + product.id}>
      <div className="product-image">
        <span>{product.category}</span>
        {product.isSale && <span className="product-sale">On sale</span>}
        <div className="product-shape" aria-hidden="true" />
      </div>
      <div className="product-detail">
        <strong>{product.name}</strong>
        <span>{'$' + (product.priceCents / 100).toFixed(2)} · {product.color}</span>
        <small>Listed in the local catalog</small>
      </div>
      <div className="product-actions">
        <button
          className="button button-primary"
          type="button"
          onClick={onBuy}
          disabled={Boolean(buyDisabledReason)}
          title={buyDisabledReason}
        >
          <ShoppingBag size={15} /> Approve simulated buy
        </button>
        {buyDisabledReason && <small className="muted-small">{buyDisabledReason}</small>}
        <div className="product-action-row">
          <button className="button button-tertiary" type="button" onClick={() => setSaved((value) => !value)} aria-pressed={saved}>
            <Bookmark size={14} /> {saved ? 'Saved' : 'Save'}
          </button>
          <button className="button button-tertiary" type="button" onClick={onFindAlternative}>
            <ArrowRight size={14} /> Find alternative
          </button>
          <button className="button button-tertiary" type="button" onClick={() => setShowReason((value) => !value)} aria-expanded={showReason} aria-controls={'why-' + product.id}>
            <CircleHelp size={14} /> Why this
          </button>
        </div>
        {saved && <small className="muted-small" role="status">Saved in this page for this browser session; not sent to the server.</small>}
        {showReason && <p className="recommendation-reason" id={'why-' + product.id}>{reason}</p>}
      </div>
    </article>
  );
}
