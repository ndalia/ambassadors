// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ role:'operator', id:'maya', experience:vi.fn() }));
vi.mock('next/link', () => ({default: ({children,...props}: any) => createElement('a',props,children)}));
vi.mock('../../src/components/DemoSessionProvider', () => ({useDemoSession: () => ({customers:[{id:'maya',name:'Maya Chen'},{id:'jordan',name:'Jordan Lee'}],selectedCustomerId:state.id,persona:'operator_demo',workspaceRole:state.role,busy:false})}));
vi.mock('../../src/components/CustomerExperienceControl', () => ({CustomerExperienceControl: (props: unknown) => { state.experience(props); return createElement('p',null,'Governed promotion control'); }}));
vi.mock('../../src/components/RecoveryCasePanel', () => ({RecoveryCasePanel: () => createElement('p',null,'Saved recovery cases')}));
import { WorkflowHub } from '../../src/components/WorkflowHub';
it('exposes real operating paths without starting effects, and keeps actions scoped to the selected customer', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  const host=document.createElement('div');document.body.append(host);const root=createRoot(host);
  async function click(text:string){await act(async()=>Array.from(host.querySelectorAll('button')).find(button=>button.textContent===text)!.click());}
  try {
    await act(async()=>root.render(createElement(WorkflowHub)));
    expect(host.querySelectorAll('article')).toHaveLength(4);expect(state.experience).not.toHaveBeenCalled();
    expect(host.querySelector('a[href="/operator"]')).not.toBeNull();
    await click('Prepare promotion');expect(host.textContent).toContain('can send recommendations');
    expect(state.experience).toHaveBeenLastCalledWith(expect.objectContaining({customerId:'maya',hosted:true}));
    state.id='jordan';await act(async()=>root.render(createElement(WorkflowHub)));
    expect(state.experience).toHaveBeenLastCalledWith(expect.objectContaining({customerId:'jordan'}));
    await click('Delayed shipments');expect(host.textContent).toContain('Saved recovery cases');expect(host.textContent).toContain('Jordan Lee');
    state.role='manager';await click('All workflows');expect(host.querySelector('a[href="/operator"]')).toBeNull();expect(host.querySelector('a[href="/approvals"]')).not.toBeNull();
  }finally{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();}
});
