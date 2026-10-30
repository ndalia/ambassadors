import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
const source=readFileSync('scripts/local-telegram-feedback.sql','utf8');
const start=source.indexOf('create or replace function public.ambassadors_local_telegram_feedback_refresh_finish(');
const finish=source.slice(start,source.indexOf('$$;',start)+3);
const branch=finish.slice(finish.indexOf("elsif p_state='skipped' and p_reason='NO_RECOMMENDATIONS'"),finish.lastIndexOf("elsif coalesce((r.checkpoint->>'deliveryStarted')"));
describe('authoritative empty recommendation finish',()=>{
  it('takes fresh policy and canonical task reads after customer serialization, with accepted evidence first',()=>{
    expect(finish.indexOf('delivery_proven(r)')).toBeLessThan(finish.indexOf("p_reason='NO_RECOMMENDATIONS'"));
    const isolation=branch.indexOf("current_setting('transaction_isolation')");const customer=branch.indexOf('for update');const policy=branch.indexOf('feedback.policy(r)');const task=branch.indexOf('select * into v_task');
    expect(isolation).toBeLessThan(customer);expect(customer).toBeLessThan(policy);expect(policy).toBeLessThan(task);
    expect(branch.match(/for update/g)).toHaveLength(1);
    expect(branch).toContain("idempotency_key='telegram-feedback-task-'||r.id");
    expect(branch).toContain('v_task.version is distinct from r.task_version');expect(branch).toContain('v_task.brain_revision is distinct from r.brain_revision');expect(branch).toContain('v_task.memory_consent_id is distinct from r.memory_consent_id');
    expect(branch).toContain("v_reason:=v_policy;v_state:=case when v_prior_work then 'needs_attention' else 'skipped' end");
  });
  it('requires an explicit empty proposal array, never an absent or malformed checkpoint',()=>{
    expect(branch).toContain("jsonb_typeof(v_task.checkpoint_json#>'{proposals,proposals}') is distinct from 'array'");
    expect(branch).toContain("jsonb_array_length(v_task.checkpoint_json#>'{proposals,proposals}')<>0");
    expect(branch).toContain("v_task.state<>'input_required'");expect(branch).toContain("v_task.checkpoint_json->>'step' is distinct from 'proposals_ready'");
  });
  it('protects prior effects even when started flags are absent or false',()=>{
    expect(branch).toContain("r.step in ('reasoning','delivery')");expect(branch).toContain("r.reason_code='PROVIDER_OUTCOME_UNKNOWN'");
    expect(branch).toContain("r.checkpoint ?| array['reasoningReceiptId','deliveryReceiptId','requiredProductIds']");
    for(const table of ['ambassadors_local_reasoning.receipts','ambassadors_local_telegram.receipts','ambassadors_local_telegram.children']) expect(branch).toContain(table);
    expect(branch).toContain("if v_prior_work then raise exception 'CONFLICT'");
  });
});
