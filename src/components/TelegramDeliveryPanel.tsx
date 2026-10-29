'use client';

import { useEffect, useState } from 'react';
import { RefreshCw, Send } from 'lucide-react';
import type { LocalTelegramConnectionStatus, LocalTelegramPreview, LocalTelegramReceipt } from '@/contracts';
import { errorMessage, getTelegramOutreachDelivery, getTelegramOutreachPreview, getTelegramConfiguration, sendTelegramOutreach, type CustomerAgentTaskView } from '@/lib/api-client';
import { getTelegramSendKey } from '@/lib/client/telegram-send-key';
import { telegramDeliveryCopy } from '@/lib/client/telegram-delivery';

type Props = { customerScope?: string; task: CustomerAgentTaskView; customerName: string; disabled: boolean; onBusyChange: (busy: boolean) => void };

export function TelegramDeliveryPanel({ task, customerScope, customerName, disabled, onBusyChange }: Props) {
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
      if (result.data.customerId === task.customerId && result.data.expectedVersion === task.version) setPreview(result.data);
      else setError('This task changed. Refresh its state to load the current message and controls.');
    }).catch((reason) => { if (active) setError(errorMessage(reason)); });
    return () => { active = false; };
  }, [task.id, task.version, task.customerId, customerScope]);

  async function perform(action: 'connection' | 'send' | 'delivery') {
    if (busy || disabled) return;
    setActiveAction(action); onBusyChange(true); setError(null);
    try {
      if (action === 'connection') {
        const result = await getTelegramConfiguration();
        setConfig(result.data);
        const saved = window.sessionStorage.getItem(receiptKey);
        if (saved) setReceipt((await getTelegramOutreachDelivery(task.id, saved, customerScope)).data);
      } else if (action === 'send') {
        if (!config?.configured || !config.enabled || receipt || !preview) return;
        const key = getTelegramSendKey(window.sessionStorage, task);
        const result = await sendTelegramOutreach(task.id, task.version, key, customerScope);
        if (result.data.customerId !== task.customerId || result.data.taskId !== task.id) throw new Error('The delivery receipt does not match this customer task.');
        setReceipt(result.data);
        window.sessionStorage.setItem(receiptKey, result.data.id);
      } else if (receipt) {
        setReceipt((await getTelegramOutreachDelivery(task.id, receipt.id, customerScope)).data);
      }
    } catch (reason) { setError(errorMessage(reason)); }
    finally { setActiveAction(null); onBusyChange(false); }
  }

  const copy = receipt ? telegramDeliveryCopy(receipt.status) : null;
  const target = receipt?.recipientMasked ?? config?.recipientMasked;

  return <section className="panel telegram-panel">
    <div className="panel-heading"><div><div className="eyebrow">TELEGRAM</div><h3>Send {customerName}'s message</h3></div><button className="button button-secondary" type="button" disabled={busy || disabled} onClick={() => void perform('connection')}><RefreshCw size={14} />{activeAction === 'connection' ? 'Checking…' : 'Check connection'}</button></div>
    <p>{target ? 'Connected chat: ' + target + '. ' : ''}Preview the message and task controls before sending.</p>
    {preview ? <><div className="outreach-message"><p>{preview.message}</p></div>{preview.buttons.length > 0 && <div className="telegram-button-preview" aria-label="Telegram task button preview">{preview.buttons.map((button) => <span key={button.sourceComponentId} className="tag">{button.label}</span>)}</div>}</> : <p role="status">Loading the server's message preview…</p>}
    {config && <p className="telegram-connection-state">{config.configured && config.enabled ? 'Telegram bot connected.' : !config.enabled ? 'Telegram sending is not enabled.' : 'Telegram bot needs configuration.'}</p>}
    {!config && <p>Check the connection before sending.</p>}
    {config && !config.configured && config.missing.length > 0 && <p>Missing: {config.missing.join(', ')}.</p>}
    <div className="launch-row"><button className="button button-primary" type="button" disabled={disabled || busy || !config?.configured || !config.enabled || Boolean(receipt) || !preview} onClick={() => void perform('send')}><Send size={14} />{activeAction === 'send' ? 'Sending…' : receipt ? 'Send request recorded' : 'Send to Telegram for ' + customerName}</button>
      {receipt && <button className="button button-secondary" type="button" disabled={busy || disabled} onClick={() => void perform('delivery')}>{activeAction === 'delivery' ? 'Checking status…' : 'Check status'}</button>}
    </div>
    {error && <div className="error-banner" role="alert">{error}</div>}
    {receipt && copy && <div className={'telegram-receipt ' + receipt.status} role="status"><strong>{copy.label}</strong><p>{copy.detail}</p><div className="workflow-ids"><span>Receipt <code>{receipt.id}</code></span><span>Updated {new Date(receipt.updatedAt).toLocaleString()}</span></div>{receipt.errorCode && <p>Provider error: {receipt.errorCode}</p>}</div>}
  </section>;
}
