'use client';

import { useState } from 'react';
import { A2UITaskSurface } from '@/components/A2UITaskSurface';
import type { CustomerTaskSurface } from '@/lib/api-client';
import type { CustomerTaskActionInput } from '@/lib/client/task-surface-action';
import styles from './TryDewEdit.module.css';

type DemoStage = 'intro' | 'card' | 'confirmed';

const TRY_TASK_ID = '00000000-0000-4000-8000-000000000016';
const TRY_SURFACE_ID = `task-${TRY_TASK_ID}-v1`;
const TRY_CATALOG = 'https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json';

// This is the same v0.9.1 basic-catalog envelope consumed by the shared renderer.
// It is intentionally fictional and never leaves this browser.
const TRY_SURFACE: CustomerTaskSurface = {
  taskId: TRY_TASK_ID,
  expectedVersion: 1,
  messages: [
    {
      version: 'v0.9.1',
      createSurface: { surfaceId: TRY_SURFACE_ID, catalogId: TRY_CATALOG, sendDataModel: false },
    },
    {
      version: 'v0.9.1',
      updateComponents: {
        surfaceId: TRY_SURFACE_ID,
        components: [
          { id: 'root', component: 'Column', children: ['title', 'status', 'detail', 'resume-task'] },
          { id: 'title', component: 'Text', text: 'A small Dew Edit, ready when you are.' },
          { id: 'status', component: 'Text', text: 'Cloud Comfort Travel · fictional sample · $16.00' },
          { id: 'detail', component: 'Text', text: 'The recommendation is only a preview. Your separate confirmation is the moment that matters.' },
          { id: 'resume-task-label', component: 'Text', text: 'Confirm fictional $16 item' },
          {
            id: 'resume-task',
            component: 'Button',
            child: 'resume-task-label',
            action: { event: { name: 'resume_task', context: { taskId: TRY_TASK_ID, expectedVersion: 1 } } },
          },
        ],
      },
    },
  ],
};

export default function TryDewEdit() {
  const [stage, setStage] = useState<DemoStage>('intro');

  function reset() {
    setStage('intro');
  }

  async function confirmIllustration(_input: CustomerTaskActionInput) {
    setStage('confirmed');
  }

  return (
    <main className={styles.page}>
      <section className={styles.hero} aria-labelledby="try-dew-edit-title">
        <div className={styles.heroMedia} aria-hidden="true">
          <img src="/ui/dew-edit/hero.png" alt="" />
        </div>
        <div className={styles.heroInner}>
          <div className={styles.heroCopy}>
            <p className={styles.kicker}>A FICTIONAL WALKTHROUGH</p>
            <h1 id="try-dew-edit-title">DEW EDIT</h1>
            <p className={styles.heroSubhead}>Try an SMS-to-card conversation.</p>
            <p className={styles.heroLead}>
              A simple message can open a considered recommendation, and a clear confirmation keeps the choice yours.
            </p>
            <a className={styles.primaryLink} href="#conversation">
              Try the conversation <span aria-hidden="true">↘</span>
            </a>
            <p className={styles.disclaimer}>Illustrative browser simulation · fictional sample · no account, message, or purchase</p>
          </div>
        </div>
      </section>

      <section id="conversation" className={styles.story} aria-labelledby="conversation-title">
        <div className={styles.storyIntro}>
          <p className={styles.kicker}>ONE SMALL MOMENT</p>
          <h2 id="conversation-title">A suggestion that waits for your yes.</h2>
          <p>
            The thread below is a local illustration of the handoff: first a gentle invitation, then a task card that asks for a clear, separate confirmation.
          </p>
        </div>

        <div className={styles.conversationGrid}>
          <div className={styles.smsPanel} aria-label="Illustrative SMS conversation">
            <div className={styles.smsHeader}>
              <span>Dew Edit</span>
              <small>Illustrative SMS</small>
            </div>
            <div className={styles.smsBubble}>
              <p>
                Your skin called for a softer reset. I found one small thing that may fit your ritual.
              </p>
              <button className={styles.smsAction} type="button" onClick={() => setStage('card')}>
                Open my edit <span aria-hidden="true">→</span>
              </button>
            </div>
            <p className={styles.privateNote}>No message was sent. This thread is only a browser illustration.</p>
          </div>

          <div className={`${styles.cardPanel} ${stage !== 'intro' ? styles.cardPanelOpen : ''}`} aria-live="polite">
            {stage === 'intro' && (
              <div className={styles.cardPlaceholder}>
                <p className={styles.kicker}>NEXT, WITH YOUR PERMISSION</p>
                <h3>Your edit will appear here.</h3>
                <p>Open the message to review a fictional recommendation.</p>
              </div>
            )}
            {stage === 'card' && (
              <A2UITaskSurface surface={TRY_SURFACE} disabled={false} onAction={confirmIllustration} />
            )}
            {stage === 'confirmed' && (
              <div className={styles.outcome} role="status">
                <p className={styles.kicker}>ILLUSTRATIVE OUTCOME</p>
                <h3>One clear yes.</h3>
                <p>You confirmed the fictional Cloud Comfort Travel for $16.00 in this browser.</p>
                <p className={styles.privateNote}>Nothing was persisted. No order, customer account, notification, or purchase was created.</p>
                <button className={styles.resetButton} type="button" onClick={reset}>Reset the example</button>
              </div>
            )}
          </div>
        </div>
      </section>

      <section className={styles.finalCta} aria-labelledby="full-edit-title">
        <div>
          <p className={styles.kicker}>WHEN YOU ARE READY</p>
          <h2 id="full-edit-title">Take the conversation further.</h2>
          <p>The full Dew Edit storefront is a hosted customer experience. Sign-in is required there; this page never creates a session.</p>
        </div>
        <a className={styles.secondaryLink} href="/shop/maya">
          Open the full Dew Edit <span>Sign-in required</span> <span aria-hidden="true">↗</span>
        </a>
      </section>

      <footer className={styles.footer}>
        <span>DEW EDIT</span>
        <span>Fictional browser simulation · no real customer claims</span>
      </footer>
    </main>
  );
}
