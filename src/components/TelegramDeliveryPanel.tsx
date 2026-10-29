'use client';

import { useEffect, useRef, useState } from 'react';
import { RefreshCw, Send } from 'lucide-react';
import type { LocalTelegramConnectionStatus, LocalTelegramPreview, LocalTelegramReceipt } from '@/contracts';
import { errorMessage, getTelegramOutreachDelivery, getTelegramOutreachPreview, getTelegramConfiguration, sendTelegramOutreach, type CustomerAgentTaskView } from '@/lib/api-client';
import { getTelegramSendKey } from '@/lib/client/telegram-send-key';
import { safeTelegramImage, telegramCardRows, verifyTelegramPreview } from '@/lib/client/telegram-preview';
import styles from './TelegramDeliveryPanel.module.css';
import { telegramDeliveryCopy } from '@/lib/client/telegram-delivery';

type Props = { sessionScope?: string; customerScope?: string; task: CustomerAgentTaskView; customerName: string; disabled: boolean; onBusyChange: (busy: boolean) => void };

export function TelegramDeliveryPanel(props: Props) {
  return <TelegramDeliverySession key={JSON.stringify([props.sessionScope, props.customerScope, props.task.customerId, props.task.id, props.task.version])} {...props} />;
}
function TelegramDeliverySession({ task, customerScope, customerName, disabled, onBusyChange }: Props) {
  const alive = useRef(true);
  const busyRef = useRef(false);
  const busyCallback = useRef(onBusyChange); busyCallback.current = onBusyChange;
  useEffect(() => { alive.current = true; return () => { alive.current = false; if (busyRef.current) busyCallback.current(false); }; }, []);
  const [config, setConfig] = useState<LocalTelegramConnectionStatus | null>(null);
  const [receipt, setReceipt] = useState<LocalTelegramReceipt | null>(null);
  const [preview, setPreview] = useState<LocalTelegramPreview | null>(null);
  const [activeAction, setActiveAction] = useState<'connection' | 'send' | 'delivery' | null>(null);
  const busy = activeAction !== null;
  const [error, setError] = useState<string | null>(null);
  const receiptKey = 'ambassadors.telegramReceipt.' + task.customerId + '.' + task.id + '.v' + task.version;

  useEffect(() => {
    let active = true;
    getTelegramOutreachPreview(task.id, customerScope).then((result) => {
      if (!active) return;
      setPreview(verifyTelegramPreview(result.data, task));
    }).catch((reason) => { if (active) setError(errorMessage(reason)); });
    return () => { active = false; };
  }, [task.id, task.version, task.customerId, customerScope]);

  async function perform(action: 'connection' | 'send' | 'delivery') {
    if (busyRef.current || disabled) return;
    busyRef.current = true; setActiveAction(action); onBusyChange(true); setError(null);
    try {
      if (action === 'connection') {
        const result = await getTelegramConfiguration();
        if (!alive.current) return;
        setConfig(result.data);
        const saved = window.sessionStorage.getItem(receiptKey);
        if (saved) { const savedReceipt = (await getTelegramOutreachDelivery(task.id, saved, customerScope)).data; if (alive.current) setReceipt(verifyReceipt(savedReceipt)); }
      } else if (action === 'send') {
        if (!config?.configured || !config.enabled || receipt || !preview) return;
        const key = getTelegramSendKey(window.sessionStorage, task);
        const result = await sendTelegramOutreach(task.id, task.version, key, customerScope);
        if (!alive.current) return;
        setReceipt(verifyReceipt(result.data));
        window.sessionStorage.setItem(receiptKey, result.data.id);
      } else if (receipt) {
        const updated = (await getTelegramOutreachDelivery(task.id, receipt.id, customerScope)).data; if (alive.current) setReceipt(verifyReceipt(updated));
      }
    } catch (reason) { if (alive.current) setError(errorMessage(reason)); }
    finally { if (alive.current) { busyRef.current = false; setActiveAction(null); onBusyChange(false); } }
  }

  function verifyReceipt(value: LocalTelegramReceipt) {
    if (value.customerId !== task.customerId || value.taskId !== task.id || value.taskVersion !== task.version) throw new Error('The delivery receipt does not match this customer task.');
    return value;
  }
  const copy = receipt ? telegramDeliveryCopy(receipt.status) : null;
  const target = receipt?.recipientMasked ?? config?.recipientMasked;

  return <section className="panel telegram-panel">
    <div className="panel-heading"><div><div className="eyebrow">TELEGRAM</div><h3>Send {customerName}'s message</h3></div><button className="button button-secondary" type="button" disabled={busy || disabled} onClick={() => void perform('connection')}><RefreshCw size={14} />{activeAction === 'connection' ? 'Checking…' : 'Check connection'}</button></div>
    <p>{target ? 'Connected chat: ' + target + '. ' : ''}Preview the message and task controls before sending.</p>
    {preview ? <><div className="outreach-message"><p>{preview.message}</p></div>{preview.buttons.length > 0 && <div className="telegram-button-preview" aria-label="Telegram task button preview">{preview.buttons.map((button) => <span key={button.sourceComponentId} className="tag">{button.label}</span>)}</div>}</> : <p role="status">{error ? 'A verified message preview is unavailable.' : 'Loading the message preview…'}</p>}
    {preview?.productCards && preview.productCards.length > 0 && <><div className={styles.cards} aria-label="Telegram product card preview">{preview.productCards.map((card) => <article className={styles.card} key={card.productId}>{safeTelegramImage(card.imageUrl) && <img src={card.imageUrl} alt={card.imageAlt} />}<div className={styles.content}><h4>{card.productName}</h4><span className={styles.price}>{new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(card.priceCents / 100)}</span><p>{card.rationale}</p>{card.feedbackValue && <p>Saved choice: {card.feedbackValue === 'more_like_this' ? 'More like this' : 'Not for me'}</p>}<div className={styles.rows}>{telegramCardRows(card).map((row, index) => <div className={styles.row} key={index}>{row.map((button) => <span className={styles.chip} key={button.sourceComponentId}>{button.label}</span>)}</div>)}</div></div></article>)}</div><p className={styles.note}>Card preview · Customers use these controls in Telegram. Choose this records interest; purchasing requires a separate confirmation.</p></>}
    {config && <p className="telegram-connection-state">{config.configured && config.enabled ? 'Telegram bot connected.' : !config.enabled ? 'Telegram sending is not enabled.' : 'Telegram bot needs configuration.'}</p>}
    {!config && <p>Check the connection before sending.</p>}
    {config && !config.configured && config.missing.length > 0 && <p>Missing: {config.missing.join(', ')}.</p>}
    <div className="launch-row"><button className="button button-primary" type="button" disabled={disabled || busy || !config?.configured || !config.enabled || Boolean(receipt) || !preview} onClick={() => void perform('send')}><Send size={14} />{activeAction === 'send' ? 'Sending…' : receipt ? 'Send request recorded' : 'Send to Telegram for ' + customerName}</button>
      {receipt && <button className="button button-secondary" type="button" disabled={busy || disabled} onClick={() => void perform('delivery')}>{activeAction === 'delivery' ? 'Checking status…' : 'Check status'}</button>}
    </div>
    {error && <div className="error-banner" role="alert">{error}</div>}
    {receipt && copy && <div className={'telegram-receipt ' + receipt.status} role="status"><strong>{copy.label}</strong><p>{copy.detail}</p><div className="workflow-ids"><span>Receipt <code>{receipt.id}</code></span><span>Updated {Number.isNaN(Date.parse(receipt.updatedAt)) ? 'Time not reported' : new Date(receipt.updatedAt).toLocaleString()}</span></div>{receipt.errorCode && <p>Provider error: {receipt.errorCode}</p>}</div>}
  </section>;
}
