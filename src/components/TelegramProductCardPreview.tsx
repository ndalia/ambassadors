'use client';

import type { LocalTelegramPreview } from '../contracts';
import { safeTelegramImage, telegramCardRows } from '../lib/client/telegram-preview';
import styles from './TelegramDeliveryPanel.module.css';

export function TelegramProductCardPreview({ preview }: { preview: LocalTelegramPreview }) {
  return <>{preview?.productCards && preview.productCards.length > 0 && <><div className={styles.cards} aria-label="Telegram product card preview">{preview.productCards.map((card) => <article className={styles.card} key={card.productId}>{safeTelegramImage(card.imageUrl) && <img src={card.imageUrl} alt={card.imageAlt} />}<div className={styles.content}><h4>{card.productName}</h4><span className={styles.price}>{new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(card.priceCents / 100)}</span><p>{card.rationale}</p>{card.feedbackValue && <p>Saved choice: {card.feedbackValue === 'more_like_this' ? 'More like this' : 'Not for me'}</p>}<div className={styles.rows}>{telegramCardRows(card).map((row, index) => <div className={styles.row} key={index}>{row.map((button) => <span className={styles.chip} key={button.sourceComponentId}>{button.label}</span>)}</div>)}</div></div></article>)}</div><p className={styles.note}>Card preview · Customers use these controls in Telegram. Choose this records interest; purchasing requires a separate confirmation.</p></>}</>;
}
