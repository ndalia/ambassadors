'use client';

import { demoPersonas, type DemoPersona } from '@/lib/api-client';
import { useDemoSession } from '@/components/DemoSessionProvider';

export function DemoPersonaPicker() {
  const { persona, busy, restoring, error, selectPersona } = useDemoSession();

  function handleChange(value: string) {
    const selected = demoPersonas.find((item) => item.id === value);
    if (selected) void selectPersona(selected.id as DemoPersona);
  }

  return (
    <div className="persona-control">
      <label htmlFor="demo-persona">Local demo persona</label>
      <select
        id="demo-persona"
        value={persona ?? ''}
        disabled={busy || restoring}
        onChange={(event) => handleChange(event.target.value)}
        aria-describedby="demo-persona-status"
      >
        <option value="">{restoring ? 'Restoring persona…' : 'Choose a persona'}</option>
        {demoPersonas.map((item) => (
          <option key={item.id} value={item.id}>
            {item.label} · {item.role}
          </option>
        ))}
      </select>
      <span id="demo-persona-status" className="persona-status" aria-live="polite">
        {busy ? 'Setting local session…' : persona ? 'Local mock identity · not production authentication' : ''}
      </span>
      {error && <span className="error-text" role="alert">{error}</span>}
    </div>
  );
}
