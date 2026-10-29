import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  events: [] as string[], getTelegramConfiguration: vi.fn(), bootstrapCustomerAgent: vi.fn(),
  getCustomerBrain: vi.fn(), getCatalog: vi.fn(), getCustomerAgentTask: vi.fn(), createCustomerAgentTask: vi.fn(),
  advanceCustomerAgentTask: vi.fn(), getCustomerTaskSurface: vi.fn(), getCustomerTaskReasoning: vi.fn(),
  generateCustomerTaskReasoning: vi.fn(), sendTelegramOutreach: vi.fn(),
}));
vi.mock('../../src/lib/api-client', async (original) => ({
  ...await original<typeof import('../../src/lib/api-client')>(), ...mocks,
}));
import { ApiError } from '../../src/lib/api-client';
import { startCustomerExperience } from '../../src/lib/client/customer-experience';

const task = { id: 'task-maya', customerId: 'maya', version: 0, state: 'queued' };
const ready = { ...task, version: 2, state: 'input_required' };
const reasoning = { id: 'ai-1', taskId: task.id, customerId: 'maya', taskVersion: 2, status: 'ready', result: { message: 'A personal edit for Maya.' } };
const receipt = { id: 'telegram-1', taskId: task.id, customerId: 'maya', taskVersion: 2, status: 'accepted' };
function options() {
  const values = new Map<string, string>();
  return {
    selectCustomer: vi.fn().mockImplementation(async () => { mocks.events.push('selection'); return true; }),
    keyFor: vi.fn((scope: string) => 'key-' + scope),
    storage: { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } },
    onUpdate: vi.fn(),
  };
}

beforeEach(() => {
  vi.clearAllMocks(); mocks.events.length = 0;
  mocks.getTelegramConfiguration.mockImplementation(async () => { mocks.events.push('config'); return { data: { configured: true, enabled: true } }; });
  mocks.bootstrapCustomerAgent.mockImplementation(async () => { mocks.events.push('bootstrap'); return { data: {} }; });
  mocks.getCustomerBrain.mockResolvedValue({ data: { agent: { customerId: 'maya' } } });
  mocks.getCatalog.mockResolvedValue({ data: [] });
  mocks.createCustomerAgentTask.mockResolvedValue({ data: task });
  mocks.advanceCustomerAgentTask.mockImplementation(async (_id, version) => ({ data: version === 0 ? { ...task, version: 1, state: 'running' } : ready }));
  mocks.getCustomerTaskSurface.mockResolvedValue({ data: {} });
  mocks.getCustomerTaskReasoning.mockRejectedValue(new ApiError('NOT_FOUND', 'No analysis yet.'));
  mocks.generateCustomerTaskReasoning.mockResolvedValue({ data: reasoning });
  mocks.sendTelegramOutreach.mockResolvedValue({ data: receipt });
});

it('selects the customer before the real workflow and sends only after ready AI analysis', async () => {
  const input = options();
  const result = await startCustomerExperience('maya', input);
  expect(mocks.events.slice(0, 3)).toEqual(['selection', 'config', 'bootstrap']);
  expect(mocks.advanceCustomerAgentTask.mock.calls.map((call) => call[1])).toEqual([0, 1]);
  expect(mocks.generateCustomerTaskReasoning).toHaveBeenCalledWith(task.id, 2, expect.any(String), undefined);
  expect(mocks.sendTelegramOutreach).toHaveBeenCalledWith(task.id, 2, expect.any(String), undefined);
  expect(mocks.generateCustomerTaskReasoning.mock.invocationCallOrder[0]).toBeLessThan(mocks.sendTelegramOutreach.mock.invocationCallOrder[0]);
  expect(result.status).toBe('accepted');
});

it('stops before model work when Telegram is not connected', async () => {
  mocks.getTelegramConfiguration.mockResolvedValue({ data: { configured: false, enabled: true } });
  await expect(startCustomerExperience('maya', options())).rejects.toThrow('Connect and enable');
  expect(mocks.generateCustomerTaskReasoning).not.toHaveBeenCalled();
  expect(mocks.sendTelegramOutreach).not.toHaveBeenCalled();
});

it('reuses saved task, ready reasoning, and the same delivery key when an interrupted send resumes', async () => {
  const input = { ...options(), existingTaskId: task.id };
  mocks.getCustomerAgentTask.mockResolvedValue({ data: ready });
  mocks.getCustomerTaskReasoning.mockResolvedValue({ data: reasoning });
  mocks.sendTelegramOutreach.mockRejectedValueOnce(new Error('Network disconnected.')).mockResolvedValue({ data: receipt });
  await expect(startCustomerExperience('maya', input)).rejects.toThrow('Network disconnected');
  await startCustomerExperience('maya', input);
  expect(mocks.createCustomerAgentTask).not.toHaveBeenCalled();
  expect(mocks.generateCustomerTaskReasoning).not.toHaveBeenCalled();
  expect(mocks.sendTelegramOutreach.mock.calls[0][2]).toBe(mocks.sendTelegramOutreach.mock.calls[1][2]);
});

it('never sends if AI generation is pending or failed', async () => {
  mocks.generateCustomerTaskReasoning.mockResolvedValue({ data: { ...reasoning, status: 'failed', result: undefined } });
  await expect(startCustomerExperience('maya', options())).rejects.toThrow('No message was sent');
  expect(mocks.sendTelegramOutreach).not.toHaveBeenCalled();
});


it('uses staff-scoped operations while keeping the selected workspace role intact', async () => {
  await startCustomerExperience('maya', { ...options(), staffMode: true });
  expect(mocks.getCustomerBrain).toHaveBeenCalledWith('maya');
  expect(mocks.generateCustomerTaskReasoning).toHaveBeenCalledWith(task.id, 2, expect.any(String), 'maya');
  expect(mocks.sendTelegramOutreach).toHaveBeenCalledWith(task.id, 2, expect.any(String), 'maya');
});


it('creates distinct request keys only for an explicit fresh experience attempt', async () => {
  const input = options();
  await startCustomerExperience('maya', input);
  const originalCreateKey = mocks.createCustomerAgentTask.mock.calls[0][0];
  await startCustomerExperience('maya', { ...input, attemptId: 'explicit-new-attempt' });
  expect(mocks.createCustomerAgentTask.mock.calls[1][0]).not.toBe(originalCreateKey);
});
