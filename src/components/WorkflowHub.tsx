'use client';
import Link from 'next/link';
import { useState } from 'react';
import { ArrowRight, ChevronRight, LifeBuoy, Megaphone, ReceiptText, BrainCircuit } from 'lucide-react';
import { useDemoSession } from './DemoSessionProvider';
import { CustomerExperienceControl } from './CustomerExperienceControl';
import { RecoveryCasePanel } from './RecoveryCasePanel';
import styles from './WorkflowHub.module.css';

const workflows = [
  { id: 'promotion', name: 'Personalized promotion', icon: Megaphone, trigger: 'Staff starts a customer experience', action: 'Prepare a personal edit and product cards', control: 'Proactive contact permission and current product eligibility', outcome: 'Saved experience and provider acceptance', label: 'Prepare promotion' },
  { id: 'recovery', name: 'Delayed shipment', icon: LifeBuoy, trigger: 'An order delay is reported', action: 'Review the order and prepare a recovery offer', control: 'Manager reviews the offer; customer confirms any new purchase', outcome: 'Recovery case, approved offer, and purchase receipt', label: 'Review shipment issue' },
  { id: 'fulfillment', name: 'Fulfillment exception', icon: ReceiptText, trigger: 'An order cannot complete under current rules', action: 'Operator investigates stock and records a resolution', control: 'Existing policy, available stock, and customer consent', outcome: 'Resolution trace and a separately proposed playbook', label: 'Open exception inbox' },
  { id: 'learning', name: 'Reviewed workflow improvement', icon: BrainCircuit, trigger: 'A resolved case proposes a reusable procedure', action: 'Manager reviews evidence and constraints', control: 'Explicit approval before reuse; no new purchase authority', outcome: 'Approved playbook with recorded reuse evidence', label: 'Review learning' },
] as const;

export function WorkflowHub() {
  const { customers, selectedCustomerId, persona, workspaceRole, busy } = useDemoSession();
  const [active, setActive] = useState('overview');
  const customer = customers.find(item => item.id === selectedCustomerId);
  return <div className={styles.hub}>
    <header className={styles.heading}><div><div className="eyebrow">OPERATIONS / WORKFLOWS</div><h1>Workflows</h1><p>Start customer outreach, resolve delivery issues, and improve repeat operations.</p></div><Link href="/intelligence" className="button button-secondary">Learning & evidence <ArrowRight size={14} /></Link></header>
    <nav className={styles.tabs} aria-label="Workflow views">{[['overview', 'All workflows'], ['promotion', 'Promotions'], ['recovery', 'Delayed shipments']].map(([id, label]) => <button key={id} type="button" aria-pressed={active === id} onClick={() => setActive(id)}>{label}</button>)}</nav>
    {active === 'overview' && <>
      <div className={styles.sectionHeading}><div><h2>Workflow directory</h2><p>Choose a trigger to see its next action and approval requirements.</p></div><span>4 operating paths</span></div>
      <div className={styles.directory}>{workflows.map(({ id, name, icon: Icon, trigger, action, control, outcome, label }) => <article key={id}><div className={styles.workflowName}><Icon size={19} /><h3>{name}</h3></div><dl><div><dt>Trigger</dt><dd>{trigger}</dd></div><div><dt>Next action</dt><dd>{action}</dd></div><div><dt>Control</dt><dd>{control}</dd></div><div><dt>Evidence</dt><dd>{outcome}</dd></div></dl>{id === 'promotion' || id === 'recovery' ? <button type="button" onClick={() => setActive(id)}>{label}<ChevronRight size={15} /></button> : <Link href={id === 'learning' ? '/intelligence' : workspaceRole === 'operator' ? '/operator' : '/approvals'}>{id === 'fulfillment' && workspaceRole === 'manager' ? 'Review approvals' : label}<ChevronRight size={15} /></Link>}</article>)}</div>
      <section className={styles.learning}><div><div className="eyebrow">CONTINUOUS IMPROVEMENT</div><h2>Every exception has a next step.</h2><p>Resolve the case, preserve the evidence, review the proposed procedure, then measure approved reuse.</p></div><ol><li><span>01</span>Investigate exception</li><li><span>02</span>Record resolution</li><li><span>03</span>Approve playbook</li><li><span>04</span>Inspect reuse receipts</li></ol><Link href="/intelligence">Inspect learning and evidence <ArrowRight size={14} /></Link></section>
    </>}
    {active === 'promotion' && <section className={styles.actionPanel}><div className="eyebrow">PERSONALIZED OUTREACH</div><h2>Prepare a promotion</h2><p>For <strong>{customer?.name ?? 'the selected customer'}</strong>. Change the customer using the sidebar search.</p><div className={styles.boundary}><strong>Before you start</strong><p>The server checks contact permission and current eligibility. Starting this experience can send recommendations to the connected Telegram chat. A purchase requires the customer’s separate confirmation.</p></div>{customer ? <CustomerExperienceControl customerId={customer.id} customerName={customer.name} persona={persona} hosted disabled={busy} /> : <p role="status">Choose a customer to continue.</p>}<Link href="/growth" className={styles.related}>Launch access & customer comparisons <ArrowRight size={14} /></Link></section>}
    {active === 'recovery' && <section className={styles.recovery}><div className={styles.sectionHeading}><div><h2>Delayed shipments</h2><p>Selected customer: {customer?.name ?? 'Choose a customer'}. Review saved order evidence before preparing a recovery offer.</p></div><Link href="/approvals">Manager approvals <ArrowRight size={14} /></Link></div><RecoveryCasePanel key={selectedCustomerId + workspaceRole} /></section>}
  </div>;
}
