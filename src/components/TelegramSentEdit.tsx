'use client';

import { useEffect, useState } from 'react';
import type { LocalTelegramPreview, TelegramFeedbackRefreshCommand } from '../contracts';
import { errorMessage, getCustomerAgentTask, getCustomerBrain, getCustomerTaskReasoning, getTelegramOutreachDelivery, getTelegramOutreachPreview } from '../lib/api-client';
import { verifyTelegramPreview } from '../lib/client/telegram-preview';
import { TelegramProductCardPreview } from './TelegramProductCardPreview';

export function TelegramSentEdit({ command }: { command: TelegramFeedbackRefreshCommand }) {
  return <SentEditSnapshot key={JSON.stringify([command.customerId, command.id, command.version, command.taskId, command.taskVersion, command.deliveryReceiptId, command.reasoningReceiptId, command.brainRevision, command.feedbackRevision])} command={command} />;
}
function SentEditSnapshot({ command }: { command: TelegramFeedbackRefreshCommand }) {
  const [preview, setPreview] = useState<LocalTelegramPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true; setPreview(null); setError(null);
    async function read() {
      try {
        if (command.state !== 'accepted' || !command.taskId || command.taskVersion === null || !command.deliveryReceiptId || !command.reasoningReceiptId) throw new Error('The accepted edit references are incomplete.');
        const [taskResult, deliveryResult, brainResult, reasoningResult] = await Promise.all([
          getCustomerAgentTask(command.taskId, command.customerId),
          getTelegramOutreachDelivery(command.taskId, command.deliveryReceiptId, command.customerId),
          getCustomerBrain(command.customerId),
          getCustomerTaskReasoning(command.taskId, command.customerId),
        ]);
        if (!active) return;
        const task = taskResult.data; const receipt = deliveryResult.data; const brain = brainResult.data; const reasoning = reasoningResult.data;
        if (task.customerId !== command.customerId || task.id !== command.taskId || task.version !== command.taskVersion || task.checkpoint.brainRevision !== command.brainRevision || brain.agent.customerId !== command.customerId || brain.revision !== command.brainRevision || receipt.id !== command.deliveryReceiptId || receipt.taskId !== command.taskId || receipt.taskVersion !== command.taskVersion || receipt.customerId !== command.customerId || receipt.status !== 'accepted' || reasoning.id !== command.reasoningReceiptId || reasoning.customerId !== command.customerId || reasoning.taskId !== command.taskId || reasoning.taskVersion !== command.taskVersion || reasoning.status !== 'ready' || !reasoning.result) throw new Error('The task or customer context has changed since this send. This accepted task is no longer available for preview.');
        const result = await getTelegramOutreachPreview(command.taskId, command.customerId);
        if (!active) return;
        const verified = verifyTelegramPreview(result.data, task);
        if (!verified.productCards?.length || verified.productCards.some((card) => card.feedbackRevision !== command.feedbackRevision)) throw new Error('Customer feedback has changed since this send. This accepted task is no longer available for preview.');
        const acceptedCandidates = reasoning.result.candidateRationales.slice(0, 3);
        if (verified.message !== reasoning.result.message || verified.productCards.length !== acceptedCandidates.length || verified.productCards.some((card, index) => {
          const candidate = acceptedCandidates[index];
          return card.productId !== candidate.productId || card.priceCents !== candidate.priceCents || card.rationale !== candidate.rationale;
        })) throw new Error('The preview does not match the saved reasoning for this accepted task.');
        setPreview(verified);
      } catch (reason) { if (active) setError(errorMessage(reason)); }
    }
    void read();
    return () => { active = false; };
  }, [command]);
  return <section aria-label="Accepted Telegram task preview"><h3>Accepted task preview</h3><p>Accepted send · context {command.brainRevision} · feedback {command.feedbackRevision}. Saved reasoning and prices are from this task; product names and artwork reflect the current catalog.</p>
    {error ? <p role="alert">Sent edit unavailable: {error}</p> : !preview ? <p role="status">Checking the accepted task preview…</p> : <><p>{preview.message}</p><TelegramProductCardPreview preview={preview} /></>}
  </section>;
}
