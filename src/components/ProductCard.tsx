'use client';

import { useState, type CSSProperties } from 'react';
import { ArrowRight, Bookmark, CircleHelp, ShoppingBag } from 'lucide-react';
import { garmentShape, productSwatch } from '../lib/client/product-visual';
import { productVisuals } from '@/fixtures/product-visuals';
import type { Product } from '@/contracts';

type ProductCardProps = {
  product: Product;
  reason: string;
  rank?: number;
  onBuy: () => void;
  buyDisabledReason?: string;
  /** Show the disabled reason under the button. Page-wide reasons are shown once by the page instead. */
  showDisabledReason?: boolean;
  onFindAlternative: () => void;
};

export function ProductCard({ product, reason, rank, onBuy, buyDisabledReason, showDisabledReason = true, onFindAlternative }: ProductCardProps) {
  const [saved, setSaved] = useState(false);
  const [showReason, setShowReason] = useState(false);
  const [from, to] = productSwatch(product.color);
  const swatch = { '--swatch-from': from, '--swatch-to': to } as CSSProperties;

  return (
    <article className="product-card" id={'product-' + product.id} aria-labelledby={'product-name-' + product.id}>
      <div className="product-image" style={swatch}>
        <span>{product.category}</span>
        {product.isSale && <span className="product-sale">On sale</span>}
        {product.beauty ? productVisuals[product.id]?.imageUrl && <img className="beauty-product-photo" src={productVisuals[product.id].imageUrl} alt={productVisuals[product.id].imageAlt} /> : <div className={'product-shape product-shape-' + garmentShape(product.category)} aria-hidden="true" />}
        {rank !== undefined && <span className="product-rank" aria-label={'Rank ' + rank}>#{rank}</span>}
      </div>
      <div className="product-detail">
        <strong id={'product-name-' + product.id}>{product.name}</strong>
        <div className="product-meta">
          <span className="product-price">{'$' + (product.priceCents / 100).toFixed(2)}</span>
          <span className="product-color">{product.beauty ? product.beauty.routineStep : <><i style={{ background: from }} aria-hidden="true" />{product.color}</>}</span>
        </div>
        <div className="product-tags">{product.tags.map((tag) => <span key={tag}>{tag}</span>)}</div>
      </div>
      <div className="product-actions">
        <button
          className="button button-primary"
          type="button"
          onClick={onBuy}
          disabled={Boolean(buyDisabledReason)}
          aria-describedby={buyDisabledReason && showDisabledReason ? 'buy-reason-' + product.id : undefined}
        >
          <ShoppingBag size={15} aria-hidden="true" /> Approve simulated buy
        </button>
        {buyDisabledReason && showDisabledReason && <small className="muted-small" id={'buy-reason-' + product.id}>{buyDisabledReason}</small>}
        <div className="product-action-row">
          <button className="button button-tertiary" type="button" onClick={() => setSaved((value) => !value)} aria-pressed={saved}>
            <Bookmark size={14} aria-hidden="true" /> {saved ? 'Saved' : 'Save'}
          </button>
          <button className="button button-tertiary" type="button" onClick={onFindAlternative}>
            <ArrowRight size={14} aria-hidden="true" /> Find alternative
          </button>
          <button className="button button-tertiary" type="button" onClick={() => setShowReason((value) => !value)} aria-expanded={showReason} aria-controls={'why-' + product.id}>
            <CircleHelp size={14} aria-hidden="true" /> Why this
          </button>
        </div>
        {saved && <small className="muted-small" role="status">Saved in this page for this browser session; not sent to the server.</small>}
        {showReason && <p className="recommendation-reason" id={'why-' + product.id}>{reason}</p>}
      </div>
    </article>
  );
}
