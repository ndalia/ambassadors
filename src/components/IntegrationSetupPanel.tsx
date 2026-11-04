'use client';

import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useDemoSession } from '@/components/DemoSessionProvider';
import type { IntegrationSetup, ZapierSetupCapabilityId, ZapierSetupState } from '@/contracts/integration-setup';
import { errorMessage, getBrowserSessionRevision, isStaffPersona } from '@/lib/api-client';
import { getIntegrationSetup } from '@/lib/client/integration-setup';
import styles from './IntegrationSetupPanel.module.css';

type Snapshot = { scope: string; data: IntegrationSetup };

const capabilityLabels: Record<ZapierSetupCapabilityId, string> = {
  customer_updates: 'Customer updates',
  order_events: 'Merchant order events',
  shipment_delays: 'Shipment delays',
  catalog_updates: 'Catalog updates',
  stock_adjustments: 'Stock adjustments',
};

const stateLabels: Record<ZapierSetupState, string> = {
  disabled: 'Disabled',
  server_configured: 'Server configured',
  local_constraints_incomplete: 'Local setup incomplete',
  hosted_unavailable: 'Unavailable in hosted mode',
};

function workspaceLabel(mode: IntegrationSetup['workspaceMode']): string {
  if (mode === 'local_demo') return 'Local demo workspace';
  if (mode === 'hosted') return 'Hosted workspace';
  return 'Workspace mode unavailable';
}

function smsLabel(state: IntegrationSetup['sms']['state']): string {
  if (state === 'disabled') return 'Disabled by default';
  if (state === 'configuration_incomplete') return 'Server configuration incomplete';
  return 'Server configuration complete';
}

export function IntegrationSetupPanel() {
  const { authMode, hostedSession, persona, workspaceRole } = useDemoSession();
  const actorId = hostedSession?.actorId ?? persona ?? '';
  const scope = isStaffPersona(persona)
    ? [authMode ?? 'unknown', actorId, workspaceRole, hostedSession?.expiresAt ?? '', getBrowserSessionRevision()].join(':')
    : null;
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const sequence = useRef(0);
  const currentScope = useRef<string | null>(scope);
  currentScope.current = scope;

  const refresh = useCallback(() => setRevision((value) => value + 1), []);

  useEffect(() => {
    if (!scope) {
      sequence.current++;
      setSnapshot(null);
      setError(null);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    const requestId = ++sequence.current;
    let active = true;
    setLoading(true);
    setError(null);
    void getIntegrationSetup(controller.signal).then((result) => {
      if (!active || controller.signal.aborted || requestId !== sequence.current || currentScope.current !== scope) return;
      setSnapshot({ scope, data: result.data });
    }).catch((reason) => {
      if (!active || controller.signal.aborted || requestId !== sequence.current || currentScope.current !== scope) return;
      setError(errorMessage(reason));
    }).finally(() => {
      if (active && !controller.signal.aborted && requestId === sequence.current && currentScope.current === scope) setLoading(false);
    });
    return () => {
      active = false;
      controller.abort();
      if (sequence.current === requestId) sequence.current++;
    };
  }, [revision, scope]);

  if (!isStaffPersona(persona)) {
    return <section className={styles.panel} aria-labelledby="integration-setup-title"><h2 id="integration-setup-title">Integration configuration</h2><p className={styles.notice} role="status">Choose Operator or Manager to view workspace configuration.</p></section>;
  }

  const data = snapshot?.scope === scope ? snapshot.data : null;
  const showingStale = Boolean(error && data);

  return <section className={styles.panel} aria-labelledby="integration-setup-title">
    <header className={styles.header}>
      <div>
        <div className="eyebrow">CURRENT CONFIGURATION</div>
        <h2 id="integration-setup-title">Integration configuration</h2>
        <p>Configuration only: this page does not connect providers, activate senders, or send messages.</p>
      </div>
      <button className="button button-secondary" type="button" onClick={refresh} disabled={loading} aria-label="Refresh integration configuration">
        <RefreshCw size={15} aria-hidden="true" /> {loading ? 'Refreshing…' : 'Refresh configuration'}
      </button>
    </header>
    {loading && !data && <p className={styles.status} role="status">Loading configuration status…</p>}
    {error && <p className={styles.error} role="alert">{showingStale ? `${error} Showing the last successful configuration snapshot.` : error}</p>}
    {data && <>
      <div className={styles.summary}>
        <div><span>Workspace mode</span><strong>{workspaceLabel(data.workspaceMode)}</strong></div>
        <div><span>Checked</span><time dateTime={data.asOf}>{new Date(data.asOf).toLocaleString()}</time></div>
      </div>

      <section className={styles.subsection} aria-labelledby="zapier-status-title">
        <div className={styles.subheading}><div><div className="eyebrow">ZAPIER</div><h3 id="zapier-status-title">Source event adapters</h3></div><span className={styles.badge}>Local server only</span></div>
        <p className={styles.explainer}>These statuses describe the local server adapter. Provider connection and delivery are not checked here.</p>
        <ul className={styles.capabilities}>
          {data.zapier.capabilities.map((capability) => <li key={capability.id} className={styles.capability}>
            <div><strong>{capabilityLabels[capability.id]}</strong>{capability.state === 'hosted_unavailable' && <small>This local-only adapter is unavailable in hosted mode.</small>}{capability.state === 'local_constraints_incomplete' && <small>Local origin, database, or credential requirements are incomplete.</small>}</div>
            <div className={styles.capabilityMeta}><span className={`${styles.state} ${styles['state' + capability.state]}`}>{stateLabels[capability.state]}</span>{workspaceRole === 'manager' && capability.endpointTemplate && <code>{capability.endpointTemplate}</code>}</div>
          </li>)}
        </ul>
        {workspaceRole === 'manager' && <p className={styles.managerNote}>Endpoint templates are relative paths for server-to-server requests. Credentials are never shown in this workspace.</p>}
      </section>

      <section className={styles.subsection} aria-labelledby="sms-status-title">
        <div className={styles.subheading}><div><div className="eyebrow">SMS</div><h3 id="sms-status-title">Demo notifications</h3></div><span className={styles.badge}>{smsLabel(data.sms.state)}</span></div>
        <dl className={styles.smsDetails}>
          <div><dt>Server configuration</dt><dd>{smsLabel(data.sms.state)}</dd></div>
          <div><dt>Purpose</dt><dd>Bounded demo notification</dd></div>
          <div><dt>Provider connection</dt><dd>Not checked</dd></div>
          <div><dt>Sender registration</dt><dd>Not checked</dd></div>
          <div><dt>Delivery evidence</dt><dd>Not checked</dd></div>
        </dl>
        <p className={styles.explainer}>Sending requires verified account capability, a registered sender and current customer consent. Configuration status alone does not establish these.</p>
      </section>
    </>}
  </section>;
}
