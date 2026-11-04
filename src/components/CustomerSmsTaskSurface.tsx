'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { A2UITaskSurface } from '@/components/A2UITaskSurface';
import { usePortalAccount } from '@/components/PortalSessionGate';
import { ApiError, errorMessage, getCustomerAgentTask, getCustomerTaskSurface, submitCustomerTaskAction, type CustomerAgentTaskView, type CustomerTaskSurface } from '@/lib/api-client';
import type { CustomerTaskActionInput } from '@/lib/client/task-surface-action';

export function CustomerSmsTaskSurface({ customerId }: { customerId: string }) {
  const [taskId, setTaskId] = useState('');
  const { mode, busy: accountBusy } = usePortalAccount();
  const [task, setTask] = useState<CustomerAgentTaskView | null>(null);
  const [surface, setSurface] = useState<CustomerTaskSurface | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const generation = useRef(0);
  const pending = useRef(false);
  const scope = customerId + ':' + mode + ':' + taskId;
  const currentScope = useRef(scope); currentScope.current = scope;

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const value = params.get('taskId') ?? '';
    if (params.getAll('taskId').length > 1 || value && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
      setTaskId('invalid');
    } else setTaskId(value);
  }, []);

  const verifySurface = useCallback((value: CustomerTaskSurface, current: CustomerAgentTaskView) => {
    if (value.taskId !== current.id || value.expectedVersion !== current.version) throw new ApiError('INVALID_RESPONSE', 'The task surface is out of date.');
  }, []);

  useEffect(() => {
    const request = ++generation.current;
    let active = true;
    const current = () => active && request === generation.current && currentScope.current === scope;
    setTask(null); setSurface(null); setError(null);
    if (taskId === 'invalid') setError('This task link is invalid.');
    else if (taskId && mode === 'supabase') void (async () => {
      try {
        const result = await getCustomerAgentTask(taskId);
        if (!current()) return;
        if (result.data.id !== taskId || result.data.customerId !== customerId) throw new ApiError('UNAUTHORIZED', 'This task belongs to another customer.');
        const next = await getCustomerTaskSurface(taskId);
        if (!current()) return;
        verifySurface(next.data, result.data);
        setTask(result.data); setSurface(next.data);
      } catch (reason) { if (current()) setError(errorMessage(reason)); }
    })();
    return () => { active = false; generation.current++; };
  }, [customerId, mode, taskId, reload, scope, verifySurface]);

  async function act(input: CustomerTaskActionInput) {
    if (!task || !surface || pending.current || accountBusy || currentScope.current !== scope || task.customerId !== customerId || task.id !== taskId || surface.expectedVersion !== task.version || input.message.action.context.expectedVersion !== task.version) return;
    const request = generation.current;
    const current = () => request === generation.current && currentScope.current === scope;
    pending.current = true; setBusy(true); setError(null);
    try {
      const result = await submitCustomerTaskAction(task.id, input);
      if (!current()) return;
      if (result.data.customerId !== customerId || result.data.id !== task.id) throw new ApiError('INVALID_RESPONSE', 'The task action returned another customer.');
      setTask(result.data); setSurface(null);
      const next = await getCustomerTaskSurface(task.id);
      if (!current()) return;
      verifySurface(next.data, result.data); setSurface(next.data);
    } catch (reason) { if (current()) setError(errorMessage(reason)); }
    finally { pending.current = false; setBusy(false); }
  }

  if (!taskId || mode !== 'supabase') return null;
  return <section className="panel" aria-label="SMS recommendation task" aria-busy={busy}>
    <h2>Continue your recommendation task</h2>
    <p className="muted-small">This link opens your task card. A purchase requires your approval.</p>
    {error && <p className="error-text" role="alert">{error}</p>}
    {!surface && !error && <p role="status">Loading your task…</p>}
    <button className="button button-secondary" type="button" disabled={busy || accountBusy || taskId === 'invalid'} onClick={() => setReload(value => value + 1)}>Refresh task</button>
    {surface && task && task.customerId === customerId && task.id === taskId && <A2UITaskSurface surface={surface} disabled={busy || Boolean(accountBusy) || task.state === 'canceled'} onAction={act} />}
  </section>;
}
