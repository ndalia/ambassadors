import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { body } from '../../src/server/http';

describe('bounded JSON request bodies', () => {
  it('rejects declared oversized bodies before buffering them', async () => {
    const request = new Request('http://localhost/api', { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': '20000' }, body: '{}' });
    await expect(body(request, z.object({}))).rejects.toThrow('too large');
    expect(request.bodyUsed).toBe(false);
  });
  it('cancels an oversized stream without trusting content-length', async () => {
    let canceled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(new Uint8Array(8192)); },
      cancel() { canceled = true; },
    });
    const request = new Request('http://localhost/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: stream, duplex: 'half' } as RequestInit);
    await expect(body(request, z.object({}))).rejects.toThrow('too large');
    expect(canceled).toBe(true);
  });
  it('returns a typed validation error for malformed JSON', async () => {
    const request = new Request('http://localhost/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{invalid' });
    await expect(body(request, z.object({}))).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});
