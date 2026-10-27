import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import { A2UI_CATALOG, buildTaskSurface, validateTaskAction, validateTaskSurface, type SurfaceTask } from '../../src/server/protocols/a2ui/task-surface';

const directory = new URL('./fixtures/a2ui-v0.9.1/', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, directory), 'utf8');
const catalog = JSON.parse(read('catalog.json'));
// The published catalog contains descriptive keywords outside JSON Schema.
// All schema assertions and date-time validation remain enabled; no data is modified.
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats(ajv);
ajv.addSchema(JSON.parse(read('common_types.json')));
// Resolve the official schema's catalog.json placeholder to its selected basic catalog.
ajv.addSchema(catalog, 'https://a2ui.org/specification/v0_9/catalog.json');
const serverMessage = ajv.compile(JSON.parse(read('server_to_client.json')));
const clientMessage = ajv.compile(JSON.parse(read('client_to_server.json')));
const task: SurfaceTask = { id: 'decefd59-cc45-4e27-9175-d0f43339b9f3', version: 2, state: 'running' };

function actionMessage() {
  return { version: 'v0.9.1', action: {
    name: 'resume_task', surfaceId: buildTaskSurface(task).messages[0].createSurface.surfaceId,
    sourceComponentId: 'resume-task', timestamp: '2026-10-26T18:30:00Z',
    context: { taskId: task.id, expectedVersion: task.version },
  } };
}

describe('pinned official A2UI v0.9.1 schemas', () => {
  it('uses unmodified upstream fixtures and the catalog identity declared by that snapshot', () => {
    const source = JSON.parse(read('source.json'));
    expect(source.commit).toBe('dec736f237e3c00db33b9c7078c8042d175ecfff');
    for (const [name, details] of Object.entries(source.files) as Array<[string, { sha256: string }]>) {
      expect(createHash('sha256').update(read(name)).digest('hex')).toBe(details.sha256);
    }
    expect(catalog.catalogId).toBe(A2UI_CATALOG);
  });

  it.each(['queued', 'running', 'input_required', 'canceled'] as const)('validates emitted %s task messages against the official server schema', state => {
    const surface = buildTaskSurface({ ...task, state });
    for (const message of surface.messages) {
      expect(serverMessage(message), JSON.stringify(serverMessage.errors)).toBe(true);
    }
  });

  it('validates the accepted action envelope separately from the application idempotency wrapper', () => {
    const message = actionMessage();
    expect(clientMessage(message), JSON.stringify(clientMessage.errors)).toBe(true);
    expect(validateTaskAction({ message, idempotencyKey: 'official-a2ui-action-001' }, task).message).toEqual(message);
  });

  it.each([
    ['missing version', (messages: any[]) => { delete messages[0].version; }],
    ['unsupported version', (messages: any[]) => { messages[0].version = 'v99'; }],
    ['extra envelope key', (messages: any[]) => { messages[0].unexpected = true; }],
    ['missing catalog identity', (messages: any[]) => { delete messages[0].createSurface.catalogId; }],
    ['unknown component', (messages: any[]) => { messages[1].updateComponents.components[1].component = 'Script'; }],
    ['malformed text', (messages: any[]) => { messages[1].updateComponents.components[1].text = 42; }],
    ['missing button action', (messages: any[]) => {
      const button = messages[1].updateComponents.components.find((item: any) => item.component === 'Button');
      delete button.action;
    }],
  ])('rejects %s through the published server schema', (_name, mutate) => {
    const messages = structuredClone(buildTaskSurface(task).messages);
    mutate(messages);
    expect(messages.every(message => serverMessage(message))).toBe(false);
  });

  it.each([
    ['missing action source', (message: any) => { delete message.action.sourceComponentId; }],
    ['invalid timestamp', (message: any) => { message.action.timestamp = 'yesterday'; }],
    ['extra envelope field', (message: any) => { message.unexpected = true; }],
  ])('rejects %s through the published client schema', (_name, mutate) => {
    const message = actionMessage();
    mutate(message);
    expect(clientMessage(message)).toBe(false);
  });

  it('keeps graph-reference checks beyond the published structural schema', () => {
    const messages = structuredClone(buildTaskSurface(task).messages);
    const root = messages[1].updateComponents.components[0];
    if (root.component !== 'Column') throw new Error('Expected the task root column');
    root.children.push('missing-component');
    expect(messages.every(message => serverMessage(message))).toBe(true);
    expect(() => validateTaskSurface(messages)).toThrow('references');
  });
});
